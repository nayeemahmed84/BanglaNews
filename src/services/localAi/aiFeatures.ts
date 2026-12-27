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
    runLocalStructuredJson,
    translateTextLocally,
} from './generativeEngine.js';
import {
    generateExtractiveSummary,
    getSummaryContentHash,
    HARD_MAX_CARD_SUMMARY_CHARS,
    MAX_CARD_SUMMARY_CHARS,
    publishFullArticleSummary,
} from '../../utils/textAnalysis.js';
import {
    normalizeBanglaText,
    polishInlinePunctuation,
    stripLeadingDecorativeSymbols,
    splitIntoSentences,
    stripHtmlTags,
} from '../../utils/articleCleaner.js';
import {
    getCachedLocalAiConfig,
    hasConfiguredLocalLlm,
} from './config.js';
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
    /** Shared factual points confirmed across multiple outlets. */
    agreements?: string[];
    /** Conflicting numbers, claims, or framing differences between outlets. */
    differences?: string[];
    /** Context or unanswered questions missing across the reports. */
    missingContext?: string[];
    /** Brief note separating reported facts from commentary/opinion. */
    factVsOpinion?: string;
    provider: string;
}

function extractNumericTokens(text: string): string[] {
    const normalized = text.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));
    const matches = normalized.match(/\d+(?:[.,]\d+)?(?:\s*(?:কোটি|লাখ|হাজার|শতাংশ|%|টাকা|ডলার|জন|টি|crore|lakh|million|billion))?/gi);
    return matches ? Array.from(new Set(matches.map((m) => m.trim()))).slice(0, 6) : [];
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
    const perSourceNums = new Map<string, string[]>();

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
        const nums = extractNumericTokens(`${art.title} ${lead || stripHtmlTags(art.content || '').slice(0, 300)}`);
        if (nums.length > 0) perSourceNums.set(art.source, nums);
        if (sourceAngles.length >= 5) break;
    }

    // Build deduplicated key points across the cluster
    const allSentences = articles
        .flatMap((a) => splitIntoSentences(stripHtmlTags(a.summary || a.shortContent || a.content || '')))
        .map((s) => normalizeBanglaText(s).trim())
        .filter((s) => s.length >= 30 && s.length <= 190);

    const keyPoints: string[] = [];
    const selectedVecs: Float32Array[] = [];
    const agreements: string[] = [];

    for (const sent of allSentences) {
        const vec = computeBuiltinSemanticVector(sent);
        const simToPrimary = cosineSimilarity(vec, primaryVec);
        if (simToPrimary < 0.12 && selectedVecs.length > 0) continue;
        const matchedIdx = selectedVecs.findIndex((prev) => cosineSimilarity(prev, vec) > 0.65);
        if (matchedIdx >= 0) {
            if (agreements.length < 2 && !agreements.includes(keyPoints[matchedIdx])) {
                agreements.push(keyPoints[matchedIdx]);
            }
            continue;
        }
        keyPoints.push(sent);
        selectedVecs.push(vec);
        if (keyPoints.length >= 4) break;
    }

    // Detect numeric discrepancies across outlets reporting on the same event
    const differences: string[] = [];
    const numEntries = Array.from(perSourceNums.entries());
    if (numEntries.length >= 2) {
        const allNumSets = numEntries.map(([, nums]) => new Set(nums));
        const sharedNums = numEntries[0][1].filter((n) => allNumSets.every((s) => s.has(n)));
        for (const [src, nums] of numEntries) {
            const unique = nums.filter((n) => !sharedNums.includes(n));
            if (unique.length > 0 && differences.length < 3) {
                differences.push(`${src} উল্লেখ করেছে: ${unique.slice(0, 2).join(', ')}`);
            }
        }
    }

    const hasOpinionTone = articles.some((a) =>
        /মতামত|বিশ্লেষণ|সম্পাদকীয়|কলাম|opinion|editorial|analysis/i.test(`${a.title} ${a.category || ''}`)
    );

    return {
        overview,
        keyPoints: keyPoints.slice(0, 3),
        sourceAngles,
        agreements,
        differences,
        missingContext: [],
        factVsOpinion: hasOpinionTone
            ? 'কিছু প্রতিবেদনে বিশ্লেষণ/মতামতধর্মী ভাষা রয়েছে; মূল তথ্য যাচাই করে পড়ুন।'
            : 'অধিকাংশ প্রতিবেদন ঘটনাভিত্তিক (Factual)।',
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
    const cacheKey = `cluster::v2::${shortHash(idsKey)}`;

    try {
        const cached = await getAiCacheEntry<ClusterSynthesisPayload>(cacheKey);
        if (cached?.payload?.overview) {
            return cached.payload;
        }
    } catch {
        // ignore
    }

    const offlineFallback = buildOfflineClusterSynthesis(articles);

    // Attempt structured JSON local LLM synthesis for rich multi-source fact comparison
    const digestInput = articles
        .slice(0, 6)
        .map((a, idx) => {
            const snippet = stripHtmlTags(a.summary || a.shortContent || a.content || '').slice(0, 360);
            return `[${idx + 1}] ${a.source}: ${a.title}\n${snippet}`;
        })
        .join('\n\n');

    interface StructuredClusterJson {
        overview?: string;
        keyPoints?: string[];
        agreements?: string[];
        differences?: string[];
        missingContext?: string[];
        factVsOpinion?: string;
        sourceAngles?: Array<{ source?: string; angle?: string }>;
    }

    const jsonRes = await runLocalStructuredJson<StructuredClusterJson>(
        {
            systemPrompt:
                'You are a neutral Bangladeshi news editor comparing multiple outlets covering the same event. Respond ONLY in valid JSON with natural Bangla (বাংলা) string values:\n{"overview":"2 neutral sentences","keyPoints":["3 short facts"],"agreements":["facts agreed by multiple outlets"],"differences":["differing numbers, claims, or framing across outlets"],"missingContext":["unanswered questions or missing facts"],"factVsOpinion":"1 concise note distinguishing facts vs commentary","sourceAngles":[{"source":"OutletName","angle":"unique focus"}]}',
            prompt: digestInput,
            maxTokens: 650,
            temperature: 0.15,
            timeoutMs: 35000,
        },
        (val): val is StructuredClusterJson =>
            Boolean(val && typeof val === 'object' && typeof (val as StructuredClusterJson).overview === 'string')
    );

    if (jsonRes?.data?.overview && /[\u0980-\u09FF]/.test(jsonRes.data.overview)) {
        const d = jsonRes.data;
        const cleanAngles = Array.isArray(d.sourceAngles)
            ? d.sourceAngles
                  .filter((a) => a?.source && a?.angle)
                  .map((a) => ({ source: String(a.source).trim(), angle: String(a.angle).trim() }))
                  .slice(0, 5)
            : [];
        const result: ClusterSynthesisPayload = {
            overview: (d.overview ?? '').trim(),
            keyPoints: Array.isArray(d.keyPoints) && d.keyPoints.length > 0
                ? d.keyPoints.map(String).filter(Boolean).slice(0, 4)
                : offlineFallback.keyPoints,
            sourceAngles: cleanAngles.length > 0 ? cleanAngles : offlineFallback.sourceAngles,
            agreements: Array.isArray(d.agreements)
                ? d.agreements.map(String).filter(Boolean).slice(0, 4)
                : offlineFallback.agreements,
            differences: Array.isArray(d.differences)
                ? d.differences.map(String).filter(Boolean).slice(0, 4)
                : offlineFallback.differences,
            missingContext: Array.isArray(d.missingContext)
                ? d.missingContext.map(String).filter(Boolean).slice(0, 3)
                : [],
            factVsOpinion: typeof d.factVsOpinion === 'string' && d.factVsOpinion.trim()
                ? d.factVsOpinion.trim()
                : offlineFallback.factVsOpinion,
            provider: jsonRes.provider,
        };
        void saveAiCacheEntry(cacheKey, 'cluster_synthesis', jsonRes.provider, result, 12 * 60 * 60 * 1000).catch(() => {});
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
    selectedExcerpt?: string,
    options: { onToken?: (delta: string, fullText: string) => void; signal?: AbortSignal } = {}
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
        onToken: options.onToken,
        signal: options.signal,
    });

    if (gen?.text) {
        // Cross-view sync: if user asked for key points / summary, upgrade the Home Page NewsCard too
        if (article.id && /মূল\s*পয়েন্ট|সারসংক্ষেপ|key\s*point|summary/i.test(trimmedQ)) {
            const cardSynced = cleanAiSummaryOutput(gen.text, HARD_MAX_CARD_SUMMARY_CHARS);
            if (cardSynced.length >= 25) {
                void publishFullArticleSummary(article.id, cardSynced, {
                    contentHash: getSummaryContentHash(cleanBody, article.title),
                }).catch(() => {});
            }
        }
        return {
            answer: gen.text,
            citations: offlineAns.citations.slice(0, 2),
            provider: gen.provider,
        };
    }

    // Even in Offline Semantic QA mode, sync the whole-article summary back to Home Page cards
    if (article.id && /মূল\s*পয়েন্ট|সারসংক্ষেপ|key\s*point|summary/i.test(trimmedQ) && offlineAns.answer.length >= 25) {
        const cardSynced = cleanAiSummaryOutput(offlineAns.answer, HARD_MAX_CARD_SUMMARY_CHARS);
        if (cardSynced.length >= 25) {
            void publishFullArticleSummary(article.id, cardSynced, {
                contentHash: getSummaryContentHash(cleanBody, article.title),
            }).catch(() => {});
        }
    }

    return offlineAns;
}

// ---------------------------------------------------------------------------
// 5. Unified Whole-Article Local AI Summary (Home Page NewsCard & Photo Card)
// ---------------------------------------------------------------------------

export type WholeArticleSummaryPreset = 'card' | 'photo-card';

export interface PhotoCardSummaryLimits {
    normalizedRatio: 'square' | 'portrait' | 'story' | 'landscape';
    maxChars: number;
    maxSentences: number;
    maxHeadlineChars: number;
}

export function getPhotoCardSummaryLimits(ratioId: string): PhotoCardSummaryLimits {
    const r = String(ratioId || 'square').toLowerCase();
    if (r === 'story' || r === '9:16') {
        return { normalizedRatio: 'story', maxChars: 350, maxSentences: 3, maxHeadlineChars: 72 };
    }
    if (r === 'portrait' || r === '4:5') {
        return { normalizedRatio: 'portrait', maxChars: 280, maxSentences: 3, maxHeadlineChars: 72 };
    }
    if (r === 'landscape' || r === '16:9') {
        return { normalizedRatio: 'landscape', maxChars: 280, maxSentences: 3, maxHeadlineChars: 88 };
    }
    return { normalizedRatio: 'square', maxChars: 210, maxSentences: 2, maxHeadlineChars: 76 };
}

function cleanAiSummaryOutput(raw: string, maxChars: number): string {
    const cleaned = stripLeadingDecorativeSymbols(
        polishInlinePunctuation(
            normalizeBanglaText(
                raw
                    .replace(/^(?:SUMMARY|সারাংশ|সারসংক্ষেপ|মূল\s*পয়েন্ট)\s*[:\-–—]\s*/i, '')
                    .replace(/^[-•*]\s+/gm, '')
                    .replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1')
                    .replace(/\s*\n+\s*/g, ' ')
                    .trim()
            )
        )
    ).trim();

    if (!cleaned) return '';
    const hardCap = Math.round(maxChars * 1.15);
    if (cleaned.length <= hardCap) {
        if (/[।.!?…]$/.test(cleaned)) return cleaned;
        return cleaned + (/[\u0980-\u09FF]/.test(cleaned) ? '।' : '.');
    }

    // Prefer keeping whole sentences within the budget before trimming
    const sents = splitIntoSentences(cleaned);
    let acc = '';
    for (const sent of sents) {
        const next = acc ? `${acc} ${sent}` : sent;
        if (next.length > hardCap) break;
        acc = next;
    }
    if (acc.length >= Math.min(80, maxChars * 0.45)) {
        return acc;
    }

    const slice = cleaned.slice(0, maxChars - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = (lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice)
        .replace(/[,;:\-–—\s]+$/, '')
        .trim();
    return `${cut}…`;
}

// Serial queue (concurrency = 1) so Local LLM card/photo-card upgrades never choke local CPU/GPU
interface SerialLlmQueueItem {
    signal?: AbortSignal;
    priority: boolean;
    run: () => Promise<void>;
    cancel: () => void;
}

let activeLlmSummaryWorkers = 0;
const llmSummaryQueue: SerialLlmQueueItem[] = [];

function drainLlmSummaryQueue(): void {
    while (activeLlmSummaryWorkers < 1 && llmSummaryQueue.length > 0) {
        const next = llmSummaryQueue.shift();
        if (!next) break;
        if (next.signal?.aborted) {
            next.cancel();
            continue;
        }
        activeLlmSummaryWorkers++;
        next.run()
            .catch(() => {})
            .finally(() => {
                activeLlmSummaryWorkers--;
                drainLlmSummaryQueue();
            });
    }
}

function enqueueSerialLlmTask<T>(
    fn: () => Promise<T>,
    options: { signal?: AbortSignal; priority?: boolean } = {}
): Promise<T | null> {
    if (options.signal?.aborted) return Promise.resolve(null);
    return new Promise<T | null>((resolve) => {
        const item: SerialLlmQueueItem = {
            signal: options.signal,
            priority: Boolean(options.priority),
            cancel: () => resolve(null),
            run: async () => {
                if (options.signal?.aborted) {
                    resolve(null);
                    return;
                }
                try {
                    resolve(await fn());
                } catch {
                    resolve(null);
                }
            },
        };

        if (options.priority) {
            llmSummaryQueue.unshift(item);
        } else {
            llmSummaryQueue.push(item);
        }
        drainLlmSummaryQueue();
    });
}

export interface WholeArticleSummaryResult {
    summary: string;
    provider: string;
    isLlm: boolean;
}

export interface SummarizeWholeArticleOptions {
    preset?: WholeArticleSummaryPreset;
    ratioId?: string;
    allowLocalLlm?: boolean;
    forceRefresh?: boolean;
    priority?: boolean;
    signal?: AbortSignal;
    onOfflineReady?: (summary: string) => void;
}

/**
 * Unified 3-tier Local AI whole-article summarizer shared by Home Page NewsCards & Photo Cards:
 * - Tier 0: SQLite `ai_cache` hit (0ms)
 * - Tier 1: Instant Offline Semantic whole-article summary (<5ms, same engine as "মূল পয়েন্ট কী?")
 * - Tier 2: Serialized Local LLM upgrade (Ollama / LM Studio / Browser Prompt API) when enabled
 */
export async function summarizeWholeArticleLocally(
    article: { id?: string; link?: string; title: string; content?: string; summary?: string | null; source?: string },
    options: SummarizeWholeArticleOptions = {}
): Promise<WholeArticleSummaryResult> {
    const preset: WholeArticleSummaryPreset = options.preset ?? 'card';
    const ratioLimits = getPhotoCardSummaryLimits(options.ratioId || 'square');
    const maxChars = preset === 'photo-card' ? ratioLimits.maxChars : MAX_CARD_SUMMARY_CHARS;
    const maxSentences = preset === 'photo-card' ? ratioLimits.maxSentences : 3;

    // Prefer full article body over short RSS snippet
    const rawBody =
        (article.content && stripHtmlTags(article.content).trim().length >= 80
            ? article.content
            : '') ||
        article.summary ||
        article.content ||
        '';
    const cleanBody = normalizeBanglaText(stripHtmlTags(rawBody)).trim();
    const cleanTitle = normalizeBanglaText(article.title || '').trim();

    if (cleanBody.length < 40) {
        return {
            summary: cleanBody,
            provider: 'Offline Semantic QA',
            isLlm: false,
        };
    }

    const articleKey = String(article.id || article.link || 'anon');
    const contentHash = getSummaryContentHash(cleanBody.slice(0, 4500), cleanTitle);
    const ratioKey = preset === 'photo-card' ? ratioLimits.normalizedRatio : 'card';
    const cacheKey = `whole_summary::${preset}::${ratioKey}::${articleKey}::${contentHash}`;

    // Tier 0: Check cached Local LLM summary in SQLite `ai_cache`
    if (!options.forceRefresh) {
        try {
            const cached = await getAiCacheEntry<WholeArticleSummaryResult>(cacheKey);
            if (cached?.payload?.summary) {
                if (preset === 'card' && articleKey !== 'anon') {
                    void publishFullArticleSummary(articleKey, cached.payload.summary, {
                        contentHash,
                    }).catch(() => {});
                }
                return cached.payload;
            }
        } catch {
            // Non-fatal cache read failure
        }
    }

    // Tier 1: Instant Offline Semantic whole-article summary (<5ms)
    const offlineSummary = generateExtractiveSummary(cleanBody, cleanTitle, {
        maxChars,
        maxSentences,
    });
    if (offlineSummary) {
        options.onOfflineReady?.(offlineSummary);
    }

    const config = getCachedLocalAiConfig();
    const shouldTryLlm =
        options.allowLocalLlm !== undefined
            ? options.allowLocalLlm
            : preset === 'photo-card'
              ? true
              : config.autoLocalLlmCardSummaries;

    if (!shouldTryLlm || !hasConfiguredLocalLlm(config) || options.signal?.aborted) {
        if (preset === 'card' && articleKey !== 'anon' && offlineSummary) {
            void publishFullArticleSummary(articleKey, offlineSummary, { contentHash }).catch(() => {});
        }
        return {
            summary: offlineSummary,
            provider: 'Offline Semantic QA',
            isLlm: false,
        };
    }

    // Tier 2: Serial Local LLM upgrade (concurrency = 1, abortable on scroll-away)
    const isBangla = detectTextLanguage(`${cleanTitle} ${cleanBody.slice(0, 300)}`) === 'bn';
    const langInstruction = isBangla
        ? 'Write in natural, factual journalistic Bangla (বাংলা).'
        : 'Write in clear, concise journalistic English.';
    const surfaceInstruction =
        preset === 'photo-card'
            ? `Write a crisp ${maxSentences}-sentence news photo-card deck (under ${maxChars} characters) capturing the core event, reason, and outcome without repeating the headline.`
            : `Summarize the whole news article in ${maxSentences} concise sentences (under ${maxChars} characters) capturing what happened, why, and the key outcome without repeating the headline.`;

    const gen = await enqueueSerialLlmTask(
        () =>
            runLocalGeneration(
                {
                    systemPrompt: `You are a neutral Bangladeshi news editor. ${surfaceInstruction} ${langInstruction} Output ONLY the plain summary text—no labels, no bullets, no markdown.`,
                    prompt: `Headline: ${cleanTitle}\nSource: ${article.source || ''}\n\nArticle:\n${cleanBody.slice(0, 4500)}`,
                    maxTokens: 240,
                    temperature: 0.2,
                    timeoutMs: preset === 'photo-card' ? 22000 : 25000,
                },
                config
            ),
        {
            signal: options.signal,
            priority: options.priority ?? preset === 'photo-card',
        }
    );

    if (gen?.text && !options.signal?.aborted) {
        const cleaned = cleanAiSummaryOutput(gen.text, maxChars);
        const langValid = !isBangla || /[\u0980-\u09FF]/.test(cleaned);
        if (cleaned.length >= 25 && langValid) {
            const result: WholeArticleSummaryResult = {
                summary: cleaned,
                provider: gen.provider,
                isLlm: true,
            };
            void saveAiCacheEntry(cacheKey, 'whole_summary', gen.provider, result).catch(() => {});
            if (preset === 'card' && articleKey !== 'anon') {
                void publishFullArticleSummary(articleKey, cleaned, { contentHash }).catch(() => {});
            }
            return result;
        }
    }

    return {
        summary: offlineSummary,
        provider: 'Offline Semantic QA',
        isLlm: false,
    };
}

// ---------------------------------------------------------------------------
// 6. Smart Photo Card Copy & Highlight Generator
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
    const limits = getPhotoCardSummaryLimits(ratioId);
    const cleanTitle = normalizeBanglaText(title || '').trim();
    let headline = cleanTitle;
    if (headline.length > limits.maxHeadlineChars) {
        const cut = headline.slice(0, limits.maxHeadlineChars);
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
        maxChars: limits.maxChars,
        maxSentences: limits.maxSentences,
    });

    return {
        headline,
        subtitle,
        provider: 'Offline Semantic QA',
    };
}

export async function suggestPhotoCardCopy(
    article: { id?: string; title: string; content?: string; summary?: string | null },
    ratioId: string,
    options: { forceRefresh?: boolean } = {}
): Promise<PhotoCardCopySuggestion> {
    const limits = getPhotoCardSummaryLimits(ratioId);
    // Prefer full scraped article body over truncated RSS summary
    const rawContent = article.content ? stripHtmlTags(article.content).trim() : '';
    const body = rawContent.length >= 80 ? rawContent : article.summary || rawContent;
    const offline = buildOfflinePhotoCardCopy(article.title, body, ratioId);

    const cacheKey = article.id
        ? `photocard_copy::${limits.normalizedRatio}::${article.id}::${shortHash(article.title + body.slice(0, 600))}`
        : null;

    if (cacheKey && !options.forceRefresh) {
        try {
            const cached = await getAiCacheEntry<PhotoCardCopySuggestion>(cacheKey);
            if (cached?.payload?.headline && cached?.payload?.subtitle) {
                return cached.payload;
            }
        } catch {
            // ignore cache error
        }
    }

    const gen = await runLocalGeneration({
        systemPrompt: `You are a Bangladeshi social-media news designer creating copy for a 1080p news Photo Card. Write in punchy, factual Bangla (বাংলা). Return strictly:\nHEADLINE: (1 crisp headline <= ${limits.maxHeadlineChars} chars with the 2 most impactful words wrapped in **double asterisks**)\nSUBTITLE: (1 concise ${limits.maxSentences}-sentence summary under ${limits.maxChars} chars capturing the full news gist without repeating the headline)`,
        prompt: `Aspect Ratio: ${limits.normalizedRatio}\nOriginal Headline: ${article.title}\nFull Article:\n${body.slice(0, 3500)}`,
        maxTokens: 280,
        temperature: 0.3,
        timeoutMs: 25000,
    });

    if (gen?.text && /[\u0980-\u09FF]/.test(gen.text)) {
        const hMatch = gen.text.match(/HEADLINE\s*:\s*(.+)/i);
        const sMatch = gen.text.match(/SUBTITLE\s*:\s*([\s\S]+)/i);
        const headline = hMatch?.[1]?.trim() || offline.headline;
        const rawSubtitle = sMatch?.[1]?.trim() || '';
        const subtitle = rawSubtitle
            ? cleanAiSummaryOutput(rawSubtitle, limits.maxChars)
            : offline.subtitle;
        const result: PhotoCardCopySuggestion = { headline, subtitle, provider: gen.provider };
        if (cacheKey) {
            void saveAiCacheEntry(cacheKey, 'photocard_copy', gen.provider, result).catch(() => {});
        }
        return result;
    }

    return offline;
}
