import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
    X,
    Check,
    RotateCcw,
    Trash2,
    Download,
    Upload,
    AlertCircle,
    Plus,
    Search,
    Globe,
    Rss,
    Pencil,
    Activity,
    Sparkles,
    ChevronDown,
    ChevronUp,
    CheckCircle2,
    FileCode2,
    Newspaper,
    RefreshCw,
    ShieldCheck
} from 'lucide-react';
import {
    discoverSource,
    discoverSourceWithVerification,
    testSource,
    verifyAndTestSource,
    findDuplicateSource,
    normalizeSourceUrl,
    DEFAULT_SOURCES,
    POPULAR_BANGLA_SOURCES,
    SOURCE_COLOR_PALETTE
} from '../services/newsService';
import { isTauriDesktop } from '../services/webviewScraper';
import { exportSourcesToOpml, parseOpmlSources } from '../utils/opmlUtils';
import { exportLogs } from '../utils/exportLogs';
import { LanguageSwitcher } from './LanguageSwitcher';
import { PerformanceDashboard } from './PerformanceDashboard';
import { LocalAiSettingsPanel } from './LocalAiSettingsPanel';
import { clearReadingHistoryAsync } from '../services/readingHistory';
import { clearNewsCache } from '../services/database/repositories/articlesRepository.js';
import { clearImageCache } from '../services/imageScraper.js';
import { clearSummaryCache } from '../utils/textAnalysis.js';
import {
    createBackupPayload,
    restoreBackupAtomically,
    LARGE_BACKUP_THRESHOLD_BYTES
} from '../services/backupService';
import { DEFAULT_CATEGORY_OPTIONS, normalizeCategoryId } from '../utils/categories';
import {
    MAX_AGE_DAYS,
    MIN_NEWS_RETENTION_DAYS,
    MAX_NEWS_RETENTION_DAYS,
    normalizeNewsRetentionDays,
} from '../utils/dateUtils';
import { useAutoUpdater } from '../hooks/useAutoUpdater';
import {
    getPreference,
    setPreference,
    PREFERENCE_KEYS
} from '../services/database/repositories/preferencesRepository';
import type { AppSettings, NewsSource, FeedOption } from '../types';
import './Settings.css';

interface SourceStatusEntry {
    sourceId?: string;
    sourceName?: string;
    id?: string;
    ok?: boolean;
    count?: number;
    error?: string | null;
    fetchMode?: string | null;
}

interface DiscoveredDraft {
    id: string;
    name: string;
    url: string;
    homepage: string;
    color: string;
    fetchMode: string;
    articleCount: number;
    sampleHeadlines: string[];
    availableFeeds: FeedOption[];
}

interface EditDraft {
    name: string;
    url: string;
    homepage: string;
    color: string;
}

interface StatusBanner {
    type: 'success' | 'info' | 'error';
    message: string;
}

interface LiveTestResult {
    ok: boolean;
    count: number;
    fetchMode?: string | null;
    sampleHeadlines?: string[];
    error?: string | null;
    challengeRequired?: boolean;
}

const findDuplicate = findDuplicateSource as (
    sources: NewsSource[],
    candidate: Partial<NewsSource>
) => NewsSource | undefined;

interface SettingsProps {
    isOpen: boolean;
    onClose: () => void;
    currentSettings?: AppSettings;
    onSettingsChange?: (settings: AppSettings) => void;
    onClearHistory?: () => void | Promise<void>;
    sourceStatuses?: SourceStatusEntry[];
    onSourcesAdded?: (sources: NewsSource[]) => void;
}

const DEFAULT_SETTINGS: AppSettings = {
    sources: DEFAULT_SOURCES as NewsSource[],
    enabledSources: [],
    theme: 'light',
    fontSize: 16,
    viewDensity: 'comfortable',
    autoRefresh: true,
    refreshInterval: 300000,
    enableClustering: true,
    showSourceReliability: true,
    itemsPerPage: 20,
    defaultCategory: 'All',
    trackReadArticles: true,
    cacheEnabled: true,
    imagePreloading: true,
    newsRetentionDays: MAX_AGE_DAYS,
    fontFamily: 'Inter'
};

const getSourceHostname = (source: { homepage?: string; url?: string | null } | null | undefined) => {
    const raw = source?.homepage || source?.url;
    if (!raw) return 'অজানা ডোমেইন';
    try {
        return new URL(raw).hostname.replace(/^www\./, '');
    } catch {
        return String(raw).replace(/^https?:\/\//i, '').split('/')[0] || 'অজানা ডোমেইন';
    }
};

const getFetchModeMeta = (source: { url?: string | null; fetchMode?: string | null } | null | undefined) => {
    if (source?.url) {
        return { className: 'rss', label: 'RSS', title: 'RSS ফিড উপলব্ধ', icon: 'rss' };
    }
    if (source?.fetchMode === 'google-news') {
        return { className: 'google-news', label: 'Google News', title: 'Google News RSS ফলব্যাক', icon: 'news' };
    }
    return { className: 'scrape', label: 'Web', title: 'ওয়েব স্ক্র্যাপিং', icon: 'web' };
};

const VALID_SETTINGS_TABS = new Set(['sources', 'appearance', 'behavior', 'local-ai', 'data']);
const RETENTION_DAY_PRESETS = [1, 3, 7, 14, 30] as const;

const Settings = ({
    isOpen,
    onClose,
    currentSettings,
    onSettingsChange,
    onClearHistory,
    sourceStatuses = [],
    onSourcesAdded
}: SettingsProps) => {
    const [activeTab, setActiveTab] = useState('sources');
    const tabChangedByUserRef = useRef(false);
    const { currentVersion, updateStatus, checkForUpdates, applyUpdateNow } = useAutoUpdater();

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const savedTab = await getPreference(PREFERENCE_KEYS.SETTINGS_ACTIVE_TAB, null);
                if (!cancelled && !tabChangedByUserRef.current && typeof savedTab === 'string' && VALID_SETTINGS_TABS.has(savedTab)) {
                    setActiveTab(savedTab);
                }
            } catch {
                // Non-fatal
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleTabChange = (nextTab: string) => {
        if (!VALID_SETTINGS_TABS.has(nextTab)) return;
        tabChangedByUserRef.current = true;
        setActiveTab(nextTab);
        setPreference(PREFERENCE_KEYS.SETTINGS_ACTIVE_TAB, nextTab).catch(() => {});
    };
    const [settings, setSettings] = useState<AppSettings>(currentSettings || DEFAULT_SETTINGS);
    const [showResetConfirm, setShowResetConfirm] = useState(false);

    // Add Source / Discovery State
    const [newSourceUrl, setNewSourceUrl] = useState('');
    const [isDiscovering, setIsDiscovering] = useState(false);
    const [discoveryStage, setDiscoveryStage] = useState('');
    const [discoveryError, setDiscoveryError] = useState<string | null>(null);
    const [discoveredDraft, setDiscoveredDraft] = useState<DiscoveredDraft | null>(null);
    const [statusBanner, setStatusBanner] = useState<StatusBanner | null>(null);
    const discoveryAbortRef = useRef<AbortController | null>(null);

    // Inline Edit Source State
    const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
    const [editError, setEditError] = useState<string | null>(null);

    // Per-source Live Test State
    const [testingSourceIds, setTestingSourceIds] = useState<Set<string>>(() => new Set());
    const [verifyingSourceIds, setVerifyingSourceIds] = useState<Set<string>>(() => new Set());
    const [liveTestResults, setLiveTestResults] = useState<Record<string, LiveTestResult>>({});

    // Curated Directory State
    const [showDirectory, setShowDirectory] = useState(false);
    const [directoryQuery, setDirectoryQuery] = useState('');

    useEffect(() => {
        if (currentSettings) {
            setSettings(currentSettings);
        }
    }, [currentSettings]);

    // Abort any in-flight discovery if modal closes or unmounts
    useEffect(() => {
        if (!isOpen && discoveryAbortRef.current) {
            discoveryAbortRef.current.abort();
            discoveryAbortRef.current = null;
            setIsDiscovering(false);
            setDiscoveryStage('');
        }
        return () => {
            if (discoveryAbortRef.current) {
                discoveryAbortRef.current.abort();
                discoveryAbortRef.current = null;
            }
        };
    }, [isOpen]);

    // Auto-dismiss inline success/info banner after 5s
    useEffect(() => {
        if (!statusBanner) return undefined;
        const timer = setTimeout(() => setStatusBanner(null), 5000);
        return () => clearTimeout(timer);
    }, [statusBanner]);

    const currentSources: NewsSource[] = useMemo(
        () => (settings.sources && settings.sources.length > 0 ? settings.sources : (DEFAULT_SOURCES as NewsSource[])),
        [settings.sources]
    );

    const statusBySourceId = useMemo(() => {
        const map: Record<string, SourceStatusEntry> = {};
        if (Array.isArray(sourceStatuses)) {
            for (const st of sourceStatuses) {
                if (st && st.sourceId) {
                    map[st.sourceId] = st;
                }
            }
        }
        return map;
    }, [sourceStatuses]);

    const deletedDefaultSources: NewsSource[] = useMemo(
        () => (DEFAULT_SOURCES as NewsSource[]).filter((def) => !findDuplicate(currentSources, def)),
        [currentSources]
    );

    const availablePopularSources: NewsSource[] = useMemo(() => {
        const q = directoryQuery.trim().toLowerCase();
        return (POPULAR_BANGLA_SOURCES as NewsSource[]).filter((pop) => {
            if (findDuplicate(currentSources, pop)) return false;
            if (!q) return true;
            return (
                pop.name.toLowerCase().includes(q) ||
                pop.id.toLowerCase().includes(q) ||
                getSourceHostname(pop).toLowerCase().includes(q)
            );
        });
    }, [currentSources, directoryQuery]);

    const commitSettings = (updater: AppSettings | ((prev: AppSettings) => AppSettings)) => {
        setSettings((prevSettings) => {
            const nextSettings = typeof updater === 'function' ? updater(prevSettings) : updater;
            if (nextSettings !== prevSettings && onSettingsChange) {
                Promise.resolve().then(() => onSettingsChange(nextSettings));
            }
            return nextSettings;
        });
    };

    const updateSetting = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
        commitSettings((prev) => ({ ...prev, [key]: value }));
    };

    const toggleSource = (sourceId: string) => {
        commitSettings((prev) => {
            const currentEnabled = prev.enabledSources || [];
            const enabledSources = currentEnabled.includes(sourceId)
                ? currentEnabled.filter((id) => id !== sourceId)
                : [...currentEnabled, sourceId];
            return { ...prev, enabledSources };
        });
    };

    const selectAllSources = () => {
        const allIds = currentSources.map((s) => s.id);
        updateSetting('enabledSources', allIds);
    };

    const deselectAllSources = () => {
        updateSetting('enabledSources', []);
    };

    const handleCancelDiscovery = () => {
        if (discoveryAbortRef.current) {
            discoveryAbortRef.current.abort();
            discoveryAbortRef.current = null;
        }
        setIsDiscovering(false);
        setDiscoveryStage('');
    };

    const handleDiscoverSource = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!newSourceUrl.trim()) return;

        if (discoveryAbortRef.current) {
            discoveryAbortRef.current.abort();
        }
        const controller = new AbortController();
        discoveryAbortRef.current = controller;

        setIsDiscovering(true);
        setDiscoveryStage('সংযোগ যাচাই করা হচ্ছে...');
        setDiscoveryError(null);
        setDiscoveredDraft(null);

        try {
            const result = await discoverSource(newSourceUrl, {
                signal: controller.signal,
                onStage: (stage: string) => setDiscoveryStage(stage)
            });

            if (controller.signal.aborted) return;

            const existing = findDuplicate(currentSources, result);
            if (existing) {
                setDiscoveryError(`"${existing.name}" ইতিমধ্যে আপনার তালিকায় যুক্ত আছে।`);
                return;
            }

            setDiscoveredDraft({
                id: result.id,
                name: result.name,
                url: result.url || '',
                homepage: result.homepage || '',
                color: result.color || SOURCE_COLOR_PALETTE[0],
                fetchMode: result.fetchMode || (result.url ? 'rss' : 'scrape'),
                articleCount: result.articleCount || 0,
                sampleHeadlines: result.sampleHeadlines || [],
                availableFeeds: result.availableFeeds || []
            });
        } catch (err) {
            const errorObj = err as { name?: string; message?: string } | null;
            if (errorObj?.name === 'AbortError' || controller.signal.aborted) {
                setDiscoveryError('যাচাই প্রক্রিয়া বাতিল করা হয়েছে।');
            } else {
                setDiscoveryError(errorObj?.message || 'সংবাদ উৎস খুঁজে পাওয়া যায়নি।');
            }
        } finally {
            if (discoveryAbortRef.current === controller) {
                discoveryAbortRef.current = null;
                setIsDiscovering(false);
                setDiscoveryStage('');
            }
        }
    };

    const handleVerifyAndDiscoverSource = async () => {
        if (!newSourceUrl.trim() || !isTauriDesktop()) return;

        if (discoveryAbortRef.current) {
            discoveryAbortRef.current.abort();
        }
        const controller = new AbortController();
        discoveryAbortRef.current = controller;

        setIsDiscovering(true);
        setDiscoveryStage('যাচাইকরণ উইন্ডো খোলা হয়েছে — Cloudflare যাচাই সম্পন্ন করুন...');
        setDiscoveryError(null);
        setDiscoveredDraft(null);

        try {
            const result = await discoverSourceWithVerification(newSourceUrl, {
                signal: controller.signal,
                onStage: (stage: string) => setDiscoveryStage(stage)
            });

            if (controller.signal.aborted) return;

            const existing = findDuplicate(currentSources, result);
            if (existing) {
                setDiscoveryError(`"${existing.name}" ইতিমধ্যে আপনার তালিকায় যুক্ত আছে।`);
                return;
            }

            setDiscoveredDraft({
                id: result.id,
                name: result.name,
                url: result.url || '',
                homepage: result.homepage || '',
                color: result.color || SOURCE_COLOR_PALETTE[0],
                fetchMode: result.fetchMode || (result.url ? 'rss' : 'scrape'),
                articleCount: result.articleCount || 0,
                sampleHeadlines: result.sampleHeadlines || [],
                availableFeeds: result.availableFeeds || []
            });
        } catch (err) {
            const errorObj = err as { name?: string; message?: string } | null;
            if (errorObj?.name === 'AbortError' || controller.signal.aborted) {
                setDiscoveryError('যাচাই প্রক্রিয়া বাতিল করা হয়েছে।');
            } else {
                setDiscoveryError(errorObj?.message || 'যাচাইকরণের পর সংবাদ উৎস খুঁজে পাওয়া যায়নি।');
            }
        } finally {
            if (discoveryAbortRef.current === controller) {
                discoveryAbortRef.current = null;
                setIsDiscovering(false);
                setDiscoveryStage('');
            }
        }
    };

    const handleSelectDiscoveredFeed = (feedUrl: string) => {
        if (!discoveredDraft) return;
        const selected = (discoveredDraft.availableFeeds || []).find((f) => f.url === feedUrl);
        setDiscoveredDraft((prev) =>
            prev
                ? {
                      ...prev,
                      url: feedUrl,
                      fetchMode: feedUrl ? 'rss' : prev.fetchMode,
                      articleCount: selected ? selected.itemCount : prev.articleCount,
                      sampleHeadlines: selected ? selected.sampleHeadlines : prev.sampleHeadlines
                  }
                : prev
        );
    };

    const handleConfirmAddDraft = () => {
        if (!discoveredDraft) return;
        const trimmedName = discoveredDraft.name.trim();
        if (!trimmedName) {
            setDiscoveryError('উৎসের নাম ফাঁকা রাখা যাবে না।');
            return;
        }

        const normalizedFeed = discoveredDraft.url.trim()
            ? normalizeSourceUrl(discoveredDraft.url.trim())
            : null;
        const normalizedHome = discoveredDraft.homepage.trim()
            ? normalizeSourceUrl(discoveredDraft.homepage.trim())
            : null;

        if (discoveredDraft.url.trim() && !normalizedFeed) {
            setDiscoveryError('RSS ফিডের লিংকটি সঠিক নয়।');
            return;
        }
        if (discoveredDraft.homepage.trim() && !normalizedHome) {
            setDiscoveryError('হোমপেজের লিংকটি সঠিক নয়।');
            return;
        }
        if (!normalizedFeed && !normalizedHome) {
            setDiscoveryError('অন্তত একটি বৈধ ওয়েবসাইট বা RSS লিংক প্রয়োজন।');
            return;
        }

        const sourceToAdd: NewsSource = {
            id: discoveredDraft.id,
            name: trimmedName,
            url: normalizedFeed,
            homepage: normalizedHome || (normalizedFeed ? new URL(normalizedFeed).origin : ''),
            color: discoveredDraft.color || SOURCE_COLOR_PALETTE[0],
            fetchMode: (normalizedFeed ? 'rss' : discoveredDraft.fetchMode || 'scrape') as NewsSource['fetchMode']
        };

        const existing = findDuplicate(currentSources, sourceToAdd);
        if (existing) {
            setDiscoveryError(`"${existing.name}" ইতিমধ্যে যুক্ত আছে।`);
            return;
        }

        commitSettings((prev) => {
            const list = prev.sources && prev.sources.length > 0 ? prev.sources : (DEFAULT_SOURCES as NewsSource[]);
            if (findDuplicate(list, sourceToAdd)) return prev;
            return {
                ...prev,
                sources: [...list, sourceToAdd],
                enabledSources: [...new Set([...(prev.enabledSources || []), sourceToAdd.id])]
            };
        });

        setNewSourceUrl('');
        setDiscoveredDraft(null);
        setDiscoveryError(null);
        setStatusBanner({
            type: 'success',
            message: `সফলভাবে যুক্ত হয়েছে: ${sourceToAdd.name} — খবর লোড করা হচ্ছে...`
        });

        if (typeof onSourcesAdded === 'function') {
            onSourcesAdded([sourceToAdd]);
        }
    };

    const handleQuickAddSource = (presetSource: NewsSource) => {
        const existing = findDuplicate(currentSources, presetSource);
        if (existing) {
            setStatusBanner({
                type: 'info',
                message: `"${existing.name}" ইতিমধ্যে যুক্ত আছে।`
            });
            return;
        }

        const cleanSource: NewsSource = {
            id: presetSource.id,
            name: presetSource.name,
            url: presetSource.url || null,
            homepage: presetSource.homepage || '',
            color: presetSource.color || SOURCE_COLOR_PALETTE[0]
        };

        commitSettings((prev) => {
            const list = prev.sources && prev.sources.length > 0 ? prev.sources : (DEFAULT_SOURCES as NewsSource[]);
            if (findDuplicate(list, cleanSource)) return prev;
            return {
                ...prev,
                sources: [...list, cleanSource],
                enabledSources: [...new Set([...(prev.enabledSources || []), cleanSource.id])]
            };
        });

        setStatusBanner({
            type: 'success',
            message: `"${cleanSource.name}" যুক্ত হয়েছে — খবর লোড করা হচ্ছে...`
        });

        if (typeof onSourcesAdded === 'function') {
            onSourcesAdded([cleanSource]);
        }
    };

    const handleStartEdit = (source: NewsSource) => {
        setEditingSourceId(source.id);
        setEditError(null);
        setEditDraft({
            name: source.name || '',
            url: source.url || '',
            homepage: source.homepage || '',
            color: source.color || SOURCE_COLOR_PALETTE[0]
        });
    };

    const handleCancelEdit = () => {
        setEditingSourceId(null);
        setEditDraft(null);
        setEditError(null);
    };

    const handleSaveEdit = (sourceId: string) => {
        if (!editDraft) return;
        const trimmedName = editDraft.name.trim();
        if (!trimmedName) {
            setEditError('উৎসের নাম ফাঁকা রাখা যাবে না।');
            return;
        }

        const normalizedFeed = editDraft.url.trim() ? normalizeSourceUrl(editDraft.url.trim()) : null;
        const normalizedHome = editDraft.homepage.trim()
            ? normalizeSourceUrl(editDraft.homepage.trim())
            : null;

        if (editDraft.url.trim() && !normalizedFeed) {
            setEditError('RSS ফিডের লিংকটি সঠিক নয়।');
            return;
        }
        if (editDraft.homepage.trim() && !normalizedHome) {
            setEditError('হোমপেজের লিংকটি সঠিক নয়।');
            return;
        }
        if (!normalizedFeed && !normalizedHome) {
            setEditError('অন্তত একটি বৈধ ওয়েবসাইট বা RSS লিংক প্রয়োজন।');
            return;
        }

        let updatedSourceObj: NewsSource | null = null;
        commitSettings((prev) => {
            const list = prev.sources && prev.sources.length > 0 ? prev.sources : (DEFAULT_SOURCES as NewsSource[]);
            const nextSources = list.map((src) => {
                if (src.id !== sourceId) return src;
                updatedSourceObj = {
                    ...src,
                    name: trimmedName,
                    url: normalizedFeed,
                    homepage: normalizedHome || (normalizedFeed ? new URL(normalizedFeed).origin : src.homepage),
                    color: editDraft.color || src.color
                };
                return updatedSourceObj;
            });
            return { ...prev, sources: nextSources };
        });

        setEditingSourceId(null);
        setEditDraft(null);
        setEditError(null);
        setStatusBanner({ type: 'success', message: `"${trimmedName}" আপডেট করা হয়েছে।` });

        if (updatedSourceObj && typeof onSourcesAdded === 'function') {
            onSourcesAdded([updatedSourceObj]);
        }
    };

    const handleTestSource = async (source: NewsSource) => {
        setTestingSourceIds((prev) => new Set(prev).add(source.id));
        try {
            const result = await testSource(source);
            setLiveTestResults((prev) => ({
                ...prev,
                [source.id]: result
            }));
        } catch (err) {
            setLiveTestResults((prev) => ({
                ...prev,
                [source.id]: {
                    ok: false,
                    count: 0,
                    fetchMode: null,
                    sampleHeadlines: [],
                    error: (err as { message?: string } | null)?.message || 'পরীক্ষা ব্যর্থ হয়েছে'
                }
            }));
        } finally {
            setTestingSourceIds((prev) => {
                const next = new Set(prev);
                next.delete(source.id);
                return next;
            });
        }
    };

    const handleVerifySource = async (source: NewsSource) => {
        if (!isTauriDesktop()) return;
        setVerifyingSourceIds((prev) => new Set(prev).add(source.id));
        try {
            const result = await verifyAndTestSource(source);
            setLiveTestResults((prev) => ({
                ...prev,
                [source.id]: result
            }));
            if (result.ok) {
                setStatusBanner({
                    type: 'success',
                    message: `"${source.name}" যাচাই সম্পন্ন হয়েছে (${result.count}টি খবর) — ফিড আপডেট হচ্ছে...`
                });
                if (typeof onSourcesAdded === 'function') {
                    onSourcesAdded([source]);
                }
            }
        } catch (err) {
            setLiveTestResults((prev) => ({
                ...prev,
                [source.id]: {
                    ok: false,
                    count: 0,
                    fetchMode: null,
                    sampleHeadlines: [],
                    error: (err as { message?: string } | null)?.message || 'যাচাইকরণ ব্যর্থ হয়েছে',
                    challengeRequired: true
                }
            }));
        } finally {
            setVerifyingSourceIds((prev) => {
                const next = new Set(prev);
                next.delete(source.id);
                return next;
            });
        }
    };

    const handleDeleteSource = (sourceId: string, sourceName: string) => {
        if (!window.confirm(`আপনি কি নিশ্চিত যে "${sourceName}" মুছে ফেলতে চান?`)) return;

        if (editingSourceId === sourceId) {
            handleCancelEdit();
        }

        commitSettings((prev) => {
            const list = prev.sources && prev.sources.length > 0 ? prev.sources : (DEFAULT_SOURCES as NewsSource[]);
            const newSources = list.filter((s) => s.id !== sourceId);
            const newEnabled = (prev.enabledSources || []).filter((id) => id !== sourceId);
            return {
                ...prev,
                sources: newSources,
                enabledSources: newEnabled
            };
        });
    };

    const handleExportOpml = async () => {
        try {
            const opmlXml = exportSourcesToOpml(currentSources);
            const filename = `banglanews-sources-${new Date().toISOString().slice(0, 10)}.opml`;

            if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
                try {
                    const { save } = await import('@tauri-apps/plugin-dialog');
                    const { writeFile } = await import('@tauri-apps/plugin-fs');
                    const filePath = await save({
                        defaultPath: filename,
                        filters: [{ name: 'OPML Feed List', extensions: ['opml', 'xml'] }]
                    });
                    if (!filePath) return;
                    await writeFile(filePath, new TextEncoder().encode(opmlXml));
                    setStatusBanner({ type: 'success', message: 'OPML ফাইল সফলভাবে এক্সপোর্ট করা হয়েছে।' });
                    return;
                } catch (tauriErr) {
                    console.warn('Tauri OPML save failed, falling back to browser download:', tauriErr);
                }
            }

            const blob = new Blob([opmlXml], { type: 'text/x-opml;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatusBanner({ type: 'success', message: 'OPML ফাইল ডাউনলোড শুরু হয়েছে।' });
        } catch (err) {
            setDiscoveryError('OPML এক্সপোর্ট করতে ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        }
    };

    const handleImportOpml = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            e.target.value = '';
            const { sources: parsed, invalidCount } = parseOpmlSources(String(event.target?.result || ''));
            if (parsed.length === 0) {
                setDiscoveryError('এই OPML ফাইলে কোনো বৈধ সংবাদ উৎস পাওয়া যায়নি।');
                return;
            }

            const added: NewsSource[] = [];
            let skipped = 0;

            for (const cand of parsed) {
                if (findDuplicate(currentSources, cand) || findDuplicate(added, cand)) {
                    skipped++;
                } else {
                    added.push(cand);
                }
            }

            if (added.length === 0) {
                setStatusBanner({
                    type: 'info',
                    message: `ফাইলের সব উৎস (${skipped}টি) ইতিমধ্যেই যুক্ত আছে।`
                });
                return;
            }

            commitSettings((prev) => {
                const list = prev.sources && prev.sources.length > 0 ? prev.sources : (DEFAULT_SOURCES as NewsSource[]);
                const uniqueNew = added.filter((item) => !findDuplicate(list, item));
                return {
                    ...prev,
                    sources: [...list, ...uniqueNew],
                    enabledSources: [
                        ...new Set([...(prev.enabledSources || []), ...uniqueNew.map((s) => s.id)])
                    ]
                };
            });

            const details: string[] = [];
            details.push(`${added.length}টি নতুন উৎস যুক্ত হয়েছে`);
            if (skipped > 0) details.push(`${skipped}টি আগে থেকেই ছিল`);
            if (invalidCount > 0) details.push(`${invalidCount}টি অবৈধ`);
            setStatusBanner({ type: 'success', message: `OPML ইম্পোর্ট সম্পন্ন: ${details.join(', ')}।` });
            setDiscoveryError(null);

            if (typeof onSourcesAdded === 'function') {
                onSourcesAdded(added);
            }
        };
        reader.readAsText(file);
    };

    const handleClearCache = async () => {
        try {
            await clearNewsCache();
            alert('সংরক্ষিত সংবাদ ক্যাশ সফলভাবে মুছে ফেলা হয়েছে');
        } catch (err) {
            alert('ক্যাশ মুছতে ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        }
    };

    const handleClearDerivedCaches = async () => {
        try {
            await Promise.all([clearImageCache(), clearSummaryCache()]);
            alert('ছবি ও সারসংক্ষেপ ক্যাশ সফলভাবে মুছে ফেলা হয়েছে');
        } catch (err) {
            alert('ছবি ও সারসংক্ষেপ ক্যাশ মুছতে ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        }
    };

    const handleClearHistory = async () => {
        try {
            if (typeof onClearHistory === 'function') {
                await onClearHistory();
            } else {
                await clearReadingHistoryAsync();
            }
            alert('পঠিত ইতিহাস সফলভাবে মুছে ফেলা হয়েছে');
        } catch (err) {
            alert('পঠিত ইতিহাস মুছতে ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        }
    };

    const handleExportBackup = async () => {
        try {
            const { serialized, byteSize, isLarge } = await createBackupPayload({ settings });
            if (isLarge) {
                const sizeMb = (byteSize / (1024 * 1024)).toFixed(2);
                const proceed = window.confirm(
                    `অফলাইন আর্টিকেলসহ এই ব্যাকআপ ফাইলটি বড় (${sizeMb} MB)। রিমোট ছবিগুলোর জন্য নেটওয়ার্ক সংযোগ প্রয়োজন হবে। আপনি কি এক্সপোর্ট চালিয়ে যেতে চান?`
                );
                if (!proceed) return;
            }

            const filename = `banglanews-backup-${new Date().toISOString().slice(0, 10)}.json`;

            if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
                try {
                    const { save } = await import('@tauri-apps/plugin-dialog');
                    const { writeFile } = await import('@tauri-apps/plugin-fs');
                    const filePath = await save({
                        defaultPath: filename,
                        filters: [{ name: 'JSON Backup', extensions: ['json'] }]
                    });
                    if (!filePath) return;
                    const encoded = new TextEncoder().encode(serialized);
                    await writeFile(filePath, encoded);
                    alert('ব্যাকআপ সফলভাবে সংরক্ষণ করা হয়েছে।');
                    return;
                } catch (tauriErr) {
                    console.warn('Tauri backup save failed, falling back to browser download:', tauriErr);
                }
            }

            const dataBlob = new Blob([serialized], { type: 'application/json' });
            const url = URL.createObjectURL(dataBlob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            alert('ব্যাকআপ তৈরি করতে ব্যর্থ হয়েছে: ' + ((err as { message?: string } | null)?.message || 'অজানা ত্রুটি'));
        }
    };

    const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (file.size >= LARGE_BACKUP_THRESHOLD_BYTES) {
            const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
            const proceed = window.confirm(
                `এই ব্যাকআপ ফাইলটি বড় (${sizeMb} MB) এবং এতে অফলাইন আর্টিকেল থাকতে পারে। আপনি কি ইম্পোর্ট চালিয়ে যেতে চান?`
            );
            if (!proceed) {
                e.target.value = '';
                return;
            }
        }

        const reader = new FileReader();
        reader.onload = async (event) => {
            const result = await restoreBackupAtomically(String(event.target?.result || ''));
            e.target.value = '';

            if (!result.ok) {
                alert('ফাইল ইম্পোর্ট করতে ব্যর্থ হয়েছে: ' + result.error);
                return;
            }

            if (result.settings) {
                setSettings(result.settings);
                if (onSettingsChange) onSettingsChange(result.settings);
            }

            if (result.isLegacySettingsOnly) {
                alert('সেটিংস সফলভাবে আমদানি করা হয়েছে');
            } else {
                alert('ব্যাকআপ সফলভাবে রিস্টোর করা হয়েছে। অ্যাপ রিলোড হচ্ছে...');
                window.location.reload();
            }
        };
        reader.readAsText(file);
    };

    const handleResetSettings = () => {
        const resetState: AppSettings = {
            ...DEFAULT_SETTINGS,
            sources: DEFAULT_SOURCES as NewsSource[],
            enabledSources: (DEFAULT_SOURCES as NewsSource[]).map((s) => s.id)
        };
        setSettings(resetState);
        if (onSettingsChange) {
            onSettingsChange(resetState);
        }
        setShowResetConfirm(false);
        alert('সেটিংস রিসেট করা হয়েছে');
    };

    if (!isOpen) return null;

    const totalDirectoryCount = availablePopularSources.length + deletedDefaultSources.length;

    return (
        <div className="settings-overlay" onClick={onClose}>
            <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
                <div className="settings-header">
                    <h2>সেটিংস</h2>
                    <button className="close-btn" onClick={onClose} aria-label="Close">
                        <X size={24} />
                    </button>
                </div>

                <div className="settings-tabs">
                    <button
                        className={`tab-btn ${activeTab === 'sources' ? 'active' : ''}`}
                        onClick={() => handleTabChange('sources')}
                    >
                        সংবাদ উৎস
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'appearance' ? 'active' : ''}`}
                        onClick={() => handleTabChange('appearance')}
                    >
                        চেহারা
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'behavior' ? 'active' : ''}`}
                        onClick={() => handleTabChange('behavior')}
                    >
                        আচরণ
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'local-ai' ? 'active' : ''}`}
                        onClick={() => handleTabChange('local-ai')}
                    >
                        লোকাল AI
                    </button>
                    <button
                        className={`tab-btn ${activeTab === 'data' ? 'active' : ''}`}
                        onClick={() => handleTabChange('data')}
                    >
                        ডেটা
                    </button>
                </div>

                <div className="settings-content">
                    {activeTab === 'sources' && (
                        <div className="settings-section">
                            {statusBanner && (
                                <div className={`status-banner ${statusBanner.type}`}>
                                    <CheckCircle2 size={16} />
                                    <span>{statusBanner.message}</span>
                                    <button
                                        type="button"
                                        className="banner-close"
                                        onClick={() => setStatusBanner(null)}
                                        aria-label="বন্ধ করুন"
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            )}

                            {/* Add Source Form */}
                            <div className="add-source-box">
                                <h4>নতুন সংবাদ উৎস যোগ করুন</h4>
                                <form onSubmit={handleDiscoverSource} className="source-input-group">
                                    <input
                                        type="text"
                                        placeholder="ওয়েবসাইট বা সরাসরি RSS লিংক (যেমন: kalerkantho.com)"
                                        value={newSourceUrl}
                                        onChange={(e) => {
                                            setNewSourceUrl(e.target.value);
                                            if (discoveryError) setDiscoveryError(null);
                                        }}
                                        disabled={isDiscovering}
                                    />
                                    {isDiscovering ? (
                                        <button
                                            type="button"
                                            className="cancel-discover-btn"
                                            onClick={handleCancelDiscovery}
                                        >
                                            <X size={16} />
                                            বাতিল
                                        </button>
                                    ) : (
                                        <button
                                            type="submit"
                                            className="add-btn"
                                            disabled={!newSourceUrl.trim()}
                                        >
                                            <Search size={16} />
                                            যাচাই করুন
                                        </button>
                                    )}
                                </form>

                                {isDiscovering && (
                                    <div className="discovery-progress">
                                        <span className="infinite-spin">↻</span>
                                        <span>{discoveryStage || 'খোঁজা হচ্ছে...'}</span>
                                    </div>
                                )}

                                {discoveryError && (
                                    <div className="error-msg discovery-error-row">
                                        <div className="discovery-error-text">
                                            <AlertCircle size={14} />
                                            <span>{discoveryError}</span>
                                        </div>
                                        {isTauriDesktop() && newSourceUrl.trim() && !isDiscovering && (
                                            <button
                                                type="button"
                                                className="verify-source-inline-btn"
                                                onClick={handleVerifyAndDiscoverSource}
                                            >
                                                <ShieldCheck size={14} />
                                                <span>Cloudflare যাচাই করে যুক্ত করুন</span>
                                            </button>
                                        )}
                                    </div>
                                )}

                                {/* Discovery Preview & Edit Card */}
                                {discoveredDraft && (
                                    <div className="discovery-preview-card">
                                        <div className="preview-header">
                                            <div className="preview-title-row">
                                                <CheckCircle2 size={16} className="preview-ok-icon" />
                                                <strong>উৎস পাওয়া গেছে — যোগ করার আগে সম্পাদনা করুন</strong>
                                            </div>
                                            <div className="preview-badges">
                                                {(() => {
                                                    const modeMeta = getFetchModeMeta(discoveredDraft);
                                                    return (
                                                        <span className={`badge ${modeMeta.className}`} title={modeMeta.title}>
                                                            {modeMeta.icon === 'rss' && <Rss size={12} />}
                                                            {modeMeta.icon === 'web' && <Globe size={12} />}
                                                            {modeMeta.icon === 'news' && <Newspaper size={12} />}
                                                            {modeMeta.label}
                                                        </span>
                                                    );
                                                })()}
                                                <span className="badge count-badge">
                                                    {discoveredDraft.articleCount}টি খবর
                                                </span>
                                            </div>
                                        </div>

                                        <div className="preview-fields">
                                            <div className="preview-field">
                                                <label>উৎসের নাম</label>
                                                <input
                                                    type="text"
                                                    value={discoveredDraft.name}
                                                    onChange={(e) =>
                                                        setDiscoveredDraft((prev) =>
                                                            prev ? { ...prev, name: e.target.value } : prev
                                                        )
                                                    }
                                                />
                                            </div>

                                            <div className="preview-field">
                                                <label>ব্যাজ রং</label>
                                                <div className="color-picker-row">
                                                    {SOURCE_COLOR_PALETTE.map((swatch) => (
                                                        <button
                                                            key={swatch}
                                                            type="button"
                                                            className={`color-swatch ${discoveredDraft.color === swatch ? 'selected' : ''}`}
                                                            style={{ backgroundColor: swatch }}
                                                            onClick={() =>
                                                                setDiscoveredDraft((prev) =>
                                                                    prev ? { ...prev, color: swatch } : prev
                                                                )
                                                            }
                                                            aria-label={`Color ${swatch}`}
                                                        />
                                                    ))}
                                                    <input
                                                        type="color"
                                                        className="color-native-input"
                                                        value={discoveredDraft.color}
                                                        onChange={(e) =>
                                                            setDiscoveredDraft((prev) =>
                                                                prev ? { ...prev, color: e.target.value } : prev
                                                            )
                                                        }
                                                        title="নিজস্ব রং বাছুন"
                                                    />
                                                </div>
                                            </div>

                                            {discoveredDraft.availableFeeds && discoveredDraft.availableFeeds.length > 1 && (
                                                <div className="preview-field">
                                                    <label>RSS ফিড নির্বাচন করুন ({discoveredDraft.availableFeeds.length}টি পাওয়া গেছে)</label>
                                                    <select
                                                        className="select"
                                                        value={discoveredDraft.url}
                                                        onChange={(e) => handleSelectDiscoveredFeed(e.target.value)}
                                                    >
                                                        {discoveredDraft.availableFeeds.map((feed) => (
                                                            <option key={feed.url} value={feed.url}>
                                                                {feed.title} ({feed.itemCount}টি খবর)
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>
                                            )}

                                            <div className="preview-field-row">
                                                <div className="preview-field">
                                                    <label>RSS লিংক (ঐচ্ছিক)</label>
                                                    <input
                                                        type="text"
                                                        value={discoveredDraft.url}
                                                        placeholder="https://example.com/rss.xml"
                                                        onChange={(e) =>
                                                            setDiscoveredDraft((prev) =>
                                                                prev ? { ...prev, url: e.target.value } : prev
                                                            )
                                                        }
                                                    />
                                                </div>
                                                <div className="preview-field">
                                                    <label>হোমপেজ</label>
                                                    <input
                                                        type="text"
                                                        value={discoveredDraft.homepage}
                                                        placeholder="https://example.com"
                                                        onChange={(e) =>
                                                            setDiscoveredDraft((prev) =>
                                                                prev ? { ...prev, homepage: e.target.value } : prev
                                                            )
                                                        }
                                                    />
                                                </div>
                                            </div>
                                        </div>

                                        {discoveredDraft.sampleHeadlines && discoveredDraft.sampleHeadlines.length > 0 && (
                                            <div className="preview-samples">
                                                <span className="samples-label">নমুনা শিরোনাম:</span>
                                                <ul>
                                                    {discoveredDraft.sampleHeadlines.map((headline, idx) => (
                                                        <li key={idx}>{headline}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        <div className="preview-actions">
                                            <button
                                                type="button"
                                                className="add-btn"
                                                onClick={handleConfirmAddDraft}
                                            >
                                                <Check size={16} />
                                                উৎস যোগ করুন
                                            </button>
                                            <button
                                                type="button"
                                                className="action-btn"
                                                onClick={() => setDiscoveredDraft(null)}
                                            >
                                                বাতিল
                                            </button>
                                        </div>
                                    </div>
                                )}

                                <p className="help-text">
                                    ওয়েবসাইট বা সরাসরি RSS/Atom লিংক দিন — অ্যাপ ফিড যাচাই করে নমুনা শিরোনাম দেখাবে। Cloudflare ব্লকড সাইটের জন্য Google News ফিড স্বয়ংক্রিয়ভাবে কাজ করবে।
                                </p>
                            </div>

                            {/* Curated Bangla News Directory & Restore Deleted Defaults */}
                            <div className="directory-box">
                                <button
                                    type="button"
                                    className="directory-toggle-btn"
                                    onClick={() => setShowDirectory((prev) => !prev)}
                                >
                                    <span className="directory-toggle-left">
                                        <Sparkles size={16} />
                                        <span>জনপ্রিয় বাংলা সংবাদ উৎস ও রিস্টোর</span>
                                        {totalDirectoryCount > 0 && (
                                            <span className="directory-count-pill">{totalDirectoryCount}</span>
                                        )}
                                    </span>
                                    {showDirectory ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                                </button>

                                {showDirectory && (
                                    <div className="directory-body">
                                        {deletedDefaultSources.length > 0 && (
                                            <div className="directory-subsection">
                                                <div className="directory-subtitle">মুছে ফেলা ডিফল্ট উৎস পুনরুদ্ধার করুন</div>
                                                <div className="directory-grid">
                                                    {deletedDefaultSources.map((src) => (
                                                        <div key={src.id} className="directory-item">
                                                            <span
                                                                className="source-color"
                                                                style={{ backgroundColor: src.color }}
                                                            />
                                                            <div className="directory-item-info">
                                                                <span className="directory-item-name">{src.name}</span>
                                                                <span className="source-domain">{getSourceHostname(src)}</span>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                className="quick-add-btn restore"
                                                                onClick={() => handleQuickAddSource(src)}
                                                            >
                                                                <RotateCcw size={13} />
                                                                পুনরুদ্ধার
                                                            </button>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        <div className="directory-subsection">
                                            <div className="directory-search-wrap">
                                                <Search size={14} />
                                                <input
                                                    type="text"
                                                    placeholder="জনপ্রিয় বাংলা পোর্টাল খুঁজুন..."
                                                    value={directoryQuery}
                                                    onChange={(e) => setDirectoryQuery(e.target.value)}
                                                />
                                            </div>

                                            {availablePopularSources.length > 0 ? (
                                                <div className="directory-grid">
                                                    {availablePopularSources.map((src) => (
                                                        <div key={src.id} className="directory-item">
                                                            <span
                                                                className="source-color"
                                                                style={{ backgroundColor: src.color }}
                                                            />
                                                            <div className="directory-item-info">
                                                                <span className="directory-item-name">{src.name}</span>
                                                                <span className="source-domain">{getSourceHostname(src)}</span>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                className="quick-add-btn"
                                                                onClick={() => handleQuickAddSource(src)}
                                                            >
                                                                <Plus size={13} />
                                                                যোগ করুন
                                                            </button>
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <p className="help-text directory-empty">
                                                    {directoryQuery.trim()
                                                        ? 'খোঁজার সাথে মিলে এমন কোনো নতুন পোর্টাল পাওয়া যায়নি।'
                                                        : 'সব জনপ্রিয় বাংলা পোর্টাল ইতিমধ্যেই যুক্ত করা হয়েছে!'}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <hr className="divider" />

                            <div className="section-header">
                                <h3>সক্রিয় সংবাদ উৎস ({currentSources.length})</h3>
                                <div className="source-actions">
                                    <button className="text-btn" onClick={selectAllSources}>সব নির্বাচন করুন</button>
                                    <button className="text-btn" onClick={deselectAllSources}>সব বাতিল করুন</button>
                                    <button
                                        type="button"
                                        className="text-btn opml-btn"
                                        onClick={handleExportOpml}
                                        title="OPML হিসেবে উৎস তালিকা এক্সপোর্ট করুন"
                                    >
                                        <FileCode2 size={14} />
                                        OPML এক্সপোর্ট
                                    </button>
                                    <label
                                        className="text-btn opml-btn"
                                        title="OPML ফাইল থেকে একাধিক RSS উৎস ইম্পোর্ট করুন"
                                    >
                                        <Upload size={14} />
                                        OPML ইম্পোর্ট
                                        <input
                                            type="file"
                                            accept=".opml,.xml"
                                            onChange={handleImportOpml}
                                            style={{ display: 'none' }}
                                        />
                                    </label>
                                </div>
                            </div>

                            <div className="sources-list">
                                {currentSources.map((source) => {
                                    const isEnabled = (settings.enabledSources || []).includes(source.id);
                                    const isEditing = editingSourceId === source.id;
                                    const isTesting = testingSourceIds.has(source.id);
                                    const isVerifying = verifyingSourceIds.has(source.id);
                                    const liveResult = liveTestResults[source.id];
                                    const refreshStatus = statusBySourceId[source.id];
                                    const effectiveStatus = liveResult || refreshStatus;
                                    const modeMeta = getFetchModeMeta(
                                        liveResult?.fetchMode
                                            ? { ...source, fetchMode: liveResult.fetchMode }
                                            : source
                                    );

                                    return (
                                        <div
                                            key={source.id}
                                            className={`source-row-wrapper ${isEnabled ? 'enabled' : ''}`}
                                        >
                                            <div className="source-row-main">
                                                <label className="source-toggle">
                                                    <input
                                                        type="checkbox"
                                                        checked={isEnabled}
                                                        onChange={() => toggleSource(source.id)}
                                                    />
                                                    <span
                                                        className="source-color"
                                                        style={{ backgroundColor: source.color || '#ccc' }}
                                                    />
                                                    <div className="source-info">
                                                        <div className="source-name-line">
                                                            <span className="source-name">{source.name}</span>
                                                            {effectiveStatus && (
                                                                <span
                                                                    className={`health-pill ${effectiveStatus.ok ? 'ok' : 'fail'}`}
                                                                    title={
                                                                        effectiveStatus.ok
                                                                            ? `${effectiveStatus.count}টি খবর সচল আছে`
                                                                            : effectiveStatus.error || 'সর্বশেষ রিফ্রেশে ব্যর্থ'
                                                                    }
                                                                >
                                                                    <span className="health-dot" />
                                                                    {effectiveStatus.ok
                                                                        ? `${effectiveStatus.count}টি`
                                                                        : 'ত্রুটি'}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <span className="source-domain">
                                                            {getSourceHostname(source)}
                                                        </span>
                                                    </div>
                                                </label>

                                                <div className="source-row-actions">
                                                    <span
                                                        className={`badge ${modeMeta.className}`}
                                                        title={modeMeta.title}
                                                    >
                                                        {modeMeta.icon === 'rss' && <Rss size={12} />}
                                                        {modeMeta.icon === 'web' && <Globe size={12} />}
                                                        {modeMeta.icon === 'news' && <Newspaper size={12} />}
                                                        {modeMeta.label}
                                                    </span>

                                                    {isTauriDesktop() && (!effectiveStatus?.ok || liveResult?.challengeRequired) && (
                                                        <button
                                                            type="button"
                                                            className="icon-btn verify-btn"
                                                            disabled={isVerifying || isTesting}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleVerifySource(source);
                                                            }}
                                                            title="Cloudflare যাচাই করে লোড করুন"
                                                            aria-label={`${source.name} যাচাই করুন`}
                                                        >
                                                            {isVerifying ? (
                                                                <span className="infinite-spin">↻</span>
                                                            ) : (
                                                                <ShieldCheck size={15} />
                                                            )}
                                                        </button>
                                                    )}

                                                    <button
                                                        type="button"
                                                        className="icon-btn test-btn"
                                                        disabled={isTesting}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleTestSource(source);
                                                        }}
                                                        title="উৎস পরীক্ষা করুন"
                                                        aria-label={`${source.name} পরীক্ষা করুন`}
                                                    >
                                                        {isTesting ? (
                                                            <span className="infinite-spin">↻</span>
                                                        ) : (
                                                            <Activity size={15} />
                                                        )}
                                                    </button>

                                                    <button
                                                        type="button"
                                                        className="icon-btn edit-btn"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            if (isEditing) {
                                                                handleCancelEdit();
                                                            } else {
                                                                handleStartEdit(source);
                                                            }
                                                        }}
                                                        title="সম্পাদনা করুন"
                                                        aria-label={`${source.name} সম্পাদনা করুন`}
                                                    >
                                                        <Pencil size={15} />
                                                    </button>

                                                    <button
                                                        type="button"
                                                        className="icon-btn delete-btn"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleDeleteSource(source.id, source.name);
                                                        }}
                                                        title="মুছে ফেলুন"
                                                        aria-label={`${source.name} মুছে ফেলুন`}
                                                    >
                                                        <Trash2 size={15} />
                                                    </button>
                                                </div>
                                            </div>

                                            {liveResult && !isEditing && (
                                                <div className={`source-test-result ${liveResult.ok ? 'ok' : 'fail'}`}>
                                                    {liveResult.ok ? (
                                                        <span>
                                                            ✓ পরীক্ষা সফল: {liveResult.count}টি খবর পাওয়া গেছে ({liveResult.fetchMode === 'rss' ? 'RSS' : liveResult.fetchMode === 'google-news' ? 'Google News' : 'Web'})
                                                        </span>
                                                    ) : (
                                                        <div className="source-test-fail-row">
                                                            <span>✕ {liveResult.error || 'কোনো খবর পাওয়া যায়নি'}</span>
                                                            {isTauriDesktop() && (
                                                                <button
                                                                    type="button"
                                                                    className="verify-source-inline-btn compact"
                                                                    disabled={isVerifying}
                                                                    onClick={() => handleVerifySource(source)}
                                                                >
                                                                    <ShieldCheck size={13} />
                                                                    <span>
                                                                        {isVerifying
                                                                            ? 'যাচাই হচ্ছে...'
                                                                            : 'Cloudflare যাচাই করুন'}
                                                                    </span>
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {isEditing && editDraft && (
                                                <div className="source-edit-form">
                                                    <div className="preview-field-row">
                                                        <div className="preview-field">
                                                            <label>নাম</label>
                                                            <input
                                                                type="text"
                                                                value={editDraft.name}
                                                                onChange={(e) =>
                                                                    setEditDraft((prev) =>
                                                                        prev ? { ...prev, name: e.target.value } : prev
                                                                    )
                                                                }
                                                            />
                                                        </div>
                                                        <div className="preview-field">
                                                            <label>রং</label>
                                                            <div className="color-picker-row compact">
                                                                {SOURCE_COLOR_PALETTE.slice(0, 6).map((swatch) => (
                                                                    <button
                                                                        key={swatch}
                                                                        type="button"
                                                                        className={`color-swatch ${editDraft.color === swatch ? 'selected' : ''}`}
                                                                        style={{ backgroundColor: swatch }}
                                                                        onClick={() =>
                                                                            setEditDraft((prev) =>
                                                                                prev ? { ...prev, color: swatch } : prev
                                                                            )
                                                                        }
                                                                    />
                                                                ))}
                                                                <input
                                                                    type="color"
                                                                    className="color-native-input"
                                                                    value={editDraft.color}
                                                                    onChange={(e) =>
                                                                        setEditDraft((prev) =>
                                                                            prev ? { ...prev, color: e.target.value } : prev
                                                                        )
                                                                    }
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <div className="preview-field-row">
                                                        <div className="preview-field">
                                                            <label>RSS ফিড লিংক</label>
                                                            <input
                                                                type="text"
                                                                value={editDraft.url}
                                                                placeholder="https://example.com/rss.xml"
                                                                onChange={(e) =>
                                                                    setEditDraft((prev) =>
                                                                        prev ? { ...prev, url: e.target.value } : prev
                                                                    )
                                                                }
                                                            />
                                                        </div>
                                                        <div className="preview-field">
                                                            <label>হোমপেজ</label>
                                                            <input
                                                                type="text"
                                                                value={editDraft.homepage}
                                                                placeholder="https://example.com"
                                                                onChange={(e) =>
                                                                    setEditDraft((prev) =>
                                                                        prev ? { ...prev, homepage: e.target.value } : prev
                                                                    )
                                                                }
                                                            />
                                                        </div>
                                                    </div>

                                                    {editError && (
                                                        <div className="error-msg">
                                                            <AlertCircle size={14} />
                                                            <span>{editError}</span>
                                                        </div>
                                                    )}

                                                    <div className="preview-actions">
                                                        <button
                                                            type="button"
                                                            className="add-btn"
                                                            onClick={() => handleSaveEdit(source.id)}
                                                        >
                                                            <Check size={15} />
                                                            সংরক্ষণ করুন
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="action-btn"
                                                            onClick={handleCancelEdit}
                                                        >
                                                            বাতিল
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            {(settings.enabledSources || []).length === 0 && (
                                <div className="warning-box">
                                    <AlertCircle size={18} />
                                    <span>অন্তত একটি সংবাদ উৎস নির্বাচন করুন</span>
                                </div>
                            )}
                        </div>
                    )}

                    {activeTab === 'appearance' && (
                        <div className="settings-section">
                            <div className="setting-item">
                                <label>ভাষা / Language</label>
                                <LanguageSwitcher />
                            </div>

                            <div className="setting-item">
                                <label>থিম</label>
                                <div className="radio-group">
                                    <label>
                                        <input
                                            type="radio"
                                            name="theme"
                                            checked={settings.theme === 'light'}
                                            onChange={() => updateSetting('theme', 'light')}
                                        />
                                        <span>হালকা</span>
                                    </label>
                                    <label>
                                        <input
                                            type="radio"
                                            name="theme"
                                            checked={settings.theme === 'dark'}
                                            onChange={() => updateSetting('theme', 'dark')}
                                        />
                                        <span>অন্ধকার</span>
                                    </label>
                                </div>
                            </div>

                            <div className="setting-item">
                                <label>ফন্ট ফ্যামিলি</label>
                                <select
                                    value={settings.fontFamily || 'Inter'}
                                    onChange={(e) => updateSetting('fontFamily', e.target.value)}
                                    className="select"
                                >
                                    <option value="Inter">Default (Inter)</option>
                                    <option value="'Hind Siliguri', sans-serif">Hind Siliguri (Modern sans)</option>
                                    <option value="'Noto Serif Bengali', serif">Noto Serif Bengali (Classic serif)</option>
                                </select>
                            </div>

                            <div className="setting-item">
                                <label>ফন্ট সাইজ: {settings.fontSize}px</label>
                                <input
                                    type="range"
                                    min="14"
                                    max="22"
                                    value={settings.fontSize}
                                    onChange={(e) => updateSetting('fontSize', parseInt(e.target.value))}
                                    className="slider"
                                />
                            </div>

                            <div className="setting-item">
                                <label>ভিউ ডেনসিটি</label>
                                <div className="radio-group">
                                    <label>
                                        <input
                                            type="radio"
                                            name="density"
                                            checked={settings.viewDensity === 'compact'}
                                            onChange={() => updateSetting('viewDensity', 'compact')}
                                        />
                                        <span>কমপ্যাক্ট</span>
                                    </label>
                                    <label>
                                        <input
                                            type="radio"
                                            name="density"
                                            checked={settings.viewDensity === 'comfortable'}
                                            onChange={() => updateSetting('viewDensity', 'comfortable')}
                                        />
                                        <span>আরামদায়ক</span>
                                    </label>
                                    <label>
                                        <input
                                            type="radio"
                                            name="density"
                                            checked={settings.viewDensity === 'spacious'}
                                            onChange={() => updateSetting('viewDensity', 'spacious')}
                                        />
                                        <span>প্রশস্ত</span>
                                    </label>
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'behavior' && (
                        <div className="settings-section">
                            <div className="setting-item">
                                <label className="toggle-label">
                                    <span>স্বয়ংক্রিয় রিফ্রেশ</span>
                                    <input
                                        type="checkbox"
                                        className="toggle"
                                        checked={settings.autoRefresh}
                                        onChange={(e) => updateSetting('autoRefresh', e.target.checked)}
                                    />
                                </label>
                            </div>

                            {settings.autoRefresh && (
                                <div className="setting-item">
                                    <label>রিফ্রেশ ইন্টারভাল: {(settings.refreshInterval ?? 300000) / 60000} মিনিট</label>
                                    <input
                                        type="range"
                                        min="60000"
                                        max="600000"
                                        step="60000"
                                        value={settings.refreshInterval ?? 300000}
                                        onChange={(e) => updateSetting('refreshInterval', parseInt(e.target.value))}
                                        className="slider"
                                    />
                                </div>
                            )}

                            <div className="setting-item">
                                <label>প্রতি পেজে আইটেম: {settings.itemsPerPage}</label>
                                <input
                                    type="range"
                                    min="10"
                                    max="50"
                                    step="5"
                                    value={settings.itemsPerPage}
                                    onChange={(e) => updateSetting('itemsPerPage', parseInt(e.target.value))}
                                    className="slider"
                                />
                            </div>

                            <div className="setting-item">
                                <label>ডিফল্ট ক্যাটাগরি</label>
                                <select
                                    value={normalizeCategoryId(settings.defaultCategory)}
                                    onChange={(e) => updateSetting('defaultCategory', e.target.value)}
                                    className="select"
                                >
                                    {DEFAULT_CATEGORY_OPTIONS.map(({ id, label }) => (
                                        <option key={id} value={id}>{label}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="setting-item">
                                <label className="toggle-label">
                                    <span>পঠিত নিবন্ধ ট্র্যাক করুন</span>
                                    <input
                                        type="checkbox"
                                        className="toggle"
                                        checked={settings.trackReadArticles}
                                        onChange={(e) => updateSetting('trackReadArticles', e.target.checked)}
                                    />
                                </label>
                            </div>

                            <div className="setting-item">
                                <label className="toggle-label">
                                    <span>খবর গ্রুপিং (Story Clustering)</span>
                                    <input
                                        type="checkbox"
                                        className="toggle"
                                        checked={settings.enableClustering}
                                        onChange={(e) => updateSetting('enableClustering', e.target.checked)}
                                    />
                                </label>
                                <p className="help-text">একই বিষয়ের বিভিন্ন খবরাখবর একত্রে দেখান</p>
                            </div>

                            <div className="setting-item">
                                <label className="toggle-label" title="একই খবর একাধিক সংবাদমাধ্যম কাভার করলে উৎস সংখ্যা দেখায়">
                                    <span>একাধিক উৎস কাভারেজ নির্দেশক</span>
                                    <input
                                        type="checkbox"
                                        className="toggle"
                                        checked={settings.showSourceReliability}
                                        onChange={(e) => updateSetting('showSourceReliability', e.target.checked)}
                                    />
                                </label>
                                <p className="help-text">খবরের উৎস এবং কাভারেজ সংক্রান্ত তথ্য দেখান</p>
                            </div>

                            <div className="setting-item">
                                <label htmlFor="custom-proxy-url">কাস্টম CORS প্রক্সি URL (ব্রাউজার মোড — ঐচ্ছিক)</label>
                                <input
                                    id="custom-proxy-url"
                                    type="url"
                                    className="select-input"
                                    placeholder="https://my-proxy.workers.dev/?url="
                                    value={settings.customProxyUrl || ''}
                                    onChange={(e) => updateSetting('customProxyUrl', e.target.value)}
                                />
                                <p className="help-text">
                                    নিজস্ব Cloudflare Worker বা প্রক্সি দিলে ব্রাউজারে দ্রুত ও নির্ভুলভাবে খবর লোড হবে। ফাঁকা রাখলে ডিফল্ট প্রক্সি ব্যবহৃত হবে।
                                </p>
                            </div>
                        </div>
                    )}

                    {activeTab === 'data' && (
                        <div className="settings-section">
                            <div className="setting-item">
                                <label htmlFor="news-retention-days-slider">
                                    সংবাদ সংগ্রহ ও ডেটাবেস সংরক্ষণ: {normalizeNewsRetentionDays(settings.newsRetentionDays)} দিন
                                </label>
                                <input
                                    id="news-retention-days-slider"
                                    type="range"
                                    min={MIN_NEWS_RETENTION_DAYS}
                                    max={MAX_NEWS_RETENTION_DAYS}
                                    step={1}
                                    value={normalizeNewsRetentionDays(settings.newsRetentionDays)}
                                    onChange={(e) =>
                                        updateSetting(
                                            'newsRetentionDays',
                                            normalizeNewsRetentionDays(parseInt(e.target.value, 10))
                                        )
                                    }
                                    className="slider"
                                    aria-label="সংবাদ সংগ্রহ ও সংরক্ষণের দিন"
                                />
                                <div className="retention-presets" role="group" aria-label="সংরক্ষণের দিন নির্বাচন">
                                    {RETENTION_DAY_PRESETS.map((days) => {
                                        const isSelected = normalizeNewsRetentionDays(settings.newsRetentionDays) === days;
                                        return (
                                            <button
                                                key={days}
                                                type="button"
                                                className={`retention-preset-btn ${isSelected ? 'active' : ''}`}
                                                onClick={() => updateSetting('newsRetentionDays', days)}
                                            >
                                                {days} দিন
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="help-text">
                                    সর্বোচ্চ {normalizeNewsRetentionDays(settings.newsRetentionDays)} দিনের পুরনো সংবাদ সংগ্রহ ও ডেটাবেসে সংরক্ষণ করা হবে। এর চেয়ে পুরনো সংবাদ ডেটাবেস ও ক্যাশ থেকে স্বয়ংক্রিয়ভাবে মুছে যাবে।
                                </p>
                            </div>

                            <div className="setting-item">
                                <h4>ক্যাশ ম্যানেজমেন্ট</h4>
                                <div className="button-group">
                                    <button className="action-btn danger" onClick={handleClearCache}>
                                        <Trash2 size={18} />
                                        সংবাদ ক্যাশ মুছে ফেলুন
                                    </button>
                                    <button className="action-btn danger" onClick={handleClearDerivedCaches}>
                                        <Trash2 size={18} />
                                        ছবি ও সারসংক্ষেপ ক্যাশ মুছে ফেলুন
                                    </button>
                                </div>
                                <p className="help-text">ক্যাশ মুছলে আপনার বুকমার্ক, পঠিত ইতিহাস বা অফলাইন আর্টিকেল মুছে যাবে না</p>
                            </div>

                            <div className="setting-item">
                                <h4>পঠিত ইতিহাস</h4>
                                <button className="action-btn danger" onClick={handleClearHistory}>
                                    <Trash2 size={18} />
                                    ইতিহাস মুছে ফেলুন
                                </button>
                                <p className="help-text">পঠিত নিবন্ধের রেকর্ড মুছে ফেলুন</p>
                            </div>

                            <div className="setting-item">
                                <h4>ডেটা ব্যাকআপ ও রিস্টোর</h4>
                                <div className="button-group">
                                    <button className="action-btn" onClick={handleExportBackup}>
                                        <Download size={18} />
                                        ব্যাকআপ নিন
                                    </button>
                                    <label className="action-btn">
                                        <Upload size={18} />
                                        রিস্টোর করুন
                                        <input
                                            type="file"
                                            accept=".json"
                                            onChange={handleImportBackup}
                                            style={{ display: 'none' }}
                                        />
                                    </label>
                                </div>
                                <p className="help-text">আপনার সেটিংস, বুকমার্ক এবং পঠিত ইতিহাস সংরক্ষণ করুন</p>
                            </div>

                            <div className="setting-item">
                                <h4>পারফরম্যান্স মনিটরিং</h4>
                                <PerformanceDashboard />
                            </div>

                            <div className="setting-item">
                                <h4>ডায়াগনস্টিক লগ</h4>
                                <button className="action-btn" onClick={() => exportLogs()}>
                                    <Download size={18} />
                                    লগ এক্সপোর্ট করুন (JSON)
                                </button>
                                <p className="help-text">সমস্যা নির্ণয়ের জন্য কাঠামোবদ্ধ অ্যাপ্লিকেশন লগ ডাউনলোড করুন</p>
                            </div>

                            <div className="setting-item">
                                <h4>রিসেট করুন</h4>
                                {!showResetConfirm ? (
                                    <button className="action-btn danger" onClick={() => setShowResetConfirm(true)}>
                                        <RotateCcw size={18} />
                                        ডিফল্টে রিসেট করুন
                                    </button>
                                ) : (
                                    <div className="confirm-box">
                                        <p>আপনি কি নিশ্চিত? সমস্ত সেটিংস ডিফল্টে ফিরে যাবে।</p>
                                        <div className="button-group">
                                            <button className="action-btn danger" onClick={handleResetSettings}>হ্যাঁ, রিসেট করুন</button>
                                            <button className="action-btn" onClick={() => setShowResetConfirm(false)}>বাতিল</button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {activeTab === 'local-ai' && <LocalAiSettingsPanel />}
                </div>

                <div className="settings-footer">
                    <div className="settings-version-info">
                        <span className="settings-version-badge">সংস্করণ v{currentVersion}</span>
                        {updateStatus?.status === 'checking' && (
                            <span className="settings-update-status" role="status">
                                আপডেট পরীক্ষা করা হচ্ছে...
                            </span>
                        )}
                        {updateStatus?.status === 'downloading' && (
                            <span className="settings-update-status" role="status">
                                আপডেট ডাউনলোড হচ্ছে{typeof updateStatus.progressPercent === 'number' ? ` (${updateStatus.progressPercent}%)` : '...'}
                            </span>
                        )}
                        {updateStatus?.status === 'ready' && (
                            <span className="settings-update-status ready" role="status">
                                নতুন সংস্করণ প্রস্তুত{updateStatus.availableVersion ? ` (v${updateStatus.availableVersion})` : ''}
                            </span>
                        )}
                        {updateStatus?.status === 'up_to_date' && (
                            <span className="settings-update-status up-to-date" role="status">
                                আপনি সর্বশেষ সংস্করণ ব্যবহার করছেন
                            </span>
                        )}
                        {updateStatus?.status === 'error' && (
                            <span className="settings-update-status error" role="status">
                                আপডেট পরীক্ষা করা যায়নি
                            </span>
                        )}
                    </div>
                    <div className="settings-footer-actions">
                        {updateStatus?.status === 'ready' ? (
                            <button
                                type="button"
                                className="settings-update-btn primary"
                                onClick={applyUpdateNow}
                            >
                                <Download size={15} />
                                <span>এখনই আপডেট করুন</span>
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="settings-update-btn"
                                onClick={checkForUpdates}
                                disabled={updateStatus?.status === 'checking' || updateStatus?.status === 'downloading'}
                            >
                                <RefreshCw
                                    size={15}
                                    className={
                                        updateStatus?.status === 'checking' || updateStatus?.status === 'downloading'
                                            ? 'spinning'
                                            : ''
                                    }
                                />
                                <span>আপডেট পরীক্ষা করুন</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Settings;
