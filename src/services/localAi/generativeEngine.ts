/**
 * Unified Local Generative AI Engine (Pillar 2)
 *
 * Tier 1: Local Loopback LLM Server (Ollama / LM Studio / llama-server via Rust Tauri IPC or localhost)
 * Tier 2: Browser Built-in AI APIs (`window.LanguageModel`, `window.Translator`, `window.LanguageDetector`)
 * Tier 3: Returns null cleanly so feature services fall back to grounded Offline Bangla NLP.
 */

import { invoke } from '@tauri-apps/api/core';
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
}

export interface LocalGenerationResult {
    text: string;
    provider: string; // e.g. "Ollama · gemma3:4b" | "Browser AI"
}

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

    try {
        if (isTauriDesktopRuntime()) {
            const resp = await invoke<{ text: string; model: string; provider: string }>(
                'local_ai_chat',
                {
                    request: {
                        endpoint: config.localEndpoint,
                        provider: config.localProvider,
                        model: config.chatModel,
                        systemPrompt: req.systemPrompt ?? null,
                        prompt: req.prompt,
                        maxTokens,
                        temperature,
                        timeoutMs,
                    },
                }
            );
            if (resp?.text?.trim()) {
                const label = resp.provider === 'ollama' ? 'Ollama' : 'Local LLM';
                return {
                    text: resp.text.trim(),
                    provider: `${label} · ${resp.model}`,
                };
            }
            return null;
        }

        // Browser loopback fetch
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const messages: Array<{ role: string; content: string }> = [];
        if (req.systemPrompt?.trim()) {
            messages.push({ role: 'system', content: req.systemPrompt.trim() });
        }
        messages.push({ role: 'user', content: req.prompt });

        if (config.localProvider === 'ollama') {
            const res = await fetch(`${config.localEndpoint}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: config.chatModel,
                    messages,
                    stream: false,
                    options: { temperature, num_predict: maxTokens },
                }),
                signal: controller.signal,
            });
            clearTimeout(timer);
            if (!res.ok) return null;
            const data = (await res.json()) as { message?: { content?: string }; response?: string };
            const text = (data.message?.content || data.response || '').trim();
            if (text) {
                return { text, provider: `Ollama · ${config.chatModel}` };
            }
            return null;
        }

        const res = await fetch(`${config.localEndpoint}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: config.chatModel,
                messages,
                temperature,
                max_tokens: maxTokens,
                stream: false,
            }),
            signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) return null;
        const data = (await res.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
        };
        const text = (data.choices?.[0]?.message?.content || '').trim();
        if (text) {
            return { text, provider: `Local LLM · ${config.chatModel}` };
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

    const browserRes = await generateViaBrowserPromptApi(req);
    if (browserRes) return browserRes;

    return null;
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
