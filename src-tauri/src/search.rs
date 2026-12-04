use crate::db::SqliteState;
use crate::db_commands::PooledDbState;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Row, Sqlite};
use std::collections::HashSet;
use std::time::Instant;
use tauri::State;

const HL_OPEN_SENTINEL: &str = "\u{E000}HL_OPEN\u{E001}";
const HL_CLOSE_SENTINEL: &str = "\u{E000}HL_CLOSE\u{E001}";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchParams {
    pub query: String,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub source_ids: Option<Vec<String>>,
    pub category: Option<String>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub sort_by: Option<SearchSort>,
    pub highlight: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SearchSort {
    Relevance,
    DateDesc,
    DateAsc,
    Source,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    pub link: String,
    pub pub_date: Option<String>,
    pub source: String,
    pub source_id: String,
    pub category: Option<String>,
    pub image: Option<String>,
    pub snippet: String,
    pub rank: f64,
    pub highlighted_title: Option<String>,
    pub highlighted_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub results: Vec<SearchResult>,
    pub total_count: i64,
    pub took_ms: u64,
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHistoryEntry {
    pub query: String,
    pub result_count: i64,
    pub selected_result_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
enum BindValue {
    Text(String),
    Int(i64),
}

#[derive(Debug, Clone)]
struct ParsedQuery {
    /// Groups connected by OR; within each group, terms are connected by AND.
    or_groups: Vec<Vec<(String, bool)>>, // (term, is_phrase)
    /// Excluded terms/phrases (`-term`, `-"phrase"`).
    excluded: Vec<(String, bool)>,
    /// All positive terms normalized for Unicode fallback & highlighting.
    positive_normalized: Vec<String>,
    /// Normalized excluded terms for Unicode fallback.
    excluded_normalized: Vec<String>,
    /// Normalized OR groups for Unicode fallback.
    or_groups_normalized: Vec<Vec<String>>,
    /// Normalized quoted phrases for bonus scoring.
    phrases_normalized: Vec<String>,
}

fn is_invisible_char(c: char) -> bool {
    matches!(
        c,
        '\u{200B}' | '\u{200E}' | '\u{200F}' | '\u{FEFF}' | '\u{00AD}' | '\u{2060}' | '\u{061C}'
    )
}

fn is_arabic_hebrew_optional_mark(c: char) -> bool {
    matches!(
        c,
        '\u{064B}'..='\u{065F}' | '\u{0670}' | '\u{0640}' | '\u{0591}'..='\u{05C7}'
    )
}

fn is_combining_diacritic(c: char) -> bool {
    matches!(c, '\u{0300}'..='\u{036F}')
}

fn is_smart_double_quote(c: char) -> bool {
    matches!(
        c,
        '\u{201C}'
            | '\u{201D}'
            | '\u{201E}'
            | '\u{201F}'
            | '\u{00AB}'
            | '\u{00BB}'
            | '\u{300C}'
            | '\u{300D}'
            | '\u{300E}'
            | '\u{300F}'
    )
}

fn is_token_separator(c: char) -> bool {
    matches!(
        c,
        '*' | '?'
            | '('
            | ')'
            | ':'
            | '^'
            | '+'
            | '{'
            | '}'
            | '['
            | ']'
            | '\\'
            | '/'
            | ','
            | ';'
            | '।'
            | '،'
            | '؟'
            | '。'
            | '、'
            | '!'
            | '@'
            | '#'
            | '$'
            | '%'
            | '&'
            | '='
            | '~'
            | '`'
            | '|'
            | '<'
            | '>'
    )
}

/// Returns true if the text contains scripts without inter-word spaces
/// (CJK, Thai, Lao, Khmer, Myanmar) where SQLite FTS5 `unicode61` cannot match substrings.
pub fn has_no_space_script(text: &str) -> bool {
    text.chars().any(|c| {
        let u = c as u32;
        matches!(
            u,
            0x3040..=0x30FF // Hiragana & Katakana
            | 0x3400..=0x4DBF // CJK Extension A
            | 0x4E00..=0x9FFF // CJK Unified Ideographs
            | 0xF900..=0xFAFF // CJK Compatibility Ideographs
            | 0x20000..=0x2A6DF // CJK Extension B
            | 0x0E00..=0x0E7F // Thai
            | 0x0E80..=0x0EFF // Lao
            | 0x1780..=0x17FF // Khmer
            | 0x1000..=0x109F // Myanmar
        )
    })
}

/// Folds common precomposed Latin/Greek/Cyrillic accented lowercase letters to their base letter.
fn fold_precomposed_diacritic(c: char) -> Option<&'static str> {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => Some("a"),
        'æ' => Some("ae"),
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => Some("c"),
        'ď' | 'đ' => Some("d"),
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => Some("e"),
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => Some("g"),
        'ĥ' | 'ħ' => Some("h"),
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => Some("i"),
        'ĵ' => Some("j"),
        'ķ' => Some("k"),
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => Some("l"),
        'ñ' | 'ń' | 'ņ' | 'ň' => Some("n"),
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => Some("o"),
        'œ' => Some("oe"),
        'ŕ' | 'ŗ' | 'ř' => Some("r"),
        'ś' | 'ŝ' | 'ş' | 'š' => Some("s"),
        'ß' => Some("ss"),
        'ţ' | 'ť' | 'ŧ' => Some("t"),
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => Some("u"),
        'ŵ' => Some("w"),
        'ý' | 'ÿ' | 'ŷ' => Some("y"),
        'ź' | 'ż' | 'ž' => Some("z"),
        // Greek tonos/dialytika
        'ά' => Some("α"),
        'έ' => Some("ε"),
        'ή' => Some("η"),
        'ί' | 'ϊ' | 'ΐ' => Some("ι"),
        'ό' => Some("ο"),
        'ύ' | 'ϋ' | 'ΰ' => Some("υ"),
        'ώ' => Some("ω"),
        // Cyrillic ё -> е, й -> и
        'ё' => Some("е"),
        _ => None,
    }
}

/// Composes common decomposed Bengali sequences so NFC and NFD text match identically.
fn compose_bengali_sequences(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() {
            match (chars[i], chars[i + 1]) {
                ('\u{09AF}', '\u{09BC}') => {
                    out.push('\u{09DF}'); // য + ় -> য়
                    i += 2;
                    continue;
                }
                ('\u{09A1}', '\u{09BC}') => {
                    out.push('\u{09DC}'); // ড + ় -> ড়
                    i += 2;
                    continue;
                }
                ('\u{09A2}', '\u{09BC}') => {
                    out.push('\u{09DD}'); // ঢ + ় -> ঢ়
                    i += 2;
                    continue;
                }
                ('\u{09C7}', '\u{09BE}') => {
                    out.push('\u{09CB}'); // ে + া -> ো
                    i += 2;
                    continue;
                }
                ('\u{09C7}', '\u{09D7}') => {
                    out.push('\u{09CC}'); // ে + ৗ -> ৌ
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Normalizes any UTF-8 string for language-agnostic search matching.
pub fn normalize_for_search(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }

    let composed = compose_bengali_sequences(text);
    let mut out = String::with_capacity(composed.len());
    let mut prev_space = true;

    for ch in composed.chars() {
        if is_invisible_char(ch) || is_arabic_hebrew_optional_mark(ch) || is_combining_diacritic(ch)
        {
            continue;
        }

        // Fullwidth ASCII -> ASCII, Ideographic space -> space
        let ch = match ch as u32 {
            0xFF01..=0xFF5E => char::from_u32((ch as u32) - 0xFEE0).unwrap_or(ch),
            0x3000 => ' ',
            _ => ch,
        };

        // Arabic orthographic normalization
        let ch = match ch {
            '\u{0622}' | '\u{0623}' | '\u{0625}' | '\u{0671}' => '\u{0627}',
            '\u{0649}' => '\u{064A}',
            '\u{0629}' => '\u{0647}',
            '\u{0130}' | '\u{0131}' => 'i',
            _ => ch,
        };

        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }

        prev_space = false;
        for lc in ch.to_lowercase() {
            if is_combining_diacritic(lc) {
                continue;
            }
            if let Some(folded) = fold_precomposed_diacritic(lc) {
                out.push_str(folded);
            } else {
                out.push(lc);
            }
        }
    }

    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn parse_query(user_query: &str) -> ParsedQuery {
    let trimmed = user_query.trim();
    if trimmed.is_empty() {
        return ParsedQuery {
            or_groups: vec![],
            excluded: vec![],
            positive_normalized: vec![],
            excluded_normalized: vec![],
            or_groups_normalized: vec![],
            phrases_normalized: vec![],
        };
    }

    let normalized_quotes: String = trimmed
        .chars()
        .filter(|c| !is_invisible_char(*c))
        .map(|c| if is_smart_double_quote(c) { '"' } else { c })
        .collect();
    let composed = compose_bengali_sequences(&normalized_quotes);
    let chars: Vec<char> = composed.chars().collect();
    let len = chars.len();
    let mut i = 0;

    let mut or_groups: Vec<Vec<(String, bool)>> = Vec::new();
    let mut current_group: Vec<(String, bool)> = Vec::new();
    let mut excluded: Vec<(String, bool)> = Vec::new();
    let mut positive_set: HashSet<String> = HashSet::new();
    let mut positive_normalized: Vec<String> = Vec::new();
    let mut excluded_set: HashSet<String> = HashSet::new();
    let mut excluded_normalized: Vec<String> = Vec::new();
    let mut phrases_normalized: Vec<String> = Vec::new();

    while i < len {
        while i < len && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= len {
            break;
        }

        let mut is_excluded = false;
        if chars[i] == '-' && i + 1 < len && !chars[i + 1].is_whitespace() {
            is_excluded = true;
            i += 1;
        }

        if chars[i] == '"' {
            i += 1;
            let start = i;
            while i < len && chars[i] != '"' {
                i += 1;
            }
            let phrase_raw: String = chars[start..i].iter().collect();
            if i < len && chars[i] == '"' {
                i += 1;
            }
            let phrase_clean = phrase_raw.trim().to_string();
            let norm = normalize_for_search(&phrase_clean);
            if !norm.is_empty() {
                if is_excluded {
                    excluded.push((phrase_clean, true));
                    if excluded_set.insert(norm.clone()) {
                        excluded_normalized.push(norm);
                    }
                } else {
                    current_group.push((phrase_clean, true));
                    if positive_set.insert(norm.clone()) {
                        positive_normalized.push(norm.clone());
                    }
                    phrases_normalized.push(norm);
                }
            }
        } else {
            let start = i;
            while i < len && !chars[i].is_whitespace() && chars[i] != '"' {
                i += 1;
            }
            let chunk: String = chars[start..i].iter().collect();
            if !is_excluded && (chunk == "OR" || chunk == "|") {
                if !current_group.is_empty() {
                    or_groups.push(std::mem::take(&mut current_group));
                }
                continue;
            }
            if !is_excluded && chunk == "AND" {
                continue;
            }

            let sanitized: String = chunk
                .chars()
                .map(|c| if is_token_separator(c) { ' ' } else { c })
                .collect();

            for part in sanitized.split_whitespace() {
                let clean = part.trim_matches('-');
                if clean.is_empty() {
                    continue;
                }
                let norm = normalize_for_search(clean);
                if norm.is_empty() {
                    continue;
                }
                if is_excluded {
                    excluded.push((clean.to_string(), false));
                    if excluded_set.insert(norm.clone()) {
                        excluded_normalized.push(norm);
                    }
                } else {
                    current_group.push((clean.to_string(), false));
                    if positive_set.insert(norm.clone()) {
                        positive_normalized.push(norm);
                    }
                }
            }
        }
    }

    if !current_group.is_empty() {
        or_groups.push(current_group);
    }

    let or_groups_normalized: Vec<Vec<String>> = or_groups
        .iter()
        .map(|g| {
            g.iter()
                .map(|(t, _)| normalize_for_search(t))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .filter(|g: &Vec<String>| !g.is_empty())
        .collect();

    ParsedQuery {
        or_groups,
        excluded,
        positive_normalized,
        excluded_normalized,
        or_groups_normalized,
        phrases_normalized,
    }
}

fn format_fts_token(term: &str, is_phrase: bool) -> String {
    let escaped = term.replace('"', "\"\"");
    if is_phrase {
        format!("\"{escaped}\"")
    } else {
        format!("\"{escaped}\"*")
    }
}

fn build_fts_query_from_parsed(parsed: &ParsedQuery, relaxed_or: bool) -> String {
    if parsed.or_groups.is_empty() {
        return String::new();
    }

    let positive_expr = if relaxed_or {
        let mut all_tokens = Vec::new();
        for group in &parsed.or_groups {
            for (term, is_phrase) in group {
                all_tokens.push(format_fts_token(term, *is_phrase));
            }
        }
        all_tokens.join(" OR ")
    } else {
        let group_exprs: Vec<String> = parsed
            .or_groups
            .iter()
            .filter(|g| !g.is_empty())
            .map(|group| {
                let parts: Vec<String> = group
                    .iter()
                    .map(|(term, is_phrase)| format_fts_token(term, *is_phrase))
                    .collect();
                if parts.len() > 1 && parsed.or_groups.len() > 1 {
                    format!("({})", parts.join(" AND "))
                } else {
                    parts.join(" AND ")
                }
            })
            .collect();
        group_exprs.join(" OR ")
    };

    if positive_expr.is_empty() {
        return String::new();
    }

    if parsed.excluded.is_empty() {
        return positive_expr;
    }

    let mut expr = if parsed.or_groups.len() > 1 || relaxed_or {
        format!("({positive_expr})")
    } else {
        positive_expr
    };

    for (term, is_phrase) in &parsed.excluded {
        expr.push_str(" NOT ");
        expr.push_str(&format_fts_token(term, *is_phrase));
    }

    expr
}

/// Builds an FTS5-safe query string supporting implicit AND, explicit OR, quoted phrases,
/// `-exclude` negation, and Unicode/Bengali prefix terms.
pub fn build_fts_query(user_query: &str) -> String {
    let parsed = parse_query(user_query);
    build_fts_query_from_parsed(&parsed, false)
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn sanitize_fts_highlight(raw: &str) -> String {
    let escaped = escape_html(raw);
    escaped
        .replace(HL_OPEN_SENTINEL, "<mark>")
        .replace(HL_CLOSE_SENTINEL, "</mark>")
}

fn strip_sentinels(raw: &str) -> String {
    raw.replace(HL_OPEN_SENTINEL, "")
        .replace(HL_CLOSE_SENTINEL, "")
}

/// Builds a normalized string plus a map from each byte/char in the normalized string
/// back to UTF-8 byte ranges `[start, end)` in the original string.
fn build_normalized_byte_map(original: &str) -> (String, Vec<(usize, usize)>) {
    let mut norm = String::with_capacity(original.len());
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut prev_space = true;

    let char_indices: Vec<(usize, char)> = original.char_indices().collect();
    let mut idx = 0;

    while idx < char_indices.len() {
        let (byte_start, ch) = char_indices[idx];
        let mut byte_end = byte_start + ch.len_utf8();

        // Check Bengali two-char canonical composition
        let mut composed_ch = ch;
        if idx + 1 < char_indices.len() {
            let (next_start, next_ch) = char_indices[idx + 1];
            let paired = match (ch, next_ch) {
                ('\u{09AF}', '\u{09BC}') => Some('\u{09DF}'),
                ('\u{09A1}', '\u{09BC}') => Some('\u{09DC}'),
                ('\u{09A2}', '\u{09BC}') => Some('\u{09DD}'),
                ('\u{09C7}', '\u{09BE}') => Some('\u{09CB}'),
                ('\u{09C7}', '\u{09D7}') => Some('\u{09CC}'),
                _ => None,
            };
            if let Some(p) = paired {
                composed_ch = p;
                byte_end = next_start + next_ch.len_utf8();
                idx += 1;
            }
        }
        idx += 1;

        if is_invisible_char(composed_ch) {
            continue;
        }
        if is_arabic_hebrew_optional_mark(composed_ch) || is_combining_diacritic(composed_ch) {
            if let Some(last) = ranges.last_mut() {
                last.1 = byte_end;
            }
            continue;
        }

        let mapped = match composed_ch as u32 {
            0xFF01..=0xFF5E => char::from_u32((composed_ch as u32) - 0xFEE0).unwrap_or(composed_ch),
            0x3000 => ' ',
            _ => composed_ch,
        };

        let mapped = match mapped {
            '\u{0622}' | '\u{0623}' | '\u{0625}' | '\u{0671}' => '\u{0627}',
            '\u{0649}' => '\u{064A}',
            '\u{0629}' => '\u{0647}',
            '\u{0130}' | '\u{0131}' => 'i',
            _ => mapped,
        };

        if mapped.is_whitespace() {
            if !prev_space {
                norm.push(' ');
                ranges.push((byte_start, byte_end));
                prev_space = true;
            }
            continue;
        }

        prev_space = false;
        for lc in mapped.to_lowercase() {
            if is_combining_diacritic(lc) {
                continue;
            }
            if let Some(folded) = fold_precomposed_diacritic(lc) {
                for fc in folded.chars() {
                    norm.push(fc);
                    ranges.push((byte_start, byte_end));
                }
            } else {
                norm.push(lc);
                ranges.push((byte_start, byte_end));
            }
        }
    }

    (norm, ranges)
}

fn highlight_terms_unicode(text: &str, normalized_terms: &[String]) -> String {
    if text.is_empty() || normalized_terms.is_empty() {
        return escape_html(text);
    }

    let mut terms: Vec<&str> = normalized_terms
        .iter()
        .map(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .collect();
    terms.sort_by(|a, b| b.len().cmp(&a.len()));
    terms.dedup();

    let (norm, ranges) = build_normalized_byte_map(text);
    if norm.is_empty() || ranges.is_empty() {
        return escape_html(text);
    }

    // Map byte offset in `norm` -> char index in `ranges`
    let mut byte_to_char_idx: Vec<(usize, usize)> = Vec::with_capacity(ranges.len());
    for (ci, (bi, _)) in norm.char_indices().enumerate() {
        byte_to_char_idx.push((bi, ci));
    }

    let lookup_char_idx = |byte_pos: usize| -> Option<usize> {
        byte_to_char_idx
            .binary_search_by_key(&byte_pos, |(b, _)| *b)
            .ok()
            .map(|pos| byte_to_char_idx[pos].1)
    };

    let mut spans: Vec<(usize, usize)> = Vec::new();
    for term in terms {
        let term_char_len = term.chars().count();
        if term_char_len == 0 {
            continue;
        }
        let mut search_from = 0;
        while search_from < norm.len() {
            if let Some(rel) = norm[search_from..].find(term) {
                let match_byte = search_from + rel;
                if let Some(start_ci) = lookup_char_idx(match_byte) {
                    let end_ci = start_ci + term_char_len - 1;
                    if end_ci < ranges.len() {
                        spans.push((ranges[start_ci].0, ranges[end_ci].1));
                    }
                }
                search_from = match_byte + term.len();
            } else {
                break;
            }
        }
    }

    if spans.is_empty() {
        return escape_html(text);
    }

    spans.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for span in spans {
        if let Some(last) = merged.last_mut() {
            if span.0 <= last.1 {
                if span.1 > last.1 {
                    last.1 = span.1;
                }
                continue;
            }
        }
        merged.push(span);
    }

    let mut html = String::with_capacity(text.len() + merged.len() * 13);
    let mut cursor = 0;
    for (start, end) in merged {
        if start > cursor {
            html.push_str(&escape_html(&text[cursor..start]));
        }
        html.push_str("<mark>");
        html.push_str(&escape_html(&text[start..end]));
        html.push_str("</mark>");
        cursor = end;
    }
    if cursor < text.len() {
        html.push_str(&escape_html(&text[cursor..]));
    }
    html
}

fn build_context_snippet_unicode(
    content: &str,
    short_content: &str,
    normalized_terms: &[String],
    max_chars: usize,
) -> String {
    let clean_content = content.trim();
    let clean_short = short_content.trim();

    if clean_content.is_empty() {
        return truncate_chars(clean_short, max_chars);
    }

    if !normalized_terms.is_empty() {
        let (norm, ranges) = build_normalized_byte_map(clean_content);
        let mut best_byte: Option<usize> = None;

        for term in normalized_terms {
            if term.is_empty() {
                continue;
            }
            if let Some(pos) = norm.find(term.as_str()) {
                if best_byte.map_or(true, |b| pos < b) {
                    best_byte = Some(pos);
                }
            }
        }

        if let Some(norm_byte) = best_byte {
            let char_idx = norm[..norm_byte].chars().count();
            if let Some(&(orig_byte, _)) = ranges.get(char_idx) {
                let chars: Vec<char> = clean_content.chars().collect();
                let orig_char_idx = clean_content[..orig_byte].chars().count();

                let before = (max_chars as f64 * 0.35) as usize;
                let mut start_cp = orig_char_idx.saturating_sub(before);
                let mut end_cp = (start_cp + max_chars).min(chars.len());
                if end_cp - start_cp < max_chars && start_cp > 0 {
                    start_cp = end_cp.saturating_sub(max_chars);
                }

                if start_cp > 0 {
                    let limit = orig_char_idx.min(start_cp + 20);
                    for s in start_cp..limit {
                        if chars[s].is_whitespace() {
                            start_cp = s + 1;
                            break;
                        }
                    }
                }
                if end_cp < chars.len() {
                    let floor = (orig_char_idx + 1).max(end_cp.saturating_sub(20));
                    for e in (floor..end_cp).rev() {
                        if chars[e].is_whitespace() {
                            end_cp = e;
                            break;
                        }
                    }
                }

                let slice: String = chars[start_cp..end_cp].iter().collect();
                let slice = slice.trim();
                let prefix = if start_cp > 0 { "…" } else { "" };
                let suffix = if end_cp < chars.len() { "…" } else { "" };
                return format!("{prefix}{slice}{suffix}");
            }
        }
    }

    if !clean_short.is_empty() {
        truncate_chars(clean_short, max_chars)
    } else {
        truncate_chars(clean_content, max_chars)
    }
}

fn count_occurrences(haystack: &str, needle: &str, max_count: usize) -> usize {
    if haystack.is_empty() || needle.is_empty() {
        return 0;
    }
    let mut count = 0;
    let mut pos = 0;
    while count < max_count && pos < haystack.len() {
        if let Some(rel) = haystack[pos..].find(needle) {
            count += 1;
            pos += rel + needle.len();
        } else {
            break;
        }
    }
    count
}

fn is_word_boundary_match(haystack: &str, term: &str) -> bool {
    let mut pos = 0;
    while pos < haystack.len() {
        if let Some(rel) = haystack[pos..].find(term) {
            let idx = pos + rel;
            let before_ok = idx == 0 || haystack[..idx].ends_with(' ');
            if before_ok {
                return true;
            }
            pos = idx + term.len();
        } else {
            break;
        }
    }
    false
}

fn append_filter_clauses(
    params: &SearchParams,
    table_prefix: &str,
    where_clauses: &mut Vec<String>,
    bind_values: &mut Vec<BindValue>,
) {
    if let Some(ref source_ids) = params.source_ids {
        let non_empty: Vec<String> = source_ids
            .iter()
            .filter(|s| !s.trim().is_empty())
            .cloned()
            .collect();
        if !non_empty.is_empty() {
            let placeholders = vec!["?"; non_empty.len()].join(",");
            where_clauses.push(format!("{table_prefix}source_id IN ({placeholders})"));
            for s in non_empty {
                bind_values.push(BindValue::Text(s));
            }
        }
    }

    if let Some(ref category) = params.category {
        let cat = category.trim();
        if !cat.is_empty() && cat != "All" {
            where_clauses.push(format!("{table_prefix}category = ?"));
            bind_values.push(BindValue::Text(cat.to_string()));
        }
    }

    if let Some(date_from) = params.date_from {
        where_clauses.push(format!("{table_prefix}fetched_at >= ?"));
        bind_values.push(BindValue::Int(date_from));
    }

    if let Some(date_to) = params.date_to {
        where_clauses.push(format!("{table_prefix}fetched_at <= ?"));
        bind_values.push(BindValue::Int(date_to));
    }
}

async fn run_fts_query(
    pool: &Pool<Sqlite>,
    params: &SearchParams,
    fts_query: &str,
    limit: i64,
    offset: i64,
    highlight: bool,
) -> Result<(Vec<SearchResult>, i64), String> {
    let mut where_clauses = vec!["articles_fts MATCH ?".to_string()];
    let mut bind_values: Vec<BindValue> = vec![BindValue::Text(fts_query.to_string())];
    append_filter_clauses(params, "articles.", &mut where_clauses, &mut bind_values);

    let where_clause = where_clauses.join(" AND ");

    let order_by = match params.sort_by.unwrap_or(SearchSort::Relevance) {
        SearchSort::Relevance => "rank ASC, articles.pub_date DESC",
        SearchSort::DateDesc => "articles.pub_date DESC, articles.fetched_at DESC",
        SearchSort::DateAsc => "articles.pub_date ASC, articles.fetched_at ASC",
        SearchSort::Source => "articles.source ASC, articles.fetched_at DESC",
    };

    let count_sql = format!(
        "SELECT COUNT(*) AS cnt FROM articles_fts JOIN articles ON articles_fts.rowid = articles.rowid WHERE {where_clause}"
    );
    let mut count_q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(count_sql));
    for val in &bind_values {
        count_q = match val {
            BindValue::Text(s) => count_q.bind(s),
            BindValue::Int(n) => count_q.bind(*n),
        };
    }
    let total_count = count_q
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Count query failed: {e}"))?;

    if total_count == 0 {
        return Ok((vec![], 0));
    }

    let select_columns = if highlight {
        format!(
            "articles.id, articles.title, articles.link, articles.pub_date, articles.source, articles.source_id, articles.category, articles.image_url, articles.content, articles.short_content, bm25(articles_fts, 10.0, 2.0, 3.0, 1.5, 1.0, 1.5, 1.0) AS rank, highlight(articles_fts, 0, '{HL_OPEN_SENTINEL}', '{HL_CLOSE_SENTINEL}') AS hl_title, snippet(articles_fts, 1, '{HL_OPEN_SENTINEL}', '{HL_CLOSE_SENTINEL}', '…', 24) AS hl_content"
        )
    } else {
        "articles.id, articles.title, articles.link, articles.pub_date, articles.source, articles.source_id, articles.category, articles.image_url, articles.content, articles.short_content, bm25(articles_fts, 10.0, 2.0, 3.0, 1.5, 1.0, 1.5, 1.0) AS rank, NULL AS hl_title, NULL AS hl_content".to_string()
    };

    let search_sql = format!(
        "SELECT {select_columns} FROM articles_fts JOIN articles ON articles_fts.rowid = articles.rowid WHERE {where_clause} ORDER BY {order_by} LIMIT ? OFFSET ?"
    );

    let mut search_q = sqlx::query(sqlx::AssertSqlSafe(search_sql));
    for val in &bind_values {
        search_q = match val {
            BindValue::Text(s) => search_q.bind(s),
            BindValue::Int(n) => search_q.bind(*n),
        };
    }
    search_q = search_q.bind(limit).bind(offset);

    let rows = search_q
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Search query failed: {e}"))?;

    let results: Vec<SearchResult> = rows
        .into_iter()
        .map(|row| {
            let content: Option<String> = row.try_get("content").ok();
            let short_content: Option<String> = row.try_get("short_content").ok();
            let raw_hl_title: Option<String> =
                row.try_get::<Option<String>, _>("hl_title").ok().flatten();
            let raw_hl_content: Option<String> = row
                .try_get::<Option<String>, _>("hl_content")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty());

            let highlighted_title = raw_hl_title.map(|s| sanitize_fts_highlight(&s));
            let highlighted_content = raw_hl_content.as_deref().map(sanitize_fts_highlight);

            // Keep `snippet` as plain text (no <mark> HTML tags)
            let snippet = raw_hl_content
                .as_deref()
                .map(strip_sentinels)
                .or(short_content)
                .or_else(|| content.map(|c| truncate_chars(&c, 200)))
                .unwrap_or_default();

            SearchResult {
                id: row.try_get("id").unwrap_or_default(),
                title: row.try_get("title").unwrap_or_default(),
                link: row.try_get("link").unwrap_or_default(),
                pub_date: row.try_get::<Option<String>, _>("pub_date").ok().flatten(),
                source: row.try_get("source").unwrap_or_default(),
                source_id: row.try_get("source_id").unwrap_or_default(),
                category: row.try_get::<Option<String>, _>("category").ok().flatten(),
                image: row.try_get::<Option<String>, _>("image_url").ok().flatten(),
                snippet,
                rank: row.try_get("rank").unwrap_or(0.0),
                highlighted_title,
                highlighted_content,
            }
        })
        .collect();

    Ok((results, total_count))
}

/// Unicode-aware full scan fallback for scripts without spaces (CJK, Thai, etc.),
/// diacritic/orthographic variations, or queries where FTS5 returns 0 results.
async fn search_articles_unicode_fallback(
    pool: &Pool<Sqlite>,
    params: &SearchParams,
    parsed: &ParsedQuery,
    limit: i64,
    offset: i64,
    highlight: bool,
) -> Result<(Vec<SearchResult>, i64), String> {
    if parsed.positive_normalized.is_empty() {
        return Ok((vec![], 0));
    }

    let mut where_clauses: Vec<String> = Vec::new();
    let mut bind_values: Vec<BindValue> = Vec::new();
    append_filter_clauses(params, "", &mut where_clauses, &mut bind_values);

    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_clauses.join(" AND "))
    };

    let sql = format!(
        "SELECT id, title, link, pub_date, source, source_id, category, author, image_url, content, short_content, fetched_at FROM articles {where_sql}"
    );
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for val in &bind_values {
        q = match val {
            BindValue::Text(s) => q.bind(s),
            BindValue::Int(n) => q.bind(*n),
        };
    }

    let rows = q
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Unicode fallback query failed: {e}"))?;

    struct ScoredRow {
        result: SearchResult,
        matched_terms: usize,
    }

    let mut strict_matches: Vec<ScoredRow> = Vec::new();
    let mut partial_matches: Vec<ScoredRow> = Vec::new();

    for row in rows {
        let title: String = row.try_get("title").unwrap_or_default();
        let content: String = row
            .try_get::<Option<String>, _>("content")
            .ok()
            .flatten()
            .unwrap_or_default();
        let short_content: String = row
            .try_get::<Option<String>, _>("short_content")
            .ok()
            .flatten()
            .unwrap_or_default();
        let source: String = row
            .try_get::<Option<String>, _>("source")
            .ok()
            .flatten()
            .unwrap_or_default();
        let source_id: String = row
            .try_get::<Option<String>, _>("source_id")
            .ok()
            .flatten()
            .unwrap_or_default();
        let category: Option<String> = row.try_get::<Option<String>, _>("category").ok().flatten();
        let author: String = row
            .try_get::<Option<String>, _>("author")
            .ok()
            .flatten()
            .unwrap_or_default();

        let norm_title = normalize_for_search(&title);
        let norm_short = normalize_for_search(&short_content);
        let norm_content = normalize_for_search(&content);
        let norm_source = normalize_for_search(&source);
        let norm_source_id = normalize_for_search(&source_id);
        let norm_category = normalize_for_search(category.as_deref().unwrap_or(""));
        let norm_author = normalize_for_search(&author);

        let combined = format!(
            "{norm_title} {norm_short} {norm_content} {norm_source} {norm_source_id} {norm_category} {norm_author}"
        );

        if parsed
            .excluded_normalized
            .iter()
            .any(|ex| !ex.is_empty() && combined.contains(ex.as_str()))
        {
            continue;
        }

        let is_strict = parsed.or_groups_normalized.iter().any(|group| {
            !group.is_empty() && group.iter().all(|term| combined.contains(term.as_str()))
        });

        let mut matched_terms = 0usize;
        let mut score = 0.0_f64;

        for term in &parsed.positive_normalized {
            let mut matched = false;
            if norm_title.contains(term.as_str()) {
                matched = true;
                let occ = count_occurrences(&norm_title, term, 3);
                score -= 10.0 * (1.0 + 0.25 * (occ.saturating_sub(1) as f64));
                if is_word_boundary_match(&norm_title, term) {
                    score -= 3.0;
                }
                if norm_title.starts_with(term.as_str()) {
                    score -= 2.0;
                }
            }
            if norm_short.contains(term.as_str()) {
                matched = true;
                score -= 3.5;
            }
            if norm_content.contains(term.as_str()) {
                matched = true;
                let occ = count_occurrences(&norm_content, term, 5);
                score -= 2.0 * (1.0 + 0.2 * (occ.saturating_sub(1) as f64));
            }
            if norm_source.contains(term.as_str()) || norm_source_id.contains(term.as_str()) {
                matched = true;
                score -= 2.0;
            }
            if norm_category.contains(term.as_str()) {
                matched = true;
                score -= 1.5;
            }
            if norm_author.contains(term.as_str()) {
                matched = true;
                score -= 1.5;
            }
            if matched {
                matched_terms += 1;
            }
        }

        if matched_terms == 0 {
            continue;
        }

        if is_strict {
            score -= 15.0;
        }
        let coverage = (matched_terms as f64) / (parsed.positive_normalized.len() as f64);
        score -= coverage * 8.0;

        for phrase in &parsed.phrases_normalized {
            if norm_title.contains(phrase.as_str()) {
                score -= 8.0;
            } else if norm_short.contains(phrase.as_str()) || norm_content.contains(phrase.as_str())
            {
                score -= 4.0;
            }
        }

        let snippet = build_context_snippet_unicode(
            &content,
            &short_content,
            &parsed.positive_normalized,
            200,
        );
        let highlighted_title = if highlight {
            Some(highlight_terms_unicode(&title, &parsed.positive_normalized))
        } else {
            None
        };
        let highlighted_content = if highlight && !snippet.is_empty() {
            Some(highlight_terms_unicode(
                &snippet,
                &parsed.positive_normalized,
            ))
        } else {
            None
        };

        let result = SearchResult {
            id: row.try_get("id").unwrap_or_default(),
            title,
            link: row.try_get("link").unwrap_or_default(),
            pub_date: row.try_get::<Option<String>, _>("pub_date").ok().flatten(),
            source,
            source_id,
            category,
            image: row.try_get::<Option<String>, _>("image_url").ok().flatten(),
            snippet,
            rank: score,
            highlighted_title,
            highlighted_content,
        };

        let scored = ScoredRow {
            result,
            matched_terms,
        };
        if is_strict {
            strict_matches.push(scored);
        } else {
            partial_matches.push(scored);
        }
    }

    let mut chosen = if !strict_matches.is_empty() {
        strict_matches
    } else {
        partial_matches
    };

    let sort_by = params.sort_by.unwrap_or(SearchSort::Relevance);
    chosen.sort_by(|a, b| match sort_by {
        SearchSort::DateDesc => b.result.pub_date.cmp(&a.result.pub_date),
        SearchSort::DateAsc => a.result.pub_date.cmp(&b.result.pub_date),
        SearchSort::Source => a.result.source.cmp(&b.result.source),
        SearchSort::Relevance => b
            .matched_terms
            .cmp(&a.matched_terms)
            .then_with(|| {
                a.result
                    .rank
                    .partial_cmp(&b.result.rank)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| b.result.pub_date.cmp(&a.result.pub_date)),
    });

    let total_count = chosen.len() as i64;
    let start_idx = (offset as usize).min(chosen.len());
    let end_idx = (start_idx + (limit as usize)).min(chosen.len());
    let results = chosen[start_idx..end_idx]
        .iter()
        .map(|s| s.result.clone())
        .collect();

    Ok((results, total_count))
}

async fn resolve_pool(
    sqlite_state: &SqliteState,
    pooled_state: &PooledDbState,
    db_name: &str,
) -> Result<Pool<Sqlite>, String> {
    if let Some(pool) = sqlite_state.get_pool(db_name).await {
        return Ok(pool);
    }
    if let Some(pool) = pooled_state.get_pool().await {
        return Ok(pool);
    }
    Err(format!("Database not open: {db_name}"))
}

pub async fn search_articles_in_pool(
    pool: &Pool<Sqlite>,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    let start = Instant::now();
    let limit = params.limit.unwrap_or(50).clamp(1, 200);
    let offset = params.offset.unwrap_or(0).max(0);
    let highlight = params.highlight.unwrap_or(true);

    let parsed = parse_query(&params.query);
    if parsed.positive_normalized.is_empty() {
        return Ok(SearchResponse {
            results: vec![],
            total_count: 0,
            took_ms: start.elapsed().as_millis() as u64,
            query: params.query,
        });
    }

    // For CJK/Thai/Lao/Khmer/Myanmar scripts, go straight to Unicode substring search
    // since SQLite FTS5 `unicode61` cannot tokenize words inside no-space scripts.
    if has_no_space_script(&params.query) {
        let (results, total_count) =
            search_articles_unicode_fallback(pool, &params, &parsed, limit, offset, highlight)
                .await?;
        return Ok(SearchResponse {
            results,
            total_count,
            took_ms: start.elapsed().as_millis() as u64,
            query: params.query,
        });
    }

    // 1. Try strict FTS5 query (implicit AND + phrases + NOT)
    let strict_fts = build_fts_query_from_parsed(&parsed, false);
    if !strict_fts.is_empty() {
        if let Ok((results, total_count)) =
            run_fts_query(pool, &params, &strict_fts, limit, offset, highlight).await
        {
            if total_count > 0 {
                return Ok(SearchResponse {
                    results,
                    total_count,
                    took_ms: start.elapsed().as_millis() as u64,
                    query: params.query,
                });
            }
        }
    }

    // 2. Fallback to Unicode-normalized search (handles diacritic folding, Arabic/Bengali
    //    normalization, mid-word substrings, and partial-match fallback cleanly).
    let (results, total_count) =
        search_articles_unicode_fallback(pool, &params, &parsed, limit, offset, highlight).await?;

    Ok(SearchResponse {
        results,
        total_count,
        took_ms: start.elapsed().as_millis() as u64,
        query: params.query,
    })
}

pub async fn get_search_suggestions_in_pool(
    pool: &Pool<Sqlite>,
    prefix: &str,
    limit: Option<i64>,
) -> Result<Vec<String>, String> {
    let limit = limit.unwrap_or(10).clamp(1, 50);
    let fts_prefix = build_fts_query(prefix);

    if !fts_prefix.is_empty() && !has_no_space_script(prefix) {
        if let Ok(rows) = sqlx::query(
            "SELECT DISTINCT title FROM articles_fts WHERE title MATCH ? ORDER BY bm25(articles_fts) ASC LIMIT ?",
        )
        .bind(&fts_prefix)
        .bind(limit)
        .fetch_all(pool)
        .await
        {
            let titles: Vec<String> = rows
                .into_iter()
                .filter_map(|r| r.try_get::<String, _>("title").ok())
                .filter(|t| !t.trim().is_empty())
                .collect();
            if !titles.is_empty() {
                return Ok(titles);
            }
        }
    }

    // Unicode fallback for CJK/Thai/diacritics/substrings
    let norm_prefix = normalize_for_search(prefix);
    if norm_prefix.is_empty() {
        return Ok(vec![]);
    }

    let rows = sqlx::query("SELECT title FROM articles ORDER BY fetched_at DESC LIMIT 500")
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Suggestions fallback query failed: {e}"))?;

    let mut seen: HashSet<String> = HashSet::new();
    let mut prefix_matches: Vec<String> = Vec::new();
    let mut contains_matches: Vec<String> = Vec::new();
    let limit_usize = limit as usize;

    for row in rows {
        let title: String = match row.try_get::<String, _>("title") {
            Ok(t) => t.trim().to_string(),
            Err(_) => continue,
        };
        if title.is_empty() || !seen.insert(title.clone()) {
            continue;
        }
        let norm_title = normalize_for_search(&title);
        if !norm_title.contains(norm_prefix.as_str()) {
            continue;
        }
        if norm_title.starts_with(norm_prefix.as_str()) {
            prefix_matches.push(title);
        } else {
            contains_matches.push(title);
        }
        if prefix_matches.len() >= limit_usize {
            break;
        }
    }

    prefix_matches.extend(contains_matches);
    prefix_matches.truncate(limit_usize);
    Ok(prefix_matches)
}

pub async fn save_search_history_in_pool(
    pool: &Pool<Sqlite>,
    query: &str,
    result_count: i64,
    selected_result_id: Option<String>,
) -> Result<(), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(());
    }

    // Deduplicate identical queries so recent search history stays clean
    let _ = sqlx::query("DELETE FROM search_history WHERE query = ?")
        .bind(trimmed)
        .execute(pool)
        .await;

    sqlx::query(
        "INSERT INTO search_history (query, result_count, selected_result_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(trimmed)
    .bind(result_count)
    .bind(selected_result_id)
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(pool)
    .await
    .map_err(|e| format!("Save history failed: {e}"))?;

    Ok(())
}

pub async fn get_search_history_in_pool(
    pool: &Pool<Sqlite>,
    limit: Option<i64>,
) -> Result<Vec<SearchHistoryEntry>, String> {
    let limit = limit.unwrap_or(20).clamp(1, 100);
    let rows = sqlx::query(
        "SELECT query, result_count, selected_result_id, created_at FROM search_history ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("History query failed: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|row| SearchHistoryEntry {
            query: row.try_get("query").unwrap_or_default(),
            result_count: row.try_get("result_count").unwrap_or(0),
            selected_result_id: row
                .try_get::<Option<String>, _>("selected_result_id")
                .ok()
                .flatten(),
            created_at: row.try_get("created_at").unwrap_or(0),
        })
        .collect())
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut iter = text.chars();
    let prefix: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[tauri::command]
pub async fn search_articles(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    search_articles_in_pool(&pool, params).await
}

#[tauri::command]
pub async fn get_search_suggestions(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    prefix: String,
    limit: Option<i64>,
) -> Result<Vec<String>, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    get_search_suggestions_in_pool(&pool, &prefix, limit).await
}

#[tauri::command]
pub async fn save_search_history(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    query: String,
    result_count: i64,
    selected_result_id: Option<String>,
) -> Result<(), String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    save_search_history_in_pool(&pool, &query, result_count, selected_result_id).await
}

#[tauri::command]
pub async fn get_search_history(
    sqlite_state: State<'_, SqliteState>,
    pooled_state: State<'_, PooledDbState>,
    db_name: String,
    limit: Option<i64>,
) -> Result<Vec<SearchHistoryEntry>, String> {
    let pool = resolve_pool(&sqlite_state, &pooled_state, &db_name).await?;
    get_search_history_in_pool(&pool, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db_pool::{PoolConfig, PooledDatabase};
    use crate::migrations::MigrationManager;

    fn temp_db_path(label: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        p.push(format!(
            "banglanews_fts_{label}_{ts}_{}.db",
            std::process::id()
        ));
        p
    }

    fn cleanup_db(path: &std::path::Path) {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    async fn setup_fts_db(label: &str) -> (std::path::PathBuf, PooledDatabase) {
        let path = temp_db_path(label);
        let db = PooledDatabase::new(PoolConfig::default(), path.to_str().unwrap())
            .await
            .expect("pool init");
        let migrator = MigrationManager::new(db.pool().clone()).await.unwrap();
        migrator.migrate().await.unwrap();
        (path, db)
    }

    fn default_params(query: &str) -> SearchParams {
        SearchParams {
            query: query.to_string(),
            limit: Some(10),
            offset: Some(0),
            source_ids: None,
            category: None,
            date_from: None,
            date_to: None,
            sort_by: Some(SearchSort::Relevance),
            highlight: Some(true),
        }
    }

    #[tokio::test]
    async fn fts5_bengali_search_ranking_triggers_and_highlights() {
        let (path, db) = setup_fts_db("bengali").await;
        let pool = db.pool();

        // Insert Bengali and English articles — triggers must populate articles_fts automatically
        sqlx::query(
            "INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("a1")
        .bind("https://example.com/1")
        .bind("prothomalo")
        .bind("প্রথম আলো")
        .bind("বাংলাদেশ ক্রিকেট দলের ঐতিহাসিক জয়")
        .bind("ঢাকায় অনুষ্ঠিত ম্যাচে বাংলাদেশ ক্রিকেট দল দারুণ পারফরম্যান্স করেছে।")
        .bind("ঐতিহাসিক জয় পেল বাংলাদেশ")
        .bind("Sports")
        .bind("2026-12-01T10:00:00Z")
        .bind(1_700_000_100_i64)
        .bind(1_700_000_100_i64)
        .bind("{}")
        .execute(pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("a2")
        .bind("https://example.com/2")
        .bind("dailystar")
        .bind("The Daily Star")
        .bind("অর্থনীতির নতুন দিগন্ত")
        .bind("এই প্রতিবেদনে বাংলাদেশ ক্রিকেট নিয়ে সামান্য উল্লেখ রয়েছে।")
        .bind("অর্থনীতি প্রতিবেদন")
        .bind("Economy")
        .bind("2026-12-01T11:00:00Z")
        .bind(1_700_000_200_i64)
        .bind(1_700_000_200_i64)
        .bind("{}")
        .execute(pool)
        .await
        .unwrap();

        // Search Bengali term "ক্রিকেট" — title match (a1) must rank above content-only match (a2)
        let resp = search_articles_in_pool(pool, default_params("ক্রিকেট"))
            .await
            .expect("search ok");

        assert_eq!(resp.total_count, 2);
        assert_eq!(resp.results.len(), 2);
        assert_eq!(resp.results[0].id, "a1");
        assert!(resp.results[0]
            .highlighted_title
            .as_deref()
            .unwrap_or("")
            .contains("<mark>ক্রিকেট</mark>"));
        // Plain-text snippet must NOT contain raw <mark> tags
        assert!(!resp.results[0].snippet.contains("<mark>"));

        // Category filter
        let mut filtered_params = default_params("ক্রিকেট");
        filtered_params.category = Some("Economy".to_string());
        filtered_params.highlight = Some(false);
        let filtered = search_articles_in_pool(pool, filtered_params)
            .await
            .unwrap();
        assert_eq!(filtered.total_count, 1);
        assert_eq!(filtered.results[0].id, "a2");

        // Suggestions
        let suggestions = get_search_suggestions_in_pool(pool, "বাংলা", Some(5))
            .await
            .unwrap();
        assert_eq!(suggestions.len(), 1);
        assert!(suggestions[0].contains("বাংলাদেশ"));

        // Update trigger sync
        sqlx::query("UPDATE articles SET title = ? WHERE id = 'a1'")
            .bind("ফুটবল টুর্নামেন্টে চমক")
            .execute(pool)
            .await
            .unwrap();

        let after_update = search_articles_in_pool(pool, default_params("ফুটবল"))
            .await
            .unwrap();
        assert_eq!(after_update.total_count, 1);
        assert_eq!(after_update.results[0].id, "a1");

        // Delete trigger sync
        sqlx::query("DELETE FROM articles WHERE id = 'a1'")
            .execute(pool)
            .await
            .unwrap();

        let after_delete = search_articles_in_pool(pool, default_params("ফুটবল"))
            .await
            .unwrap();
        assert_eq!(after_delete.total_count, 0);

        // Search history persistence + deduplication
        save_search_history_in_pool(pool, "ক্রিকেট", 2, None)
            .await
            .unwrap();
        save_search_history_in_pool(pool, "ক্রিকেট", 2, Some("a1".to_string()))
            .await
            .unwrap();
        let history = get_search_history_in_pool(pool, Some(10)).await.unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].query, "ক্রিকেট");
        assert_eq!(history[0].result_count, 2);
        assert_eq!(history[0].selected_result_id.as_deref(), Some("a1"));

        db.close().await;
        cleanup_db(&path);
    }

    #[tokio::test]
    async fn utf8_multilingual_cjk_arabic_cyrillic_diacritics_and_negation() {
        let (path, db) = setup_fts_db("multilingual").await;
        let pool = db.pool();

        let articles = [
            (
                "zh1",
                "人工智能发展迅速",
                "北京召开了关于人工智能与机器学习的国际会议。",
                "Tech",
            ),
            (
                "ja1",
                "東京オリンピック開催",
                "日本のスポーツ選手が大活躍しました。",
                "Sports",
            ),
            (
                "ar1",
                "مَدْرَسَة إسلامية في القاهرة",
                "تطورات جديدة في التعليم باللغة العربية.",
                "Education",
            ),
            (
                "fr1",
                "Café & Résumé à Montréal <2026>",
                "L'économie européenne évolue rapidement.",
                "World",
            ),
            (
                "ru1",
                "Москва и Санкт-Петербург",
                "Новости культуры и науки.",
                "World",
            ),
            (
                "th1",
                "ข่าวเศรษฐกิจประเทศไทย",
                "ตลาดหุ้นไทยปรับตัวสูงขึ้น",
                "Economy",
            ),
        ];

        for (idx, (id, title, content, cat)) in articles.iter().enumerate() {
            sqlx::query(
                "INSERT INTO articles (id, link, source_id, source, title, content, short_content, category, pub_date, fetched_at, last_seen_at, payload_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(format!("https://example.com/{id}"))
            .bind("src1")
            .bind("Global News")
            .bind(title)
            .bind(content)
            .bind("")
            .bind(cat)
            .bind("2026-12-01T12:00:00Z")
            .bind(1_700_000_000_i64 + idx as i64)
            .bind(1_700_000_000_i64 + idx as i64)
            .bind("{}")
            .execute(pool)
            .await
            .unwrap();
        }

        // CJK mid-word substring match (fails in plain FTS5 unicode61, succeeds via Unicode fallback)
        let zh = search_articles_in_pool(pool, default_params("智能"))
            .await
            .unwrap();
        assert_eq!(zh.total_count, 1);
        assert_eq!(zh.results[0].id, "zh1");
        assert!(zh.results[0]
            .highlighted_title
            .as_deref()
            .unwrap_or("")
            .contains("<mark>智能</mark>"));

        // Japanese Katakana mid-word match
        let ja = search_articles_in_pool(pool, default_params("オリンピック"))
            .await
            .unwrap();
        assert_eq!(ja.total_count, 1);
        assert_eq!(ja.results[0].id, "ja1");

        // Thai no-space substring match
        let th = search_articles_in_pool(pool, default_params("ประเทศไทย"))
            .await
            .unwrap();
        assert_eq!(th.total_count, 1);
        assert_eq!(th.results[0].id, "th1");

        // Arabic without harakat matches vocalized Arabic + alef normalization
        let ar = search_articles_in_pool(pool, default_params("مدرسة اسلامية"))
            .await
            .unwrap();
        assert_eq!(ar.total_count, 1);
        assert_eq!(ar.results[0].id, "ar1");

        // French diacritic-insensitive search + safe HTML escaping of `<2026>` and `&`
        let fr = search_articles_in_pool(pool, default_params("cafe montreal"))
            .await
            .unwrap();
        assert_eq!(fr.total_count, 1);
        assert_eq!(fr.results[0].id, "fr1");
        let hl = fr.results[0].highlighted_title.as_deref().unwrap_or("");
        assert!(hl.contains("<mark>Café</mark>"));
        assert!(hl.contains("&amp;"));
        assert!(hl.contains("&lt;2026&gt;"));

        // Cyrillic case-insensitive match
        let ru = search_articles_in_pool(pool, default_params("москва"))
            .await
            .unwrap();
        assert_eq!(ru.total_count, 1);
        assert_eq!(ru.results[0].id, "ru1");

        // Negation (`-`) excludes matching document
        let neg = search_articles_in_pool(pool, default_params("World -москва"))
            .await
            .unwrap();
        assert_eq!(neg.total_count, 1);
        assert_eq!(neg.results[0].id, "fr1");

        // Malformed punctuation query must never error
        let weird = search_articles_in_pool(pool, default_params("\"\"***()::---"))
            .await
            .unwrap();
        assert_eq!(weird.total_count, 0);

        db.close().await;
        cleanup_db(&path);
    }

    #[test]
    fn build_fts_query_handles_special_chars_phrases_and_operators() {
        assert_eq!(build_fts_query("  "), "");
        assert_eq!(build_fts_query("***()::"), "");
        assert_eq!(
            build_fts_query("বাংলাদেশ ক্রিকেট"),
            "\"বাংলাদেশ\"* AND \"ক্রিকেট\"*"
        );
        assert_eq!(
            build_fts_query("\"ঢাকা মেট্রো\" রেল*"),
            "\"ঢাকা মেট্রো\" AND \"রেল\"*"
        );
        assert_eq!(
            build_fts_query("ক্রিকেট OR ফুটবল"),
            "\"ক্রিকেট\"* OR \"ফুটবল\"*"
        );
        assert_eq!(build_fts_query("ক্রিকেট -ফুটবল"), "\"ক্রিকেট\"* NOT \"ফুটবল\"*");
    }
}
