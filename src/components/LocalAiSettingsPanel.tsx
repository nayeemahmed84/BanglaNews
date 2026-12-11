import React, { useEffect, useState } from 'react';
import {
    Sparkles,
    Cpu,
    RefreshCw,
    CheckCircle2,
    AlertCircle,
    Trash2,
    Download,
    Shield,
} from 'lucide-react';
import {
    DEFAULT_LOCAL_AI_CONFIG,
    detectBrowserAiCapabilities,
    loadLocalAiConfig,
    probeLocalAiServer,
    saveLocalAiConfig,
    type LocalAiConfig,
    type LocalAiProbeResult,
} from '../services/localAi/config';
import {
    clearEmbeddingMemoryCache,
    getActiveEmbeddingModelId,
    getOnnxWorkerState,
    initializeOnnxEmbeddingWorker,
    subscribeOnnxWorkerState,
} from '../services/localAi/embeddingEngine';
import {
    clearAiCache,
    clearArticleEmbeddings,
    countArticleEmbeddings,
} from '../services/database/repositories/aiRepository';
import './LocalAiSettingsPanel.css';

export const LocalAiSettingsPanel: React.FC = () => {
    const [config, setConfig] = useState<LocalAiConfig>(DEFAULT_LOCAL_AI_CONFIG);
    const [probing, setProbing] = useState(false);
    const [probeResult, setProbeResult] = useState<LocalAiProbeResult | null>(null);
    const [embeddingCount, setEmbeddingCount] = useState<number>(0);
    const [onnxState, setOnnxState] = useState(getOnnxWorkerState());
    const [statusMsg, setStatusMsg] = useState<string | null>(null);

    const browserCaps = detectBrowserAiCapabilities();

    useEffect(() => {
        let mounted = true;
        loadLocalAiConfig().then((cfg) => {
            if (mounted) setConfig(cfg);
        });
        countArticleEmbeddings()
            .then((cnt) => {
                if (mounted) setEmbeddingCount(cnt);
            })
            .catch(() => {});
        const unsub = subscribeOnnxWorkerState((st) => {
            if (mounted) {
                setOnnxState({
                    status: st.status as 'idle' | 'loading' | 'ready' | 'error',
                    progress: st.progress,
                    error: st.error,
                });
            }
        });
        return () => {
            mounted = false;
            unsub();
        };
    }, []);

    const updateConfig = async (partial: Partial<LocalAiConfig>) => {
        const next = await saveLocalAiConfig(partial);
        setConfig(next);
    };

    const handleProbeServer = async () => {
        setProbing(true);
        setStatusMsg(null);
        try {
            const res = await probeLocalAiServer(config.localEndpoint);
            setProbeResult(res);
            if (res.reachable) {
                const updates: Partial<LocalAiConfig> = {
                    localEndpoint: res.endpoint,
                    localProvider: res.provider,
                };
                if (!config.chatModel && res.recommendedChatModel) {
                    updates.chatModel = res.recommendedChatModel;
                }
                if (!config.embedModel && res.recommendedEmbedModel) {
                    updates.embedModel = res.recommendedEmbedModel;
                }
                await updateConfig(updates);
                setStatusMsg(
                    `${res.provider === 'ollama' ? 'Ollama' : 'Local LLM'} সংযুক্ত হয়েছে (${res.chatModels.length}টি চ্যাট ও ${res.embedModels.length}টি এমবেডিং মডেল পাওয়া গেছে)।`
                );
            } else {
                setStatusMsg(res.error || 'কোনো লোকাল AI সার্ভার চালু পাওয়া যায়নি।');
            }
        } finally {
            setProbing(false);
        }
    };

    const handleEnableOnnxNeural = async () => {
        await updateConfig({ enableOnnxNeuralEmbeddings: true });
        setStatusMsg('মাল্টিলিঙ্গুয়াল নিউরাল মডেল (Xenova/multilingual-e5-small) লোড হচ্ছে...');
        const ok = await initializeOnnxEmbeddingWorker();
        if (ok) {
            setStatusMsg('নিউরাল এমবেডিং মডেল সফলভাবে লোড ও ক্যাশ করা হয়েছে।');
        } else {
            setStatusMsg('নিউরাল মডেল লোড করা যায়নি; বিল্ট-ইন সেমান্টিক ইঞ্জিন সক্রিয় আছে।');
        }
    };

    const handleClearAiData = async () => {
        try {
            await clearAiCache();
            await clearArticleEmbeddings();
            clearEmbeddingMemoryCache();
            setEmbeddingCount(0);
            setStatusMsg('সব লোকাল AI ক্যাশ ও ভেক্টর এমবেডিং মুছে ফেলা হয়েছে।');
        } catch {
            setStatusMsg('AI ক্যাশ মুছতে সমস্যা হয়েছে।');
        }
    };

    return (
        <div className="settings-section local-ai-settings">
            <div className="local-ai-hero">
                <div className="local-ai-hero-title">
                    <Sparkles size={18} />
                    <h4>১০০% অন-ডিভাইস লোকাল AI (কোনো ক্লাউড API কী লাগে না)</h4>
                </div>
                <p>
                    সকল AI বিশ্লেষণ—সেমান্টিক সার্চ, ক্রস-লিঙ্গুয়াল ক্লাস্টারিং, অনুবাদ, AI প্রশ্নোত্তর, স্মার্ট ফটো ফ্রেমিং এবং শান্ত মোড—সম্পূর্ণ আপনার ডিভাইসেই চলে।
                </p>
            </div>

            {statusMsg && (
                <div className="local-ai-status-banner" role="status">
                    <CheckCircle2 size={15} />
                    <span>{statusMsg}</span>
                </div>
            )}

            {/* Hardware & Browser Native AI Capabilities */}
            <div className="setting-item">
                <h4>ডিভাইস ও ব্রাউজার AI সক্ষমতা</h4>
                <div className="local-ai-cap-grid">
                    <span className={`local-ai-cap-pill ${browserCaps.hasSummarizer ? 'ok' : ''}`}>
                        Summarizer API: {browserCaps.hasSummarizer ? 'সক্রিয়' : 'ফলব্যাক'}
                    </span>
                    <span className={`local-ai-cap-pill ${browserCaps.hasTranslator ? 'ok' : ''}`}>
                        Translator API: {browserCaps.hasTranslator ? 'সক্রিয়' : 'Ollama/LLM'}
                    </span>
                    <span className={`local-ai-cap-pill ${browserCaps.hasPromptApi ? 'ok' : ''}`}>
                        Prompt API: {browserCaps.hasPromptApi ? 'সক্রিয়' : 'Ollama/NLP'}
                    </span>
                    <span className={`local-ai-cap-pill ${browserCaps.hasFaceDetector ? 'ok' : ''}`}>
                        FaceDetector: {browserCaps.hasFaceDetector ? 'নেটিভ' : 'ভিশন স্যালিয়েন্সি'}
                    </span>
                    <span className={`local-ai-cap-pill ${browserCaps.hasWebGpu ? 'ok' : ''}`}>
                        WebGPU: {browserCaps.hasWebGpu ? 'উপলব্ধ' : 'WASM'}
                    </span>
                </div>
            </div>

            {/* Pillar 2: Local LLM Server (Ollama / LM Studio) */}
            <div className="setting-item">
                <h4>লোকাল LLM সার্ভার (Ollama / LM Studio — বাংলা সেরা মানের জন্য)</h4>
                <p className="help-text">
                    ডেস্কটপে Ollama (যেমন <code>gemma3:4b</code> বা <code>qwen2.5:3b</code> এবং <code>bge-m3</code>) চালু থাকলে স্বয়ংক্রিয়ভাবে যুক্ত হবে। শুধুমাত্র <code>127.0.0.1</code> / <code>localhost</code> অনুমোদিত।
                </p>
                <div className="local-ai-server-row">
                    <input
                        type="url"
                        className="local-ai-input"
                        value={config.localEndpoint}
                        onChange={(e) => setConfig((prev) => ({ ...prev, localEndpoint: e.target.value }))}
                        onBlur={() => void updateConfig({ localEndpoint: config.localEndpoint })}
                        placeholder="http://127.0.0.1:11434"
                        aria-label="লোকাল AI সার্ভার URL"
                    />
                    <button
                        type="button"
                        className="action-btn"
                        onClick={handleProbeServer}
                        disabled={probing}
                    >
                        <RefreshCw size={15} className={probing ? 'spinning' : ''} />
                        <span>{probing ? 'স্ক্যান হচ্ছে...' : 'লোকাল সার্ভার স্ক্যান'}</span>
                    </button>
                </div>

                {probeResult && (
                    <div className={`local-ai-probe-info ${probeResult.reachable ? 'ok' : 'warn'}`}>
                        {probeResult.reachable ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                        <span>
                            {probeResult.reachable
                                ? `সংযুক্ত: ${probeResult.provider} (${probeResult.endpoint})`
                                : probeResult.error || 'সার্ভার পাওয়া যায়নি'}
                        </span>
                    </div>
                )}

                <div className="local-ai-model-grid">
                    <label className="local-ai-field">
                        <span>চ্যাট / অনুবাদ / ব্রিফিং মডেল</span>
                        {probeResult?.chatModels?.length ? (
                            <select
                                className="local-ai-input"
                                value={config.chatModel}
                                onChange={(e) => void updateConfig({ chatModel: e.target.value })}
                            >
                                <option value="">স্বয়ংক্রিয় / অফলাইন NLP</option>
                                {probeResult.chatModels.map((m) => (
                                    <option key={m} value={m}>
                                        {m}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                type="text"
                                className="local-ai-input"
                                value={config.chatModel}
                                onChange={(e) => setConfig((prev) => ({ ...prev, chatModel: e.target.value }))}
                                onBlur={() => void updateConfig({ chatModel: config.chatModel })}
                                placeholder="যেমন: gemma3:4b বা qwen2.5:3b"
                            />
                        )}
                    </label>

                    <label className="local-ai-field">
                        <span>এমবেডিং মডেল (সেমান্টিক সার্চ ও ক্লাস্টার)</span>
                        {probeResult?.embedModels?.length ? (
                            <select
                                className="local-ai-input"
                                value={config.embedModel}
                                onChange={(e) => void updateConfig({ embedModel: e.target.value })}
                            >
                                <option value="">বিল্ট-ইন ক্রস-লিঙ্গুয়াল ইঞ্জিন</option>
                                {probeResult.embedModels.map((m) => (
                                    <option key={m} value={m}>
                                        {m}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                type="text"
                                className="local-ai-input"
                                value={config.embedModel}
                                onChange={(e) => setConfig((prev) => ({ ...prev, embedModel: e.target.value }))}
                                onBlur={() => void updateConfig({ embedModel: config.embedModel })}
                                placeholder="যেমন: bge-m3 বা nomic-embed-text"
                            />
                        )}
                    </label>
                </div>
            </div>

            {/* Pillar 1: Multilingual Neural Embedding Worker */}
            <div className="setting-item">
                <h4>
                    <Cpu size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                    মাল্টিলিঙ্গুয়াল এমবেডিং ইঞ্জিন
                </h4>
                <p className="help-text">
                    সক্রিয় মডেল: <strong>{getActiveEmbeddingModelId(config)}</strong> · SQLite-এ সংরক্ষিত ভেক্টর: <strong>{embeddingCount}</strong>টি
                </p>
                <div className="local-ai-onnx-row">
                    {onnxState.status === 'ready' ? (
                        <span className="local-ai-cap-pill ok">
                            <CheckCircle2 size={13} /> নিউরাল ONNX মডেল প্রস্তুত (multilingual-e5-small)
                        </span>
                    ) : (
                        <button
                            type="button"
                            className="action-btn"
                            onClick={handleEnableOnnxNeural}
                            disabled={onnxState.status === 'loading'}
                        >
                            <Download size={15} />
                            <span>
                                {onnxState.status === 'loading'
                                    ? `মডেল ডাউনলোড হচ্ছে (${onnxState.progress}%)...`
                                    : 'ইন-ব্রাউজার নিউরাল এমবেডিং মডেল লোড করুন (~115 MB)'}
                            </span>
                        </button>
                    )}
                </div>
            </div>

            {/* Pillar 4: Feed Intelligence & Vision */}
            <div className="setting-item">
                <h4>
                    <Shield size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                    ফিড ইন্টেলিজেন্স ও ভিশন অপশন
                </h4>
                <label className="local-ai-toggle-row">
                    <input
                        type="checkbox"
                        checked={config.showFeedIntelligenceBadges}
                        onChange={(e) => void updateConfig({ showFeedIntelligenceBadges: e.target.checked })}
                    />
                    <span>ক্লিকবেট সতর্কতা ব্যাজ দেখান</span>
                </label>
                <label className="local-ai-toggle-row">
                    <input
                        type="checkbox"
                        checked={config.calmModeEnabled}
                        onChange={(e) => void updateConfig({ calmModeEnabled: e.target.checked })}
                    />
                    <span>শান্ত মোড (সহিংসতা, দুর্ঘটনা ও মর্মান্তিক খবর লুকান)</span>
                </label>
                <label className="local-ai-toggle-row">
                    <input
                        type="checkbox"
                        checked={config.autoSmartFramePhotoCards}
                        onChange={(e) => void updateConfig({ autoSmartFramePhotoCards: e.target.checked })}
                    />
                    <span>ফটো কার্ডে স্মার্ট ফেস/সাবজেক্ট অটো-ফ্রেমিং সক্রিয় রাখুন</span>
                </label>
                <label className="local-ai-toggle-row">
                    <input
                        type="checkbox"
                        checked={config.autoLocalLlmCardSummaries}
                        onChange={(e) => void updateConfig({ autoLocalLlmCardSummaries: e.target.checked })}
                    />
                    <span>হোম পেজ কার্ডে লোকাল LLM দিয়ে সারাংশ উন্নত করুন (Ollama / Browser AI — দৃশ্যমান কার্ডে ১টি করে)</span>
                </label>
            </div>

            {/* Maintenance */}
            <div className="setting-item">
                <h4>লোকাল AI ক্যাশ ব্যবস্থাপনা</h4>
                <button type="button" className="action-btn" onClick={handleClearAiData}>
                    <Trash2 size={16} />
                    <span>সব AI ক্যাশ ও এমবেডিং মুছুন</span>
                </button>
            </div>
        </div>
    );
};

export default LocalAiSettingsPanel;
