/**
 * High-Level Local Generative AI Features (Pillar 2)
 *
 * Every feature caches results in SQLite `ai_cache`, prefers a local LLM or Browser Built-in AI
 * when available, and degrades gracefully to grounded Offline Bangla NLP so every button works
 * 100% locally with zero cloud dependency.
 */

import {
    getAiCacheEntry,
    saveAiCacheEntry,
} from '../database/repositories/aiRepository.js';
import {
    computeBuiltinSemanticVector,
    cosineSimilarity,
} from './embeddingEngine.js';
import {
    detectTextLanguage,
    runLocalGeneration,
    translateTextLocally,
} from './generativeEngine.js';
import {
    generateExtractiveSummary,
} from '../../utils/textAnalysis.js';
import {
    normalizeBanglaText,
    splitIntoSentences,
    stripHtmlTags,
} from '../../utils/articleCleaner.js';
import type { NewsArticle } from '../../types/index.js';

function shortHash(input: string): string {
    let h = 5381;
    for (let i = 0; i < input.length; i++) {
        h = ((h << 5) + h) ^ input.charCodeAt(i);
    }
    return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------------------
// 1. Instant Bangla <-> English Article Translation
// ---------------------------------------------------------------------------

export interface TranslatedArticlePayload {
    sourceLang: 'bn' | 'en';
    targetLang: 'bn' | 'en';
    translatedTitle: string;
    translatedParagraphs: string[];
    provider: string;
}

export async function translateArticleLocally(
    articleId: string,
    title: string,
    bodyText: string,
    requestedTarget?: 'bn' | 'en'
): Promise<TranslatedArticlePayload | { error: string }> {
    const cleanBody = stripHtmlTags(bodyText || '').trim();
    const sourceLang = detectTextLanguage(`${title} ${cleanBody.slice(0, 300)}`);
    const targetLang: 'bn' | 'en' = requestedTarget ?? (sourceLang === 'en' ? 'bn' : 'en');

    const cacheKey = `translate::${articleId}::${targetLang}::${shortHash(title + cleanBody.slice(0, 400))}`;
    try {
        const cached = await getAiCacheEntry<TranslatedArticlePayload>(cacheKey);
        if (cached?.payload?.translatedParagraphs?.length) {
            return cached.payload;
        }
    } catch {
        // ignore cache read error
    }

    const paragraphs = cleanBody
        .split(/\n{2,}/)
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .filter((p) => p.length > 0)
        .slice(0, 14);

    // Combine into bounded chunks so translation preserves paragraph boundaries
    const titleRes = await translateTextLocally(title, sourceLang, targetLang);
    if (!titleRes) {
        return {
            error:
                'লোকাল অনুবাদের জন্য Chrome/Edge Built-in Translator API অথবা সেটিংস থেকে লোকাল Ollama/LM Studio (যেমন gemma3 বা qwen2.5) চালু করুন।',
        };
    }

    const translatedParagraphs: string[] = [];
    // Batch up to 3 paragraphs per call to keep local inference fast and cohesive
    for (let i = 0; i < paragraphs.length; i += 3) {
        const chunk = paragraphs.slice(i, i + 3);
        const joined = chunk.join('\n\n');
        const res = await translateTextLocally(joined, sourceLang, targetLang);
        if (res?.translatedText) {
            const parts = res.translatedText
                .split(/\n{2,}/)
                .map((p) => p.trim())
                .filter(Boolean);
            translatedParagraphs.push(...(parts.length > 0 ? parts : [res.translatedText]));
        } else {
            translatedParagraphs.push(...chunk);
        }
    }

    const payload: TranslatedArticlePayload = {
        sourceLang,
        targetLang,
        translatedTitle: titleRes.translatedText,
        translatedParagraphs,
        provider: titleRes.provider,
    };

    void saveAiCacheEntry(cacheKey, 'translation', titleRes.provider, payload).catch(() => {});
    return payload;
}

// ---------------------------------------------------------------------------
// 2. Multi-Source Cluster Synthesis ("এক নজরে সব সূত্র")
// ---------------------------------------------------------------------------

export interface ClusterSynthesisPayload {
    overview: string;
    keyPoints: string[];
    sourceAngles: Array<{ source: string; angle: string }>;
    provider: string;
}

function buildOfflineClusterSynthesis(articles: NewsArticle[]): ClusterSynthesisPayload {
    const primary = articles[0];
    const combinedText = articles
        .map((a) => stripHtmlTags(a.summary || a.shortContent || a.content || a.title || ''))
        .filter((t) => t.length > 20)
        .join(' ');

    const overview =
        generateExtractiveSummary(combinedText || primary.title, primary.title, {
            maxChars: 280,
            maxSentences: 2,
        }) || primary.title;

    // Extract distinct angles per source (pick each source's headline/lead differing most from primary)
    const primaryVec = computeBuiltinSemanticVector(primary.title || '');
    const sourceAngles: Array<{ source: string; angle: string }> = [];
    const seenSources = new Set<string>();

    for (const art of articles) {
        if (!art.source || seenSources.has(art.source)) continue;
        seenSources.add(art.source);
        const lead = stripHtmlTags(art.summary || art.shortContent || '').trim();
        const candidate = lead && lead !== art.title && lead.length > 30
            ? (splitIntoSentences(lead)[0] || lead).slice(0, 140)
            : art.title;
        sourceAngles.push({
            source: art.source,
            angle: normalizeBanglaText(candidate),
        });
        if (sourceAngles.length >= 5) break;
    }

    // Build deduplicated key points across the cluster
    const allSentences = articles
        .flatMap((a) => splitIntoSentences(stripHtmlTags(a.summary || a.shortContent || a.content || '')))
        .map((s) => normalizeBanglaText(s).trim())
        .filter((s) => s.length >= 30 && s.length <= 190);

    const keyPoints: string[] = [];
    const selectedVecs: Float32Array[] = [];
    for (const sent of allSentences) {
        const vec = computeBuiltinSemanticVector(sent);
        const simToPrimary = cosineSimilarity(vec, primaryVec);
        if (simToPrimary < 0.12 && selectedVecs.length > 0) continue;
        const tooSimilar = selectedVecs.some((prev) => cosineSimilarity(prev, vec) > 0.72);
        if (!tooSimilar) {
            keyPoints.push(sent);
            selectedVecs.push(vec);
        }
        if (keyPoints.length >= 3) break;
    }

    return {
        overview,
        keyPoints,
        sourceAngles,
        provider: 'Offline NLP',
    };
}

export async function synthesizeStoryCluster(
    articles: NewsArticle[]
): Promise<ClusterSynthesisPayload> {
    if (!articles || articles.length === 0) {
        return { overview: '', keyPoints: [], sourceAngles: [], provider: 'Offline NLP' };
    }

    const idsKey = articles
        .map((a) => a.id)
        .sort()
        .join('|');
    const cacheKey = `cluster::${shortHash(idsKey)}`;

    try {
        const cached = await getAiCacheEntry<ClusterSynthesisPayload>(cacheKey);
        if (cached?.payload?.overview) {
            return cached.payload;
        }
    } catch {
        // ignore
    }

    const offlineFallback = buildOfflineClusterSynthesis(articles);

    // Attempt local generative LLM synthesis for richer neutral multi-source comparison
    const digestInput = articles
        .slice(0, 6)
        .map((a, idx) => {
            const snippet = stripHtmlTags(a.summary || a.shortContent || a.content || '').slice(0, 320);
            return `[${idx + 1}] ${a.source}: ${a.title}\n${snippet}`;
        })
        .join('\n\n');

    const gen = await runLocalGeneration({
        systemPrompt:
            'You are a neutral Bangladeshi news editor. Synthesize multiple outlets covering the same event in natural, concise Bangla (বাংলা). Return plain text with:\nSUMMARY: (2 neutral sentences)\nPOINTS:\n- (3 short factual bullets)\nANGLES:\n- SourceName: (what unique angle or emphasis this source added)',
        prompt: digestInput,
        maxTokens: 450,
        temperature: 0.2,
        timeoutMs: 30000,
    });

    if (gen?.text && /[\u0980-\u09FF]/.test(gen.text)) {
        const lines = gen.text.split('\n').map((l) => l.trim()).filter(Boolean);
        let section: 'summary' | 'points' | 'angles' = 'summary';
        const summaryLines: string[] = [];
        const points: string[] = [];
        const angles: Array<{ source: string; angle: string }> = [];

        for (const line of lines) {
            if (/^SUMMARY\s*:/i.test(line)) {
                section = 'summary';
                const rest = line.replace(/^SUMMARY\s*:/i, '').trim();
                if (rest) summaryLines.push(rest);
                continue;
            }
            if (/^POINTS\s*:/i.test(line)) {
                section = 'points';
                continue;
            }
            if (/^ANGLES\s*:/i.test(line)) {
                section = 'angles';
                continue;
            }
            const cleanBullet = line.replace(/^[-•*]\s*/, '').trim();
            if (section === 'summary') {
                summaryLines.push(cleanBullet);
            } else if (section === 'points' && cleanBullet.length > 8) {
                points.push(cleanBullet);
            } else if (section === 'angles' && cleanBullet.includes(':')) {
                const colonIdx = cleanBullet.indexOf(':');
                const src = cleanBullet.slice(0, colonIdx).trim();
                const ang = cleanBullet.slice(colonIdx + 1).trim();
                if (src && ang) angles.push({ source: src, angle: ang });
            }
        }

        const result: ClusterSynthesisPayload = {
            overview: summaryLines.join(' ').trim() || offlineFallback.overview,
            keyPoints: points.length > 0 ? points.slice(0, 4) : offlineFallback.keyPoints,
            sourceAngles: angles.length > 0 ? angles.slice(0, 5) : offlineFallback.sourceAngles,
            provider: gen.provider,
        };
        void saveAiCacheEntry(cacheKey, 'cluster_synthesis', gen.provider, result, 12 * 60 * 60 * 1000).catch(() => {});
        return result;
    }

    return offlineFallback;
}

// ---------------------------------------------------------------------------
// 3. AI Executive Daily Edition Briefing
// ---------------------------------------------------------------------------

export interface DailyBriefingPayload {
    briefing: string;
    takeaways: string[];
    provider: string;
}

export async function generateDailyEditionBriefing(
    editionLabel: string,
    articles: NewsArticle[],
    forceRefresh = false
): Promise<DailyBriefingPayload> {
    const topArticles = articles.slice(0, 10);
    if (topArticles.length === 0) {
        return { briefing: '', takeaways: [], provider: 'Offline NLP' };
    }

    const fingerprint = shortHash(
        `${editionLabel}::${topArticles.map((a) => a.id).join(',')}`
    );
    const cacheKey = `digest_briefing::${fingerprint}`;

    if (!forceRefresh) {
        try {
            const cached = await getAiCacheEntry<DailyBriefingPayload>(cacheKey);
            if (cached?.payload?.briefing) {
                return cached.payload;
            }
        } catch {
            // ignore
        }
    }

    // Offline grounded briefing fallback
    const leadTitles = topArticles.slice(0, 5).map((a) => normalizeBanglaText(a.title));
    const offlineTakeaways = topArticles.slice(0, 5).map((a) => {
        const excerpt = stripHtmlTags(a.summary || a.shortContent || '').trim();
        const firstSent = splitIntoSentences(excerpt)[0] || '';
        return firstSent && firstSent.length > 35 && firstSent !== a.title
            ? `${a.title} — ${firstSent.slice(0, 120)}`
            : `${a.title} (${a.source})`;
    });
    const offlineBriefing = `${editionLabel}-এর প্রধান খবরগুলোর মধ্যে উল্লেখযোগ্য হলো— ${leadTitles.slice(0, 3).join('। ')}।`;

    const promptBody = topArticles
        .map(
            (a, i) =>
                `${i + 1}. [${a.category || 'General'} | ${a.source}] ${a.title}\n${stripHtmlTags(
                    a.summary || a.shortContent || ''
                ).slice(0, 200)}`
        )
        .join('\n\n');

    const gen = await runLocalGeneration({
        systemPrompt: `You are a concise Bengali morning/evening news anchor preparing the "${editionLabel}" briefing. Write in natural Bangla (বাংলা). Format strictly as:\nBRIEFING: (1 cohesive 3-sentence executive summary of the day's top developments)\nTAKEAWAYS:\n- (4 short one-line key takeaways)`,
        prompt: promptBody,
        maxTokens: 480,
        temperature: 0.25,
        timeoutMs: 35000,
    });

    if (gen?.text && /[\u0980-\u09FF]/.test(gen.text)) {
        const lines = gen.text.split('\n').map((l) => l.trim()).filter(Boolean);
        let inTakeaways = false;
        const briefLines: string[] = [];
        const takeaways: string[] = [];

        for (const line of lines) {
            if (/^BRIEFING\s*:/i.test(line)) {
                inTakeaways = false;
                const rest = line.replace(/^BRIEFING\s*:/i, '').trim();
                if (rest) briefLines.push(rest);
                continue;
            }
            if (/^TAKEAWAYS\s*:/i.test(line)) {
                inTakeaways = true;
                continue;
            }
            const clean = line.replace(/^[-•*]\s*/, '').trim();
            if (inTakeaways && clean.length > 8) {
                takeaways.push(clean);
            } else if (!inTakeaways) {
                briefLines.push(clean);
            }
        }

        const result: DailyBriefingPayload = {
            briefing: briefLines.join(' ').trim() || offlineBriefing,
            takeaways: takeaways.length > 0 ? takeaways.slice(0, 5) : offlineTakeaways,
            provider: gen.provider,
        };
        void saveAiCacheEntry(cacheKey, 'daily_briefing', gen.provider, result, 6 * 60 * 60 * 1000).catch(() => {});
        return result;
    }

    return {
        briefing: offlineBriefing,
        takeaways: offlineTakeaways,
        provider: 'Offline NLP',
    };
}

// ---------------------------------------------------------------------------
// 4. "Ask This Article" & Selected-Text Explainer (Grounded Local Q&A)
// ---------------------------------------------------------------------------

export interface ArticleQaResponse {
    answer: string;
    citations: string[];
    provider: string;
}

function answerArticleOfflineSemantic(
    articleTitle: string,
    articleBody: string,
    question: string,
    selectedExcerpt?: string
): ArticleQaResponse {
    const cleanBody = normalizeBanglaText(stripHtmlTags(articleBody || ''));
    const sentences = splitIntoSentences(cleanBody)
        .map((s) => s.trim())
        .filter((s) => s.length >= 25);

    if (sentences.length === 0) {
        return {
            answer: articleTitle || 'এই প্রতিবেদনের পর্যাপ্ত তথ্য এখনো লোড হয়নি।',
            citations: [],
            provider: 'Offline Semantic QA',
        };
    }

    // Special quick-intent handling for "মূল পয়েন্ট" / key points
    if (/মূল\s*পয়েন্ট|সারসংক্ষেপ|key\s*point|summary/i.test(question)) {
        const summary = generateExtractiveSummary(cleanBody, articleTitle, {
            maxChars: 360,
            maxSentences: 3,
        });
        return {
            answer: summary || sentences.slice(0, 2).join(' '),
            citations: sentences.slice(0, 2),
            provider: 'Offline Semantic QA',
        };
    }

    const queryText = selectedExcerpt ? `${question} ${selectedExcerpt}` : question;
    const queryVec = computeBuiltinSemanticVector(queryText);

    const scored = sentences.map((sentence, idx) => {
        const sentVec = computeBuiltinSemanticVector(sentence);
        const sim = cosineSimilarity(queryVec, sentVec);
        // Mild lead-position preference for tie-breaking
        const posBoost = idx < 3 ? 0.04 : 0;
        return { sentence, idx, score: sim + posBoost };
    });

    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, 3).sort((a, b) => a.idx - b.idx);
    const citations = top.map((t) => t.sentence);

    return {
        answer: citations.join(' '),
        citations,
        provider: 'Offline Semantic QA',
    };
}

export async function askArticleQuestion(
    article: { id?: string; title: string; content: string; source?: string },
    question: string,
    selectedExcerpt?: string
): Promise<ArticleQaResponse> {
    const trimmedQ = question.trim();
    const cleanBody = stripHtmlTags(article.content || '').slice(0, 5500);
    if (!trimmedQ) {
        return { answer: '', citations: [], provider: 'Offline Semantic QA' };
    }

    const offlineAns = answerArticleOfflineSemantic(
        article.title,
        cleanBody,
        trimmedQ,
        selectedExcerpt
    );

    const excerptBlock = selectedExcerpt?.trim()
        ? `\nSelected excerpt to explain:\n"${selectedExcerpt.trim().slice(0, 400)}"\n`
        : '';

    const isBanglaQuestion = detectTextLanguage(`${trimmedQ} ${article.title}`) === 'bn';
    const langInstruction = isBanglaQuestion
        ? 'Answer in clear, natural Bangla (বাংলা).'
        : 'Answer in clear, concise English.';

    const gen = await runLocalGeneration({
        systemPrompt: `You are an on-device reading assistant. Answer ONLY using facts from the provided news article—never invent facts outside the text. ${langInstruction} Keep the answer to 2–4 concise sentences.`,
        prompt: `Headline: ${article.title}\nSource: ${article.source || ''}\n${excerptBlock}\nArticle:\n${cleanBody}\n\nQuestion: ${trimmedQ}`,
        maxTokens: 320,
        temperature: 0.2,
        timeoutMs: 30000,
    });

    if (gen?.text) {
        return {
            answer: gen.text,
            citations: offlineAns.citations.slice(0, 2),
            provider: gen.provider,
        };
    }

    return offlineAns;
}

// ---------------------------------------------------------------------------
// 5. Smart Photo Card Copy & Highlight Generator
// ---------------------------------------------------------------------------

export interface PhotoCardCopySuggestion {
    headline: string;
    subtitle: string;
    provider: string;
}

function buildOfflinePhotoCardCopy(
    title: string,
    body: string,
    ratioId: string
): PhotoCardCopySuggestion {
    const cleanTitle = normalizeBanglaText(title || '').trim();
    const maxHeadlineChars = ratioId === '9:16' || ratioId === '4:5' ? 68 : 88;
    let headline = cleanTitle;
    if (headline.length > maxHeadlineChars) {
        const cut = headline.slice(0, maxHeadlineChars);
        const lastSpace = cut.lastIndexOf(' ');
        headline = `${(lastSpace > 30 ? cut.slice(0, lastSpace) : cut).trim()}…`;
    }

    // Auto-wrap the strongest 2-3 word impact phrase in **...** highlight syntax if not already highlighted
    if (!headline.includes('**')) {
        const words = headline.split(/\s+/);
        if (words.length >= 4) {
            const start = Math.min(words.length - 2, Math.max(1, Math.floor(words.length / 2) - 1));
            const end = Math.min(words.length, start + 2);
            const highlighted = [
                ...words.slice(0, start),
                `**${words.slice(start, end).join(' ')}**`,
                ...words.slice(end),
            ].join(' ');
            headline = highlighted;
        }
    }

    const subtitle = generateExtractiveSummary(stripHtmlTags(body || ''), cleanTitle, {
        maxChars: ratioId === '16:9' ? 160 : 190,
        maxSentences: 2,
    });

    return {
        headline,
        subtitle,
        provider: 'Offline NLP',
    };
}

export async function suggestPhotoCardCopy(
    article: { title: string; content?: string; summary?: string | null },
    ratioId: string
): Promise<PhotoCardCopySuggestion> {
    const body = article.summary || article.content || '';
    const offline = buildOfflinePhotoCardCopy(article.title, body, ratioId);

    const gen = await runLocalGeneration({
        systemPrompt:
            'You are a Bangladeshi social-media news designer creating copy for a 1080p news Photo Card. Write in punchy, factual Bangla (বাংলা). Return strictly:\nHEADLINE: (1 crisp headline <= 70 chars with the 2 most impactful words wrapped in **double asterisks**)\nSUBTITLE: (1 concise 18–26 word summary sentence)',
        prompt: `Aspect Ratio: ${ratioId}\nOriginal Headline: ${article.title}\nArticle Excerpt: ${stripHtmlTags(body).slice(0, 1200)}`,
        maxTokens: 220,
        temperature: 0.3,
        timeoutMs: 25000,
    });

    if (gen?.text && /[\u0980-\u09FF]/.test(gen.text)) {
        const hMatch = gen.text.match(/HEADLINE\s*:\s*(.+)/i);
        const sMatch = gen.text.match(/SUBTITLE\s*:\s*(.+)/i);
        const headline = hMatch?.[1]?.trim() || offline.headline;
        const subtitle = sMatch?.[1]?.trim() || offline.subtitle;
        return { headline, subtitle, provider: gen.provider };
    }

    return offline;
}
