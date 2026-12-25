/**
 * Unified Local Generative AI Engine (Pillar 2)
 *
 * Tier 1: Local Loopback LLM Server (Ollama / LM Studio / llama-server via Rust Tauri IPC or localhost)
 * Tier 2: Browser Built-in AI APIs (`window.LanguageModel`, `window.Translator`, `window.LanguageDetector`)
 * Tier 3: Returns null cleanly so feature services fall back to grounded Offline Bangla NLP.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
    getCachedLocalAiConfig,
    isLoopbackUrl,
    isTauriDesktopRuntime,
    type LocalAiConfig,
} from './config.js';

export interface LocalGenerationRequest {
    systemPrompt?: string;
    prompt: string;
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    /** Requests structured JSON output from Ollama (`format: "json"`) or OpenAI-compatible servers. */
    jsonMode?: boolean;
    /** Optional JSON schema object for schema-constrained generation. */
    jsonSchema?: Record<string, unknown>;
    /** Optional base64 image payloads or data URIs for multimodal models (gemma3/gemma4/llava). */
    images?: string[];
    /** Optional token callback enabling real-time streaming UI updates. */
    onToken?: (delta: string, fullText: string) => void;
    /** Optional abort signal to stop streaming early. */
    signal?: AbortSignal;
}

export interface LocalGenerationResult {
    text: string;
    provider: string; // e.g. "Ollama · gemma3:4b" | "Browser AI"
}

interface LocalAiStreamPayload {
    requestId: string;
    delta: string;
    fullText: string;
    done: boolean;
    model: string;
    provider: string;
    error?: string | null;
}

let streamSeq = 0;

interface NativeLanguageModelSession {
    prompt: (input: string) => Promise<string>;
    destroy?: () => void;
}

interface NativeLanguageModelFactory {
    availability?: () => Promise<string>;
    capabilities?: () => Promise<{ available?: string }>;
    create: (options?: {
        systemPrompt?: string;
        initialPrompts?: Array<{ role: string; content: string }>;
        temperature?: number;
    }) => Promise<NativeLanguageModelSession>;
}

interface NativeTranslatorInstance {
    translate: (input: string) => Promise<string>;
    destroy?: () => void;
}

interface NativeTranslatorFactory {
    availability?: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
    canTranslate?: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
    create: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<NativeTranslatorInstance>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
        promise
            .then((val) => {
                clearTimeout(timer);
                resolve(val);
            })
            .catch((err) => {
                clearTimeout(timer);
                reject(err);
            });
    });
}

export function detectTextLanguage(text: string): 'bn' | 'en' {
    if (!text) return 'bn';
    const banglaChars = (text.match(/[\u0980-\u09FF]/g) || []).length;
    const latinChars = (text.match(/[A-Za-z]/g) || []).length;
    if (banglaChars === 0 && latinChars > 0) return 'en';
    if (latinChars > banglaChars * 1.4 && latinChars >= 12) return 'en';
    return 'bn';
}

function stripDataUriPrefix(raw: string): { mime: string; base64: string } {
    const trimmed = raw.trim();
    if (trimmed.startsWith('data:')) {
        const sep = trimmed.indexOf(';base64,');
        if (sep > 5) {
            return {
                mime: trimmed.slice(5, sep) || 'image/jpeg',
                base64: trimmed.slice(sep + 8).trim(),
            };
        }
    }
    return { mime: 'image/jpeg', base64: trimmed };
}

function buildBrowserMessages(req: LocalGenerationRequest): Array<Record<string, unknown>> {
    const messages: Array<Record<string, unknown>> = [];
    if (req.systemPrompt?.trim()) {
        messages.push({ role: 'system', content: req.systemPrompt.trim() });
    }
    const imgs = (req.images || []).filter(Boolean).slice(0, 4);
    if (imgs.length === 0) {
        messages.push({ role: 'user', content: req.prompt });
    } else {
        messages.push({
            role: 'user',
            content: req.prompt,
            images: imgs.map((i) => stripDataUriPrefix(i).base64),
        });
    }
    return messages;
}

function buildOpenAiBrowserMessages(req: LocalGenerationRequest): Array<Record<string, unknown>> {
    const messages: Array<Record<string, unknown>> = [];
    if (req.systemPrompt?.trim()) {
        messages.push({ role: 'system', content: req.systemPrompt.trim() });
    }
    const imgs = (req.images || []).filter(Boolean).slice(0, 4);
    if (imgs.length === 0) {
        messages.push({ role: 'user', content: req.prompt });
    } else {
        const parts: Array<Record<string, unknown>> = [{ type: 'text', text: req.prompt }];
        for (const img of imgs) {
            const { mime, base64 } = stripDataUriPrefix(img);
            parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } });
        }
        messages.push({ role: 'user', content: parts });
    }
    return messages;
}

export function extractJsonFromText<T = unknown>(raw: string): T | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // 1. Direct JSON parse
    try {
        return JSON.parse(trimmed) as T;
    } catch {
        // continue
    }

    // 2. Strip ```json ... ``` fences
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
        try {
            return JSON.parse(fenced[1].trim()) as T;
        } catch {
            // continue
        }
    }

    // 3. Extract outermost JSON object/array span
    const objStart = trimmed.indexOf('{');
    const objEnd = trimmed.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
        try {
            return JSON.parse(trimmed.slice(objStart, objEnd + 1)) as T;
        } catch {
            // continue
        }
    }
    const arrStart = trimmed.indexOf('[');
    const arrEnd = trimmed.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
        try {
            return JSON.parse(trimmed.slice(arrStart, arrEnd + 1)) as T;
        } catch {
            // continue
        }
    }

    return null;
}

async function generateViaLocalServer(
    req: LocalGenerationRequest,
    config: LocalAiConfig
): Promise<LocalGenerationResult | null> {
    if (
        !config.enabled ||
        config.localProvider === 'none' ||
        !config.chatModel ||
        !isLoopbackUrl(config.localEndpoint)
    ) {
        return null;
    }

    const timeoutMs = req.timeoutMs ?? 45000;
    const maxTokens = req.maxTokens ?? 550;
    const temperature = req.temperature ?? 0.25;
    const wantsStream = typeof req.onToken === 'function' && !req.jsonMode && !req.jsonSchema;
    const formatValue = req.jsonSchema ? req.jsonSchema : req.jsonMode ? 'json' : null;
    const requestId = `ai-${Date.now()}-${++streamSeq}`;

    try {
        if (isTauriDesktopRuntime()) {
            const payload = {
                endpoint: config.localEndpoint,
                provider: config.localProvider,
                model: config.chatModel,
                systemPrompt: req.systemPrompt ?? null,
                prompt: req.prompt,
                maxTokens,
                temperature,
                timeoutMs,
                format: formatValue,
                images: req.images && req.images.length > 0 ? req.images : null,
                requestId: wantsStream ? requestId : null,
            };

            if (wantsStream && req.onToken) {
                let unlisten: (() => void) | null = null;
                try {
                    unlisten = await listen<LocalAiStreamPayload>('local-ai-stream', (event) => {
                        const data = event.payload;
                        if (data?.requestId === requestId && data.delta) {
                            req.onToken?.(data.delta, data.fullText);
                        }
                    });
                    const resp = await invoke<{ text: string; model: string; provider: string }>(
                        'local_ai_chat_stream',
                        { request: payload }
                    );
                    if (resp?.text?.trim()) {
                        const label = resp.provider === 'ollama' ? 'Ollama' : 'Local LLM';
                        return {
                            text: resp.text.trim(),
                            provider: `${label} · ${resp.model}`,
                        };
                    }
                } catch {
                    // Fall through to non-streaming command if stream fails
                } finally {
                    unlisten?.();
                }
            }

            const resp = await invoke<{ text: string; model: string; provider: string }>(
                'local_ai_chat',
                { request: payload }
            );
            if (resp?.text?.trim()) {
                const label = resp.provider === 'ollama' ? 'Ollama' : 'Local LLM';
                if (req.onToken) {
                    req.onToken(resp.text.trim(), resp.text.trim());
                }
                return {
                    text: resp.text.trim(),
                    provider: `${label} · ${resp.model}`,
                };
            }
            return null;
        }

        // Browser loopback fetch (supports streaming NDJSON/SSE when onToken is provided)
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        req.signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            if (config.localProvider === 'ollama') {
                const body: Record<string, unknown> = {
                    model: config.chatModel,
                    messages: buildBrowserMessages(req),
                    stream: wantsStream,
                    options: { temperature, num_predict: maxTokens },
                };
                if (formatValue) body.format = formatValue;

                const res = await fetch(`${config.localEndpoint}/api/chat`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: controller.signal,
                });
                if (!res.ok) return null;

                if (wantsStream && res.body && req.onToken) {
                    const reader = res.body.getReader();
                    const decoder = new TextDecoder();
                    let buf = '';
                    let fullText = '';
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        buf += decoder.decode(value, { stream: true });
                        let nlIdx = buf.indexOf('\n');
                        while (nlIdx >= 0) {
                            const line = buf.slice(0, nlIdx).trim();
                            buf = buf.slice(nlIdx + 1);
                            if (line) {
                                try {
                                    const chunk = JSON.parse(line) as {
                                        message?: { content?: string };
                                        response?: string;
                                    };
                                    const delta = chunk.message?.content || chunk.response || '';
                                    if (delta) {
                                        fullText += delta;
                                        req.onToken(delta, fullText);
                                    }
                                } catch {
                                    // ignore partial line
                                }
                            }
                            nlIdx = buf.indexOf('\n');
                        }
                    }
                    if (fullText.trim()) {
                        return { text: fullText.trim(), provider: `Ollama · ${config.chatModel}` };
                    }
                    return null;
                }

                const data = (await res.json()) as { message?: { content?: string }; response?: string };
                const text = (data.message?.content || data.response || '').trim();
                if (text) {
                    req.onToken?.(text, text);
                    return { text, provider: `Ollama · ${config.chatModel}` };
                }
                return null;
            }

            // OpenAI-compatible browser loopback fetch
            const body: Record<string, unknown> = {
                model: config.chatModel,
                messages: buildOpenAiBrowserMessages(req),
                temperature,
                max_tokens: maxTokens,
                stream: wantsStream,
            };
            if (req.jsonSchema) {
                body.response_format = {
                    type: 'json_schema',
                    json_schema: { name: 'structured_output', schema: req.jsonSchema },
                };
            } else if (req.jsonMode) {
                body.response_format = { type: 'json_object' };
            }

            const res = await fetch(`${config.localEndpoint}/v1/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!res.ok) return null;

            if (wantsStream && res.body && req.onToken) {
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                let fullText = '';
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    let nlIdx = buf.indexOf('\n');
                    while (nlIdx >= 0) {
                        const line = buf.slice(0, nlIdx).trim();
                        buf = buf.slice(nlIdx + 1);
                        if (line.startsWith('data:')) {
                            const raw = line.slice(5).trim();
                            if (raw && raw !== '[DONE]') {
                                try {
                                    const chunk = JSON.parse(raw) as {
                                        choices?: Array<{ delta?: { content?: string } }>;
                                    };
                                    const delta = chunk.choices?.[0]?.delta?.content || '';
                                    if (delta) {
                                        fullText += delta;
                                        req.onToken(delta, fullText);
                                    }
                                } catch {
                                    // ignore partial SSE event
                                }
                            }
                        }
                        nlIdx = buf.indexOf('\n');
                    }
                }
                if (fullText.trim()) {
                    return { text: fullText.trim(), provider: `Local LLM · ${config.chatModel}` };
                }
                return null;
            }

            const data = (await res.json()) as {
                choices?: Array<{ message?: { content?: string } }>;
            };
            const text = (data.choices?.[0]?.message?.content || '').trim();
            if (text) {
                req.onToken?.(text, text);
                return { text, provider: `Local LLM · ${config.chatModel}` };
            }
        } finally {
            clearTimeout(timer);
            req.signal?.removeEventListener('abort', onAbort);
        }
    } catch {
        // Silently fall through to Browser Built-in AI or Offline NLP
    }
    return null;
}

async function generateViaBrowserPromptApi(
    req: LocalGenerationRequest
): Promise<LocalGenerationResult | null> {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
        LanguageModel?: NativeLanguageModelFactory;
        ai?: { languageModel?: NativeLanguageModelFactory };
    };
    const factory = w.LanguageModel || w.ai?.languageModel;
    if (!factory || typeof factory.create !== 'function') return null;

    let session: NativeLanguageModelSession | null = null;
    try {
        if (typeof factory.availability === 'function') {
            const avail = await withTimeout(factory.availability(), 1500, 'LanguageModel.availability');
            if (avail !== 'available' && avail !== 'readily') return null;
        } else if (typeof factory.capabilities === 'function') {
            const caps = await withTimeout(factory.capabilities(), 1500, 'LanguageModel.capabilities');
            if (caps?.available !== 'available' && caps?.available !== 'readily') return null;
        }

        const createOpts: {
            systemPrompt?: string;
            initialPrompts?: Array<{ role: string; content: string }>;
            temperature?: number;
        } = {};
        if (req.systemPrompt) {
            createOpts.systemPrompt = req.systemPrompt;
            createOpts.initialPrompts = [{ role: 'system', content: req.systemPrompt }];
        }
        if (typeof req.temperature === 'number') {
            createOpts.temperature = req.temperature;
        }

        session = await withTimeout(factory.create(createOpts), 3000, 'LanguageModel.create');
        const out = await withTimeout(
            session.prompt(req.prompt),
            req.timeoutMs ?? 20000,
            'LanguageModel.prompt'
        );
        if (out && out.trim().length > 0) {
            return { text: out.trim(), provider: 'Browser AI' };
        }
    } catch {
        return null;
    } finally {
        try {
            session?.destroy?.();
        } catch {
            // ignore
        }
    }
    return null;
}

/**
 * Runs a local text generation request through the best available on-device LLM:
 * Local Ollama/LM Studio server -> Browser Built-in Prompt API -> null (caller uses Offline NLP).
 */
export async function runLocalGeneration(
    req: LocalGenerationRequest,
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<LocalGenerationResult | null> {
    if (!config.enabled) return null;

    const serverRes = await generateViaLocalServer(req, config);
    if (serverRes) return serverRes;

    // Browser Built-in Prompt API does not support image attachments directly
    if (req.images && req.images.length > 0) return null;

    const browserRes = await generateViaBrowserPromptApi(req);
    if (browserRes) {
        req.onToken?.(browserRes.text, browserRes.text);
        return browserRes;
    }

    return null;
}

/**
 * Runs a structured JSON generation request through the local LLM and parses the response.
 * Returns null cleanly when no local model is reachable or output cannot be validated.
 */
export async function runLocalStructuredJson<T>(
    req: Omit<LocalGenerationRequest, 'jsonMode' | 'onToken'>,
    validate?: (parsed: unknown) => parsed is T,
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<{ data: T; provider: string } | null> {
    const res = await runLocalGeneration(
        {
            ...req,
            jsonMode: !req.jsonSchema,
            temperature: req.temperature ?? 0.1,
        },
        config
    );
    if (!res?.text) return null;
    const parsed = extractJsonFromText<T>(res.text);
    if (parsed === null || parsed === undefined) return null;
    if (validate && !validate(parsed)) return null;
    return { data: parsed, provider: res.provider };
}

/**
 * Analyzes an image (base64 or data URI) using a multimodal local model (e.g. gemma3/gemma4/llava)
 * for Bengali/English OCR, alt-text generation, or photo-card captioning.
 */
export async function analyzeImageWithLocalVision(
    imageDataUriOrBase64: string,
    prompt: string,
    options: { systemPrompt?: string; maxTokens?: number; timeoutMs?: number } = {},
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<LocalGenerationResult | null> {
    if (!imageDataUriOrBase64?.trim()) return null;
    if (!config.enabled || config.localProvider === 'none' || !config.chatModel) {
        return null;
    }
    return generateViaLocalServer(
        {
            systemPrompt: options.systemPrompt,
            prompt,
            images: [imageDataUriOrBase64],
            maxTokens: options.maxTokens ?? 400,
            temperature: 0.15,
            timeoutMs: options.timeoutMs ?? 45000,
        },
        config
    );
}

/**
 * Translates text locally between Bangla ('bn') and English ('en').
 * Tier 1: Chrome/Edge Built-in W3C `Translator` API (0 MB bundle, native on-device NMT)
 * Tier 2: Local Ollama / LM Studio / Browser Prompt API
 */
export async function translateTextLocally(
    text: string,
    sourceLang: 'bn' | 'en',
    targetLang: 'bn' | 'en',
    config: LocalAiConfig = getCachedLocalAiConfig()
): Promise<{ translatedText: string; provider: string } | null> {
    const trimmed = text.trim();
    if (!trimmed || sourceLang === targetLang) {
        return { translatedText: trimmed, provider: 'Original' };
    }

    // 1. Try Browser Built-in Translator API (W3C Translator / Chrome Built-in AI)
    if (typeof window !== 'undefined') {
        const w = window as unknown as {
            Translator?: NativeTranslatorFactory;
            ai?: { translator?: NativeTranslatorFactory };
        };
        const factory = w.Translator || w.ai?.translator;
        if (factory && typeof factory.create === 'function') {
            let translator: NativeTranslatorInstance | null = null;
            try {
                let status = 'available';
                if (typeof factory.availability === 'function') {
                    status = await withTimeout(
                        factory.availability({ sourceLanguage: sourceLang, targetLanguage: targetLang }),
                        1500,
                        'Translator.availability'
                    );
                } else if (typeof factory.canTranslate === 'function') {
                    status = await withTimeout(
                        factory.canTranslate({ sourceLanguage: sourceLang, targetLanguage: targetLang }),
                        1500,
                        'Translator.canTranslate'
                    );
                }
                if (status === 'available' || status === 'readily' || status === 'downloadable') {
                    translator = await withTimeout(
                        factory.create({ sourceLanguage: sourceLang, targetLanguage: targetLang }),
                        8000,
                        'Translator.create'
                    );
                    const translated = await withTimeout(
                        translator.translate(trimmed),
                        12000,
                        'Translator.translate'
                    );
                    if (translated?.trim()) {
                        return { translatedText: translated.trim(), provider: 'Browser Translator' };
                    }
                }
            } catch {
                // Fall through to local LLM
            } finally {
                try {
                    translator?.destroy?.();
                } catch {
                    // ignore
                }
            }
        }
    }

    // 2. Local LLM translation (Ollama / LM Studio / Browser Prompt API)
    const targetName = targetLang === 'bn' ? 'natural journalistic Bangla (বাংলা)' : 'clear journalistic English';
    const gen = await runLocalGeneration(
        {
            systemPrompt: `You are a professional news translator. Translate the user's text faithfully into ${targetName}. Output ONLY the translation without commentary, notes, or markdown wrappers.`,
            prompt: trimmed.slice(0, 6000),
            maxTokens: 1600,
            temperature: 0.15,
            timeoutMs: 45000,
        },
        config
    );
    if (gen?.text) {
        return { translatedText: gen.text, provider: gen.provider };
    }

    return null;
}
