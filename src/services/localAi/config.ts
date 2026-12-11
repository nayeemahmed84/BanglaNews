import { invoke } from '@tauri-apps/api/core';
import {
    getPreference,
    setPreference,
    PREFERENCE_KEYS,
} from '../database/repositories/preferencesRepository.js';

export type LocalAiServerProvider = 'ollama' | 'openai-compatible' | 'none';
export type EmbeddingBackendPreference = 'auto' | 'local-server' | 'onnx-worker' | 'builtin-semantic';

export interface LocalAiConfig {
    enabled: boolean;
    /** Local loopback server endpoint (Ollama :11434 or LM Studio/llama-server :1234). */
    localEndpoint: string;
    localProvider: LocalAiServerProvider;
    chatModel: string;
    embedModel: string;
    /** Opt-in browser ONNX/WebGPU multilingual neural embedding model (Xenova/multilingual-e5-small). */
    enableOnnxNeuralEmbeddings: boolean;
    embeddingBackend: EmbeddingBackendPreference;
    /** Show subtle clickbait/sensationalism warnings and mood indicators on cards. */
    showFeedIntelligenceBadges: boolean;
    /** Hide distressing/violent/accident news in Calm Mode. */
    calmModeEnabled: boolean;
    /** Automatically detect faces/subjects to frame photos in Photo Card Studio. */
    autoSmartFramePhotoCards: boolean;
    /** Opt-in: automatically upgrade visible Home Page NewsCard summaries using Local LLM (serial queue). */
    autoLocalLlmCardSummaries: boolean;
}

export interface LocalAiProbeResult {
    reachable: boolean;
    provider: LocalAiServerProvider;
    endpoint: string;
    chatModels: string[];
    embedModels: string[];
    recommendedChatModel: string | null;
    recommendedEmbedModel: string | null;
    error: string | null;
}

export interface BrowserAiCapabilities {
    hasSummarizer: boolean;
    hasTranslator: boolean;
    hasLanguageDetector: boolean;
    hasPromptApi: boolean;
    hasFaceDetector: boolean;
    hasWebGpu: boolean;
}

export const DEFAULT_LOCAL_AI_CONFIG: LocalAiConfig = {
    enabled: true,
    localEndpoint: 'http://127.0.0.1:11434',
    localProvider: 'ollama',
    chatModel: '',
    embedModel: '',
    enableOnnxNeuralEmbeddings: false,
    embeddingBackend: 'auto',
    showFeedIntelligenceBadges: true,
    calmModeEnabled: false,
    autoSmartFramePhotoCards: true,
    autoLocalLlmCardSummaries: false,
};

let cachedConfig: LocalAiConfig | null = null;
const configListeners = new Set<(cfg: LocalAiConfig) => void>();

export function isTauriDesktopRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
}

export function normalizeLocalAiConfig(raw: Partial<LocalAiConfig> | null | undefined): LocalAiConfig {
    if (!raw || typeof raw !== 'object') {
        return { ...DEFAULT_LOCAL_AI_CONFIG };
    }
    const endpoint = typeof raw.localEndpoint === 'string' && raw.localEndpoint.trim()
        ? raw.localEndpoint.trim().replace(/\/+$/, '')
        : DEFAULT_LOCAL_AI_CONFIG.localEndpoint;
    const provider: LocalAiServerProvider =
        raw.localProvider === 'ollama' || raw.localProvider === 'openai-compatible' || raw.localProvider === 'none'
            ? raw.localProvider
            : DEFAULT_LOCAL_AI_CONFIG.localProvider;
    const embeddingBackend: EmbeddingBackendPreference =
        raw.embeddingBackend === 'auto' ||
        raw.embeddingBackend === 'local-server' ||
        raw.embeddingBackend === 'onnx-worker' ||
        raw.embeddingBackend === 'builtin-semantic'
            ? raw.embeddingBackend
            : 'auto';

    return {
        enabled: raw.enabled !== false,
        localEndpoint: endpoint,
        localProvider: provider,
        chatModel: typeof raw.chatModel === 'string' ? raw.chatModel.trim() : '',
        embedModel: typeof raw.embedModel === 'string' ? raw.embedModel.trim() : '',
        enableOnnxNeuralEmbeddings: Boolean(raw.enableOnnxNeuralEmbeddings),
        embeddingBackend,
        showFeedIntelligenceBadges: raw.showFeedIntelligenceBadges !== false,
        calmModeEnabled: Boolean(raw.calmModeEnabled),
        autoSmartFramePhotoCards: raw.autoSmartFramePhotoCards !== false,
        autoLocalLlmCardSummaries: Boolean(raw.autoLocalLlmCardSummaries),
    };
}

export function getCachedLocalAiConfig(): LocalAiConfig {
    return cachedConfig ? { ...cachedConfig } : { ...DEFAULT_LOCAL_AI_CONFIG };
}

export async function loadLocalAiConfig(): Promise<LocalAiConfig> {
    try {
        const stored = await getPreference<Partial<LocalAiConfig> | null>(PREFERENCE_KEYS.LOCAL_AI_CONFIG, null);
        cachedConfig = normalizeLocalAiConfig(stored);
    } catch {
        cachedConfig = { ...DEFAULT_LOCAL_AI_CONFIG };
    }
    return { ...cachedConfig };
}

export async function saveLocalAiConfig(partial: Partial<LocalAiConfig>): Promise<LocalAiConfig> {
    const merged = normalizeLocalAiConfig({ ...(cachedConfig ?? DEFAULT_LOCAL_AI_CONFIG), ...partial });
    cachedConfig = merged;
    try {
        await setPreference(PREFERENCE_KEYS.LOCAL_AI_CONFIG, merged);
    } catch (err) {
        console.warn('[LocalAI] Failed to persist config:', err);
    }
    for (const listener of configListeners) {
        try {
            listener({ ...merged });
        } catch {
            // ignore listener error
        }
    }
    return { ...merged };
}

export function subscribeLocalAiConfig(listener: (cfg: LocalAiConfig) => void): () => void {
    configListeners.add(listener);
    return () => {
        configListeners.delete(listener);
    };
}

export function isLoopbackUrl(url: string): boolean {
    try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    } catch {
        return false;
    }
}

/**
 * Returns true if a local generative LLM backend (Ollama / OpenAI-compatible loopback server
 * with a configured chat model, or Browser Built-in Prompt API) is configured and enabled.
 */
export function hasConfiguredLocalLlm(config: LocalAiConfig = getCachedLocalAiConfig()): boolean {
    if (!config.enabled) return false;
    if (
        config.localProvider !== 'none' &&
        Boolean(config.chatModel?.trim()) &&
        isLoopbackUrl(config.localEndpoint)
    ) {
        return true;
    }
    return detectBrowserAiCapabilities().hasPromptApi;
}

export function detectBrowserAiCapabilities(): BrowserAiCapabilities {
    if (typeof window === 'undefined') {
        return {
            hasSummarizer: false,
            hasTranslator: false,
            hasLanguageDetector: false,
            hasPromptApi: false,
            hasFaceDetector: false,
            hasWebGpu: false,
        };
    }
    const w = window as unknown as Record<string, unknown>;
    const ai = (w.ai && typeof w.ai === 'object' ? (w.ai as Record<string, unknown>) : null);
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : null;

    return {
        hasSummarizer: Boolean(w.Summarizer || ai?.summarizer),
        hasTranslator: Boolean(w.Translator || ai?.translator),
        hasLanguageDetector: Boolean(w.LanguageDetector || ai?.languageDetector),
        hasPromptApi: Boolean(w.LanguageModel || ai?.languageModel),
        hasFaceDetector: typeof w.FaceDetector === 'function',
        hasWebGpu: Boolean(nav?.gpu),
    };
}

/**
 * Probes local loopback AI servers (Ollama :11434, LM Studio :1234, llama-server :8080).
 * Uses native Tauri Rust HTTP bridge on desktop (no CORS issues) and loopback fetch on web.
 */
export async function probeLocalAiServer(endpoint?: string): Promise<LocalAiProbeResult> {
    const cleanEndpoint = endpoint?.trim().replace(/\/+$/, '');
    if (cleanEndpoint && !isLoopbackUrl(cleanEndpoint)) {
        return {
            reachable: false,
            provider: 'none',
            endpoint: cleanEndpoint,
            chatModels: [],
            embedModels: [],
            recommendedChatModel: null,
            recommendedEmbedModel: null,
            error: 'শুধুমাত্র লোকালহোস্ট (127.0.0.1 / localhost) সার্ভার অনুমোদিত।',
        };
    }

    if (isTauriDesktopRuntime()) {
        try {
            return await invoke<LocalAiProbeResult>('local_ai_probe', {
                endpoint: cleanEndpoint || null,
            });
        } catch (err) {
            return {
                reachable: false,
                provider: 'none',
                endpoint: cleanEndpoint || DEFAULT_LOCAL_AI_CONFIG.localEndpoint,
                chatModels: [],
                embedModels: [],
                recommendedChatModel: null,
                recommendedEmbedModel: null,
                error: String(err),
            };
        }
    }

    // Web browser fallback: probe loopback endpoints directly
    const candidates = cleanEndpoint
        ? [cleanEndpoint]
        : ['http://127.0.0.1:11434', 'http://127.0.0.1:1234'];

    for (const ep of candidates) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2000);
            const res = await fetch(`${ep}/api/tags`, { signal: controller.signal });
            clearTimeout(timer);
            if (res.ok) {
                const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
                const names = (data.models || [])
                    .map((m) => m.name || m.model || '')
                    .filter(Boolean);
                const embedModels = names.filter((n) => /embed|bge-|e5-|minilm/i.test(n));
                const chatModels = names.filter((n) => !embedModels.includes(n));
                const pickChat = (list: string[]) =>
                    list.find((m) => /gemma[34]|qwen[23]/i.test(m)) ?? list[0] ?? null;
                const pickEmbed = (list: string[]) =>
                    list.find((m) => /bge-m3|multilingual-e5|embeddinggemma/i.test(m)) ?? list[0] ?? null;
                return {
                    reachable: true,
                    provider: 'ollama',
                    endpoint: ep,
                    chatModels,
                    embedModels,
                    recommendedChatModel: pickChat(chatModels),
                    recommendedEmbedModel: pickEmbed(embedModels),
                    error: null,
                };
            }
        } catch {
            // Try OpenAI-compatible
        }

        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2000);
            const res = await fetch(`${ep}/v1/models`, { signal: controller.signal });
            clearTimeout(timer);
            if (res.ok) {
                const data = (await res.json()) as { data?: Array<{ id?: string }> };
                const names = (data.data || []).map((m) => m.id || '').filter(Boolean);
                const embedModels = names.filter((n) => /embed|bge-|e5-|minilm/i.test(n));
                const chatModels = names.filter((n) => !embedModels.includes(n));
                return {
                    reachable: true,
                    provider: 'openai-compatible',
                    endpoint: ep,
                    chatModels,
                    embedModels,
                    recommendedChatModel: chatModels[0] ?? null,
                    recommendedEmbedModel: embedModels[0] ?? null,
                    error: null,
                };
            }
        } catch {
            // continue
        }
    }

    return {
        reachable: false,
        provider: 'none',
        endpoint: candidates[0],
        chatModels: [],
        embedModels: [],
        recommendedChatModel: null,
        recommendedEmbedModel: null,
        error: 'লোকাল Ollama বা LM Studio সার্ভার চালু পাওয়া যায়নি।',
    };
}
