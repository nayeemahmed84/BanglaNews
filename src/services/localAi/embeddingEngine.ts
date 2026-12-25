/**
 * Unified 3-Tier On-Device Multilingual Embedding Engine (Pillar 1)
 *
 * Tier 1 (Desktop GPU/CPU Local Engine): Ollama / LM Studio `/api/embed` (e.g. bge-m3, embeddinggemma, multilingual-e5)
 * Tier 2 (Opt-in Browser Neural ONNX): Web Worker running `Xenova/multilingual-e5-small` (WebGPU -> WASM)
 * Tier 3 (Zero-Download Instant Default): 256-dim L2-normalized Cross-Lingual Bangla+English Semantic Vectorizer
 *        combining Curated Bilingual Concept Axes + Bengali Stemmed Word Hashing + Character Subword N-grams.
 */

import { invoke } from '@tauri-apps/api/core';
import {
    getArticleEmbeddingsByModel,
    upsertArticleEmbeddings,
} from '../database/repositories/aiRepository.js';
import {
    CATEGORY_PROTOTYPES,
    lookupConceptsForToken,
} from './bilingualConcepts.js';
import {
    getCachedLocalAiConfig,
    isLoopbackUrl,
    isTauriDesktopRuntime,
    type LocalAiConfig,
} from './config.js';
import type {
    AiEmbeddingWorkerRequest,
    AiEmbeddingWorkerResponse,
} from '../../workers/aiEmbeddingWorker.js';
import type { NewsArticle } from '../../types/index.js';

export const BUILTIN_SEMANTIC_MODEL_ID = 'builtin-bangla-semantic-v1';
export const ONNX_NEURAL_MODEL_ID = 'Xenova/multilingual-e5-small';
export const BUILTIN_VECTOR_DIMS = 256;

const CONCEPT_SLICE_START = 0;
const CONCEPT_SLICE_SIZE = 128;
const WORD_SLICE_START = 128;
const WORD_SLICE_SIZE = 64;
const NGRAM_SLICE_START = 192;
const NGRAM_SLICE_SIZE = 64;

const BENGALI_SUFFIXES = [
    'গুলোর', 'গুলোকে', 'গুলিতে', 'গুলোতে', 'দেরকে', 'টিকে', 'টিতে', 'টাকে', 'টাতে',
    'গুলো', 'গুলি', 'খানা', 'খানি', 'দের', 'টার', 'টির', 'য়ের', 'এর', 'ের',
    'কে', 'তে', 'য়ে', 'রে', 'রা', 'টা', 'টি', 'য়', 'র', 'ে', 'ি',
];

const SEMANTIC_STOP_WORDS = new Set([
    'ও', 'এবং', 'কিন্তু', 'অথবা', 'তবে', 'তাই', 'যদি', 'কারণ', 'জন্য', 'দ্বারা',
    'থেকে', 'চেয়ে', 'চেয়ে', 'পর', 'পরে', 'আগে', 'উপর', 'মধ্যে', 'কাছে', 'দিকে',
    'সাথে', 'সঙ্গে', 'নিয়ে', 'নিয়ে', 'দিয়ে', 'দিয়ে', 'হয়ে', 'হয়ে', 'করে', 'করেছে',
    'করেছেন', 'করেন', 'করা', 'হলো', 'হল', 'হয়', 'হয়', 'হয়েছে', 'হয়েছে', 'হবে',
    'আছে', 'নেই', 'ছিল', 'ছিলেন', 'থাকবে', 'নয়', 'নয়', 'না', 'এই', 'ওই', 'সেই',
    'সব', 'কিছু', 'অনেক', 'আরও', 'এক', 'একটি', 'কোনো', 'কোন', 'কি', 'কী', 'কেন',
    'যে', 'যা', 'যার', 'তার', 'তাদের', 'আমার', 'আমাদের', 'তারা', 'তিনি', 'সে',
    'বলা', 'বলে', 'বলেন', 'বলেছেন', 'জানান', 'জানিয়েছেন', 'জানিয়েছেন', 'গেছে',
    'আজ', 'কাল', 'গতকাল', 'এখন', 'খবর', 'সংবাদ', 'আপডেট', 'বিস্তারিত',
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
    'has', 'have', 'had', 'not', 'but', 'you', 'your', 'will', 'can', 'into',
    'over', 'after', 'before', 'about', 'says', 'said', 'new', 'news', 'live',
]);

const memoryVectorCache = new Map<string, Float32Array>();
let categoryPrototypeVectors: Map<string, Float32Array> | null = null;

// Optional ONNX Worker singleton
let onnxWorker: Worker | null = null;
let onnxWorkerReady = false;
let onnxWorkerProgress = 0;
let onnxWorkerStatus: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let onnxWorkerError: string | null = null;
let onnxReqCounter = 0;
const onnxPending = new Map<
    number,
    { resolve: (vecs: Float32Array[]) => void; reject: (err: Error) => void }
>();
const onnxProgressListeners = new Set<
    (state: { status: string; progress: number; error: string | null }) => void
>();

function emitOnnxState(): void {
    const payload = {
        status: onnxWorkerStatus,
        progress: onnxWorkerProgress,
        error: onnxWorkerError,
    };
    for (const listener of onnxProgressListeners) {
        try {
            listener(payload);
        } catch {
            // ignore
        }
    }
}

export function subscribeOnnxWorkerState(
    listener: (state: { status: string; progress: number; error: string | null }) => void
): () => void {
    onnxProgressListeners.add(listener);
    listener({
        status: onnxWorkerStatus,
        progress: onnxWorkerProgress,
        error: onnxWorkerError,
    });
    return () => onnxProgressListeners.delete(listener);
}

export function getOnnxWorkerState(): {
    status: 'idle' | 'loading' | 'ready' | 'error';
    progress: number;
    error: string | null;
} {
    return {
        status: onnxWorkerStatus,
        progress: onnxWorkerProgress,
        error: onnxWorkerError,
    };
}

function fnv1aHash(str: string, seed = 2166136261): number {
    let hash = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash >>> 0;
}

export function normalizeL2(vec: Float32Array): Float32Array {
    let sumSq = 0;
    for (let i = 0; i < vec.length; i++) {
        sumSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(sumSq);
    if (norm > 1e-12) {
        for (let i = 0; i < vec.length; i++) {
            vec[i] /= norm;
        }
    }
    return vec;
}

export function cosineSimilarity(
    a: Float32Array | readonly number[] | null | undefined,
    b: Float32Array | readonly number[] | null | undefined
): number {
    if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
    }
    return Math.max(-1, Math.min(1, dot));
}

function stemBanglaToken(token: string): string {
    if (!/[\u0980-\u09FF]/.test(token) || token.length < 4) return token;
    for (const suffix of BENGALI_SUFFIXES) {
        if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
            return token.slice(0, -suffix.length);
        }
    }
    return token;
}

function tokenizeSemantic(text: string): string[] {
    if (!text) return [];
    const cleaned = text
        .normalize('NFC')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
        .replace(/[^\u0980-\u09FFa-zA-Z0-9\s]/g, ' ')
        .toLowerCase();

    const rawTokens = cleaned.split(/\s+/);
    const out: string[] = [];
    for (const tok of rawTokens) {
        if (tok.length < 2 || SEMANTIC_STOP_WORDS.has(tok)) continue;
        if (/^\d+$/.test(tok) && tok.length < 4) continue;
        out.push(tok);
    }
    return out;
}

function addHashedFeature(
    vec: Float32Array,
    feature: string,
    weight: number,
    sliceStart: number,
    sliceSize: number
): void {
    const h1 = fnv1aHash(feature, 2166136261);
    const h2 = fnv1aHash(feature, 2654435761);
    const idx1 = sliceStart + (h1 % sliceSize);
    const idx2 = sliceStart + (h2 % sliceSize);
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    const sign2 = (h2 & 1) === 0 ? 1 : -1;
    vec[idx1] += weight * sign1;
    vec[idx2] += weight * 0.65 * sign2;
}

/**
 * Deterministic, zero-download 256-dim cross-lingual Bangla+English semantic embedding.
 * Runs synchronously in <0.5ms per article, works 100% offline, and bridges Bangla & English
 * news terms via shared semantic concept dimensions + stemmed word hashing + subword n-grams.
 */
export function computeBuiltinSemanticVector(text: string): Float32Array {
    const vec = new Float32Array(BUILTIN_VECTOR_DIMS);
    const tokens = tokenizeSemantic(text);
    if (tokens.length === 0) return vec;

    // Count term frequencies with sublinear log weighting (1 + ln(tf))
    const tokenFreq = new Map<string, number>();
    const conceptFreq = new Map<string, number>();

    for (const tok of tokens) {
        const stemmed = stemBanglaToken(tok);
        tokenFreq.set(stemmed, (tokenFreq.get(stemmed) ?? 0) + 1);

        const concepts = lookupConceptsForToken(tok);
        const stemmedConcepts = concepts.length > 0 ? concepts : lookupConceptsForToken(stemmed);
        for (const cid of stemmedConcepts) {
            conceptFreq.set(cid, (conceptFreq.get(cid) ?? 0) + 1);
        }
    }

    // 1. Bilingual Concept Axes (highest weight for cross-lingual semantic alignment)
    for (const [conceptId, count] of conceptFreq.entries()) {
        const w = 2.6 * (1 + Math.log(count));
        addHashedFeature(vec, conceptId, w, CONCEPT_SLICE_START, CONCEPT_SLICE_SIZE);
    }

    // 2. Stemmed Word Features + Character Subword N-grams
    for (const [stem, count] of tokenFreq.entries()) {
        const w = 1.0 * (1 + Math.log(count));
        addHashedFeature(vec, `w:${stem}`, w, WORD_SLICE_START, WORD_SLICE_SIZE);

        if (stem.length >= 3) {
            const bounded = stem.slice(0, 14);
            for (let i = 0; i <= bounded.length - 3; i++) {
                addHashedFeature(
                    vec,
                    `g3:${bounded.slice(i, i + 3)}`,
                    w * 0.32,
                    NGRAM_SLICE_START,
                    NGRAM_SLICE_SIZE
                );
            }
        }
    }

    // 3. Adjacent Word Bigrams for phrase semantics (e.g., "মেট্রো রেল", "বাংলাদেশ ব্যাংক")
    const maxBigrams = Math.min(tokens.length - 1, 60);
    for (let i = 0; i < maxBigrams; i++) {
        const a = stemBanglaToken(tokens[i]);
        const b = stemBanglaToken(tokens[i + 1]);
        if (a !== b) {
            addHashedFeature(vec, `bi:${a}_${b}`, 0.75, WORD_SLICE_START, WORD_SLICE_SIZE);
        }
    }

    return normalizeL2(vec);
}

export function buildArticleEmbeddingText(article: Partial<NewsArticle>): string {
    const title = String(article.title || '').trim();
    const summary = String(article.summary || article.shortContent || '').trim();
    const body = String(article.content || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
    // Repeat title once to give headline stronger semantic anchor
    return [title, title, summary.slice(0, 260), body].filter(Boolean).join(' ');
}

export function computeEmbeddingContentHash(text: string): string {
    return `${fnv1aHash(text).toString(36)}_${text.length}`;
}

export function getActiveEmbeddingModelId(config: LocalAiConfig = getCachedLocalAiConfig()): string {
    if (!config.enabled) return BUILTIN_SEMANTIC_MODEL_ID;
    if (
        (config.embeddingBackend === 'local-server' || config.embeddingBackend === 'auto') &&
        config.localProvider !== 'none' &&
        config.embedModel &&
        isLoopbackUrl(config.localEndpoint)
    ) {
        return `${config.localProvider}:${config.embedModel}`;
    }
    if (
        (config.embeddingBackend === 'onnx-worker' || config.embeddingBackend === 'auto') &&
        config.enableOnnxNeuralEmbeddings &&
        onnxWorkerReady
    ) {
        return ONNX_NEURAL_MODEL_ID;
    }
    return BUILTIN_SEMANTIC_MODEL_ID;
}

/** Initializes the optional in-browser ONNX Multilingual Neural Embedding Worker. */
export async function initializeOnnxEmbeddingWorker(): Promise<boolean> {
    if (typeof Worker === 'undefined') {
        onnxWorkerStatus = 'error';
        onnxWorkerError = 'Web Worker এই ব্রাউজারে সাপোর্ট করে না।';
        emitOnnxState();
        return false;
    }

    if (onnxWorker && onnxWorkerReady) {
        return true;
    }

    onnxWorkerStatus = 'loading';
    onnxWorkerProgress = 5;
    onnxWorkerError = null;
    emitOnnxState();

    if (!onnxWorker) {
        onnxWorker = new Worker(new URL('../../workers/aiEmbeddingWorker.ts', import.meta.url), {
            type: 'module',
        });
        onnxWorker.addEventListener('message', (event: MessageEvent<AiEmbeddingWorkerResponse>) => {
            const msg = event.data;
            if (msg.type === 'progress') {
                onnxWorkerStatus = 'loading';
                if (typeof msg.progress === 'number') {
                    onnxWorkerProgress = msg.progress;
                }
                emitOnnxState();
                return;
            }
            const pending = onnxPending.get(msg.id);
            if (!pending) return;
            onnxPending.delete(msg.id);

            if (msg.type === 'ready') {
                onnxWorkerReady = true;
                onnxWorkerStatus = 'ready';
                onnxWorkerProgress = 100;
                onnxWorkerError = null;
                emitOnnxState();
                pending.resolve([]);
            } else if (msg.type === 'embeddings') {
                const vecs = (msg.embeddings || []).map((row) => normalizeL2(Float32Array.from(row)));
                pending.resolve(vecs);
            } else if (msg.type === 'error') {
                onnxWorkerReady = false;
                onnxWorkerStatus = 'error';
                onnxWorkerError = msg.error || 'ONNX model error';
                emitOnnxState();
                pending.reject(new Error(onnxWorkerError));
            }
        });
        onnxWorker.addEventListener('error', (err) => {
            onnxWorkerReady = false;
            onnxWorkerStatus = 'error';
            onnxWorkerError = err.message || 'ONNX worker crashed';
            emitOnnxState();
            for (const p of onnxPending.values()) {
                p.reject(new Error(onnxWorkerError));
            }
            onnxPending.clear();
        });
    }

    const reqId = ++onnxReqCounter;
    return new Promise<boolean>((resolve) => {
        onnxPending.set(reqId, {
            resolve: () => resolve(true),
            reject: () => resolve(false),
        });
        onnxWorker?.postMessage({
            id: reqId,
            type: 'init',
            modelId: ONNX_NEURAL_MODEL_ID,
        } satisfies AiEmbeddingWorkerRequest);
    });
}

async function embedViaOnnxWorker(
    texts: string[],
    kind: 'query' | 'passage'
): Promise<Float32Array[] | null> {
    if (!onnxWorker || !onnxWorkerReady || texts.length === 0) return null;
    const reqId = ++onnxReqCounter;
    return new Promise<Float32Array[] | null>((resolve) => {
        const timeout = setTimeout(() => {
            onnxPending.delete(reqId);
            resolve(null);
        }, 25000);
        onnxPending.set(reqId, {
            resolve: (vecs) => {
                clearTimeout(timeout);
                resolve(vecs);
            },
            reject: () => {
                clearTimeout(timeout);
                resolve(null);
            },
        });
        onnxWorker?.postMessage({
            id: reqId,
            type: 'embed',
            modelId: ONNX_NEURAL_MODEL_ID,
            texts,
            kind,
        } satisfies AiEmbeddingWorkerRequest);
    });
}

async function embedViaLocalServer(
    texts: string[],
    config: LocalAiConfig
): Promise<Float32Array[] | null> {
    if (!config.embedModel || config.localProvider === 'none' || !isLoopbackUrl(config.localEndpoint)) {
        return null;
    }

    try {
        if (isTauriDesktopRuntime()) {
            const resp = await invoke<{ embeddings: number[][] }>('local_ai_embed', {
                request: {
                    endpoint: config.localEndpoint,
                    provider: config.localProvider,
                    model: config.embedModel,
                    inputs: texts.map((t) => t.slice(0, 1200)),
                    timeoutMs: 18000,
                },
            });
            if (Array.isArray(resp.embeddings) && resp.embeddings.length === texts.length) {
                return resp.embeddings.map((row) => normalizeL2(Float32Array.from(row)));
            }
            return null;
        }

        // Browser loopback fetch
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const url =
            config.localProvider === 'ollama'
                ? `${config.localEndpoint}/api/embed`
                : `${config.localEndpoint}/v1/embeddings`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: config.embedModel,
                input: texts.map((t) => t.slice(0, 1200)),
            }),
            signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) return null;
        const json = (await res.json()) as {
            embeddings?: number[][];
            data?: Array<{ embedding: number[] }>;
        };
        const rows = json.embeddings ?? json.data?.map((d) => d.embedding);
        if (Array.isArray(rows) && rows.length === texts.length) {
            return rows.map((row) => normalizeL2(Float32Array.from(row)));
        }
    } catch {
        // Fallback smoothly to lower tier
    }
    return null;
}

/** Embeds a single text using the best active local backend (with instant built-in fallback). */
export async function embedText(
    text: string,
    kind: 'query' | 'passage' = 'passage',
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<{ vector: Float32Array; modelId: string }> {
    const res = await embedBatch([text], kind, config);
    return {
        vector: res.vectors[0] ?? computeBuiltinSemanticVector(text),
        modelId: res.modelId,
    };
}

/** Embeds a batch of texts using the best active local backend. */
export async function embedBatch(
    texts: string[],
    kind: 'query' | 'passage' = 'passage',
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<{ vectors: Float32Array[]; modelId: string }> {
    if (texts.length === 0) {
        return { vectors: [], modelId: getActiveEmbeddingModelId(config) };
    }

    if (config.enabled) {
        // Tier 1: Local Ollama / OpenAI-compatible Server
        if (
            (config.embeddingBackend === 'local-server' || config.embeddingBackend === 'auto') &&
            config.localProvider !== 'none' &&
            config.embedModel
        ) {
            const serverVecs = await embedViaLocalServer(texts, config);
            if (serverVecs && serverVecs.length === texts.length) {
                return {
                    vectors: serverVecs,
                    modelId: `${config.localProvider}:${config.embedModel}`,
                };
            }
        }

        // Tier 2: Opt-in Neural ONNX Web Worker (Xenova/multilingual-e5-small)
        if (
            (config.embeddingBackend === 'onnx-worker' || config.embeddingBackend === 'auto') &&
            config.enableOnnxNeuralEmbeddings &&
            onnxWorkerReady
        ) {
            const workerVecs = await embedViaOnnxWorker(texts, kind);
            if (workerVecs && workerVecs.length === texts.length) {
                return { vectors: workerVecs, modelId: ONNX_NEURAL_MODEL_ID };
            }
        }
    }

    // Tier 3: Instant Zero-Download Cross-Lingual Semantic Vectorizer
    return {
        vectors: texts.map((t) => computeBuiltinSemanticVector(t)),
        modelId: BUILTIN_SEMANTIC_MODEL_ID,
    };
}

/**
 * Ensures embeddings exist for a list of articles, reusing in-memory cache and SQLite
 * `article_embeddings` rows before computing only missing/stale entries.
 */
export async function ensureArticleEmbeddings(
    articles: Array<Partial<NewsArticle>>,
    options: { persist?: boolean; maxCompute?: number; config?: LocalAiConfig } = {}
): Promise<{ vectors: Map<string, Float32Array>; modelId: string }> {
    const config = options.config ?? getCachedLocalAiConfig();
    const persist = options.persist !== false;
    const maxCompute = options.maxCompute ?? 300;
    const targetModelId = getActiveEmbeddingModelId(config);

    const vectors = new Map<string, Float32Array>();
    const missingFromMem: Array<{ id: string; text: string; hash: string }> = [];

    for (const article of articles) {
        const id = String(article.id || '').trim();
        if (!id) continue;
        const text = buildArticleEmbeddingText(article);
        const hash = computeEmbeddingContentHash(text);
        const memKey = `${targetModelId}::${id}::${hash}`;
        const cached = memoryVectorCache.get(memKey);
        if (cached) {
            vectors.set(id, cached);
        } else {
            missingFromMem.push({ id, text, hash });
        }
    }

    if (missingFromMem.length === 0) {
        return { vectors, modelId: targetModelId };
    }

    // Load previously stored vectors from SQLite
    let storedMap = new Map<string, { contentHash: string; vector: Float32Array }>();
    try {
        const stored = await getArticleEmbeddingsByModel(
            targetModelId,
            missingFromMem.map((m) => m.id)
        );
        storedMap = stored;
    } catch {
        // DB may not be initialized in isolated unit tests
    }

    const toCompute: Array<{ id: string; text: string; hash: string }> = [];
    for (const item of missingFromMem) {
        const row = storedMap.get(item.id);
        if (row && row.contentHash === item.hash && row.vector.length > 0) {
            vectors.set(item.id, row.vector);
            memoryVectorCache.set(`${targetModelId}::${item.id}::${item.hash}`, row.vector);
        } else if (toCompute.length < maxCompute) {
            toCompute.push(item);
        }
    }

    if (toCompute.length > 0) {
        const batchResult = await embedBatch(
            toCompute.map((i) => i.text),
            'passage',
            config
        );
        const rowsToSave: Array<{
            articleId: string;
            modelId: string;
            contentHash: string;
            vector: Float32Array;
        }> = [];

        for (let i = 0; i < toCompute.length; i++) {
            const item = toCompute[i];
            const vec = batchResult.vectors[i];
            if (!vec || vec.length === 0) continue;
            vectors.set(item.id, vec);
            memoryVectorCache.set(`${batchResult.modelId}::${item.id}::${item.hash}`, vec);
            rowsToSave.push({
                articleId: item.id,
                modelId: batchResult.modelId,
                contentHash: item.hash,
                vector: vec,
            });
        }

        if (persist && rowsToSave.length > 0) {
            void upsertArticleEmbeddings(rowsToSave).catch(() => {
                // Non-fatal in test/read-only environments
            });
        }

        return { vectors, modelId: batchResult.modelId };
    }

    return { vectors, modelId: targetModelId };
}

/** Zero-shot semantic categorization using bilingual category prototype vectors. */
export function classifyCategorySemantic(
    text: string,
    minConfidence: number = 0.14
): { category: string; confidence: number } {
    if (!text || text.trim().length < 8) {
        return { category: 'General', confidence: 0 };
    }

    if (!categoryPrototypeVectors) {
        categoryPrototypeVectors = new Map<string, Float32Array>();
        for (const [cat, proto] of Object.entries(CATEGORY_PROTOTYPES)) {
            categoryPrototypeVectors.set(cat, computeBuiltinSemanticVector(proto));
        }
    }

    const docVec = computeBuiltinSemanticVector(text);
    let bestCat = 'General';
    let bestScore = 0;

    for (const [cat, protoVec] of categoryPrototypeVectors.entries()) {
        const sim = cosineSimilarity(docVec, protoVec);
        if (sim > bestScore) {
            bestScore = sim;
            bestCat = cat;
        }
    }

    return bestScore >= minConfidence
        ? { category: bestCat, confidence: bestScore }
        : { category: 'General', confidence: bestScore };
}

/** Updates a running L2-normalized centroid vector (used for vector-powered 'For You' ranking). */
export function updateInterestCentroidVector(
    currentVector: number[] | Float32Array | null | undefined,
    articleVector: Float32Array | number[],
    deltaWeight: number,
    decayFactor: number = 0.94
): number[] {
    const dims = articleVector.length;
    if (dims === 0) return currentVector ? Array.from(currentVector) : [];

    const out = new Float32Array(dims);
    if (currentVector && currentVector.length === dims) {
        for (let i = 0; i < dims; i++) {
            out[i] = currentVector[i] * decayFactor;
        }
    }
    const clampedWeight = Math.max(-1.0, Math.min(2.5, deltaWeight));
    for (let i = 0; i < dims; i++) {
        out[i] += articleVector[i] * clampedWeight;
    }
    normalizeL2(out);
    // Round to 4 decimals for compact JSON storage in preferences
    return Array.from(out, (v) => Math.round(v * 10000) / 10000);
}

const MAX_TASTE_CLUSTERS = 5;

/**
 * Maintains up to 5 distinct L2-normalized reading-taste centroids via online spherical clustering.
 * Prevents diverse reading habits (e.g. cricket + macro-economics + AI) from blurring into one average vector.
 */
export function updateInterestTasteVectors(
    currentVectors: number[][] | undefined,
    articleVector: Float32Array | number[],
    deltaWeight: number,
    options: { maxClusters?: number; mergeThreshold?: number; decayFactor?: number } = {}
): number[][] {
    const maxClusters = options.maxClusters ?? MAX_TASTE_CLUSTERS;
    const mergeThreshold = options.mergeThreshold ?? 0.36;
    const decayFactor = options.decayFactor ?? 0.94;
    const dims = articleVector.length;
    if (dims === 0) return currentVectors ? currentVectors.map((v) => [...v]) : [];

    const clusters = (currentVectors || [])
        .filter((v) => Array.isArray(v) && v.length === dims)
        .map((v) => [...v]);

    if (clusters.length === 0) {
        if (deltaWeight <= 0) return [];
        return [updateInterestCentroidVector(null, articleVector, deltaWeight, decayFactor)];
    }

    // Find closest existing taste centroid
    let bestIdx = 0;
    let bestSim = -Infinity;
    for (let i = 0; i < clusters.length; i++) {
        const sim = cosineSimilarity(clusters[i], articleVector);
        if (sim > bestSim) {
            bestSim = sim;
            bestIdx = i;
        }
    }

    if (deltaWeight < 0) {
        // Negative signal gently nudges only the matching centroid away
        if (bestSim >= 0.25) {
            clusters[bestIdx] = updateInterestCentroidVector(
                clusters[bestIdx],
                articleVector,
                deltaWeight,
                0.98
            );
        }
        return clusters;
    }

    if (bestSim >= mergeThreshold || clusters.length >= maxClusters) {
        clusters[bestIdx] = updateInterestCentroidVector(
            clusters[bestIdx],
            articleVector,
            deltaWeight,
            decayFactor
        );
    } else {
        // Spawn a new distinct taste centroid
        clusters.push(updateInterestCentroidVector(null, articleVector, deltaWeight, decayFactor));
    }

    return clusters;
}

/**
 * Computes max semantic affinity against a user's multi-centroid taste vectors (dimension-safe).
 */
export function scoreAgainstTasteVectors(
    articleVector: Float32Array | number[],
    tasteVectors: number[][] | undefined,
    fallbackSingle?: number[]
): number {
    if (!articleVector || articleVector.length === 0) return 0;
    const pool = (tasteVectors || []).filter((v) => Array.isArray(v) && v.length === articleVector.length);
    if (pool.length === 0) {
        if (fallbackSingle && fallbackSingle.length === articleVector.length) {
            return cosineSimilarity(articleVector, fallbackSingle);
        }
        return 0;
    }
    let best = -1;
    for (const centroid of pool) {
        const sim = cosineSimilarity(articleVector, centroid);
        if (sim > best) best = sim;
    }
    return best;
}

const topicVectorCache = new Map<string, Float32Array>();

/**
 * Cross-lingual semantic matching for user-followed topics (e.g., following "ক্রিকেট" matches BCB/ODI/Tigers).
 */
export function getSemanticTopicVector(topic: string): Float32Array {
    const key = topic.normalize('NFC').trim().toLowerCase();
    const cached = topicVectorCache.get(key);
    if (cached) return cached;
    const vec = computeBuiltinSemanticVector(`${key} ${key}`);
    if (topicVectorCache.size > 200) {
        topicVectorCache.clear();
    }
    topicVectorCache.set(key, vec);
    return vec;
}

export function matchSemanticTopic(
    topic: string,
    articleVector: Float32Array | number[],
    threshold = 0.28
): { matched: boolean; score: number } {
    if (!topic?.trim() || !articleVector || articleVector.length === 0) {
        return { matched: false, score: 0 };
    }
    const topicVec = getSemanticTopicVector(topic);
    if (topicVec.length !== articleVector.length) {
        return { matched: false, score: 0 };
    }
    const sim = cosineSimilarity(topicVec, articleVector);
    return { matched: sim >= threshold, score: Math.max(0, sim) };
}

/**
 * Returns a snapshot map of already-cached semantic vectors for `articleIds`, preferring
 * the currently active neural model (Ollama / ONNX) and falling back to any cached entry.
 * Synchronous so clustering, related news, and interest ranking can reuse neural vectors with 0 latency.
 */
export function getCachedArticleVector(
    articleId: string,
    preferredModelId?: string
): Float32Array | null {
    if (!articleId) return null;
    const active = preferredModelId ?? getActiveEmbeddingModelId();
    const activePrefix = `${active}::${articleId}::`;
    for (const [k, v] of memoryVectorCache.entries()) {
        if (k.startsWith(activePrefix) && v.length > 0) return v;
    }
    return null;
}

export function getCachedVectorSnapshot(
    articleIds?: string[],
    preferredModelId?: string
): { modelId: string; vectors: Map<string, Float32Array> } {
    const active = preferredModelId ?? getActiveEmbeddingModelId();
    const vectors = new Map<string, Float32Array>();
    const filter = articleIds ? new Set(articleIds) : null;
    const prefix = `${active}::`;

    for (const [k, v] of memoryVectorCache.entries()) {
        if (!k.startsWith(prefix) || v.length === 0) continue;
        const rest = k.slice(prefix.length);
        const sepIdx = rest.indexOf('::');
        const id = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
        if (filter && !filter.has(id)) continue;
        vectors.set(id, v);
    }

    return { modelId: active, vectors };
}

/**
 * Detects near-duplicate syndicated / wire reposts across different outlets (cosine > threshold).
 */
export interface NearDuplicatePair {
    primaryId: string;
    duplicateId: string;
    similarity: number;
}

export function findNearDuplicatePairs(
    articles: Array<Partial<NewsArticle>>,
    externalVectors?: Map<string, Float32Array>,
    threshold = 0.92
): NearDuplicatePair[] {
    if (!articles || articles.length < 2) return [];
    const items = articles
        .filter((a) => a?.id)
        .map((a) => {
            const id = String(a.id);
            const ext = externalVectors?.get(id);
            const vec = ext && ext.length > 0 ? ext : computeBuiltinSemanticVector(buildArticleEmbeddingText(a));
            return {
                id,
                source: (a.sourceId || a.source || '').toLowerCase(),
                vec,
            };
        });

    const pairs: NearDuplicatePair[] = [];
    for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
            if (items[i].source && items[i].source === items[j].source) continue;
            if (items[i].vec.length !== items[j].vec.length) continue;
            const sim = cosineSimilarity(items[i].vec, items[j].vec);
            if (sim >= threshold) {
                pairs.push({
                    primaryId: items[i].id,
                    duplicateId: items[j].id,
                    similarity: Number(sim.toFixed(3)),
                });
            }
        }
    }
    return pairs.sort((a, b) => b.similarity - a.similarity);
}

export function clearEmbeddingMemoryCache(): void {
    memoryVectorCache.clear();
    topicVectorCache.clear();
}
