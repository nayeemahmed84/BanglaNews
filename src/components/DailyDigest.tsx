import { useState, useRef, useMemo } from 'react';
import { X, Printer, Share2, ArrowUpRight, Newspaper, Clock, Sparkles, Loader2, RefreshCw, Image as ImageIcon } from 'lucide-react';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import { getCategoryLabel } from '../utils/categories';
import { buildDigestSharePayload } from '../utils/digestShare';
import { renderDigestPhotoCardToCanvas } from '../utils/photoCardRenderer';
import { resolveImageToDataUrl } from '../utils/photoCardUtils';
import { downloadBlob } from '../utils/downloadBlob';
import { compareByPubDateDesc, formatPublicationTime } from '../utils/dateUtils';
import {
    generateDailyEditionBriefing,
    type DailyBriefingPayload,
} from '../services/localAi/aiFeatures';
import type { NewsArticle } from '../types';
import './DailyDigest.css';

interface ShareStatus {
    type: 'success' | 'error';
    message: string;
}

interface DailyDigestProps {
    isOpen: boolean;
    onClose: () => void;
    onSelectArticle?: (article: NewsArticle) => void;
    news?: NewsArticle[];
    categories?: readonly string[];
}

const BANGLA_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

function toBanglaNumber(num: number): string {
    return String(num).replace(/\d/g, (d) => BANGLA_DIGITS[Number(d)] ?? d);
}

function getEditionMetadata(now: Date): { editionLabel: string; issueLabel: string } {
    const hour = now.getHours();
    let editionLabel = 'রাত্রিকালীন সংস্করণ';
    if (hour >= 5 && hour < 12) editionLabel = 'প্রাতঃকালীন সংস্করণ';
    else if (hour >= 12 && hour < 17) editionLabel = 'মধ্যাহ্ন সংস্করণ';
    else if (hour >= 17 && hour < 21) editionLabel = 'সান্ধ্য সংস্করণ';

    const startOfYear = new Date(now.getFullYear(), 0, 0);
    const dayOfYear = Math.max(1, Math.floor((now.getTime() - startOfYear.getTime()) / 86400000));
    return {
        editionLabel,
        issueLabel: `সংখ্যা ${toBanglaNumber(dayOfYear)} • ${editionLabel}`
    };
}

const PLACEHOLDER_EXCERPT_RE = /^(বিস্তারিত\s*(দেখতে|পড়তে|পড়ুন)\s*(ক্লিক\s*করুন)?[\s.…।]*|read\s*more[\s.…]*|click\s*here[\s.…]*)$/i;

/**
 * Produces a clean, readable Bangla excerpt for newspaper digest cards:
 * prefers summary, strips HTML tags and RSS placeholder text, and avoids double ellipses.
 */
export function getCleanDigestExcerpt(article: NewsArticle, maxChars = 160): string {
    const candidates = [article.summary, article.shortContent, article.content];

    for (const raw of candidates) {
        if (typeof raw !== 'string') continue;
        const cleaned = raw
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/বিস্তারিত\s*(দেখতে|পড়তে|পড়ুন)\s*(ক্লিক\s*করুন)?[\s.…।]*/gi, '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/[.…]+$/, '')
            .trim();

        if (!cleaned || cleaned.length < 18 || PLACEHOLDER_EXCERPT_RE.test(cleaned)) {
            continue;
        }
        // Skip if excerpt is just a duplicate of the headline
        if (cleaned === String(article.title || '').trim()) {
            continue;
        }
        if (cleaned.length <= maxChars) {
            return cleaned;
        }
        const slice = cleaned.slice(0, maxChars);
        const lastSpace = slice.lastIndexOf(' ');
        const cut = lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice;
        return `${cut.replace(/[,;:\-–—\s.…]+$/, '')}…`;
    }

    return '';
}

const DailyDigest = ({ isOpen, onClose, onSelectArticle, news = [], categories = [] }: DailyDigestProps) => {
    const [shareStatus, setShareStatus] = useState<ShareStatus | null>(null);
    const [activeCategory, setActiveCategory] = useState<string>('ALL');
    const [aiBriefing, setAiBriefing] = useState<DailyBriefingPayload | null>(null);
    const [aiBriefingLoading, setAiBriefingLoading] = useState(false);
    const [digestCardLoading, setDigestCardLoading] = useState(false);
    const modalRef = useRef<HTMLDivElement>(null);
    useModalFocusTrap(isOpen, modalRef, onClose);

    // Group & curate top 3 stories per category (newest first, preferring a photo story for lead slot)
    const digestData = useMemo(() => {
        return categories
            .slice(1)
            .map((cat) => {
                const catNews = news
                    .filter((item) => item.category === cat)
                    .sort(compareByPubDateDesc);

                if (catNews.length === 0) return { category: cat, articles: [] as NewsArticle[] };

                // Promote the freshest article with an image to lead slot if the first one lacks an image
                const top = catNews.slice(0, 6);
                const leadIdx = top.findIndex((a) => Boolean(a.image));
                if (leadIdx > 0) {
                    const [lead] = top.splice(leadIdx, 1);
                    top.unshift(lead);
                }

                return { category: cat, articles: top.slice(0, 3) };
            })
            .filter((group) => group.articles.length > 0);
    }, [categories, news]);

    // Front-page quick briefing: top lead story from up to 4 distinct categories
    const topHighlights = useMemo(() => {
        return digestData.slice(0, 4).map((group) => ({
            category: group.category,
            article: group.articles[0]
        }));
    }, [digestData]);

    const digestStats = useMemo(() => {
        let totalArticles = 0;
        const sources = new Set<string>();
        let totalMinutes = 0;

        for (const group of digestData) {
            for (const article of group.articles) {
                totalArticles++;
                if (article.source) sources.add(article.source);
                const mins = (article.readingTime as { minutes?: number } | undefined)?.minutes;
                totalMinutes += typeof mins === 'number' && mins > 0 ? mins : 2;
            }
        }
        return {
            totalArticles,
            totalSources: sources.size,
            totalMinutes: Math.max(1, Math.round(totalMinutes * 0.6))
        };
    }, [digestData]);

    const visibleGroups = useMemo(() => {
        if (activeCategory === 'ALL') return digestData;
        return digestData.filter((g) => g.category === activeCategory);
    }, [activeCategory, digestData]);

    if (!isOpen) return null;

    const now = new Date();
    const today = now.toLocaleDateString('bn-BD', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const { editionLabel, issueLabel } = getEditionMetadata(now);

    const handleGenerateAiBriefing = async (forceRefresh = false) => {
        const editionArticles = digestData.flatMap((g) => g.articles).slice(0, 10);
        if (editionArticles.length === 0 || aiBriefingLoading) return;
        setAiBriefingLoading(true);
        try {
            const result = await generateDailyEditionBriefing(editionLabel, editionArticles, forceRefresh);
            setAiBriefing(result);
        } finally {
            setAiBriefingLoading(false);
        }
    };

    const handleArticleSelect = (article: NewsArticle) => {
        if (!onSelectArticle) return;
        onClose();
        onSelectArticle(article);
    };

    const handleDownloadDigestCard = async () => {
        if (digestCardLoading || visibleGroups.length === 0) return;
        setDigestCardLoading(true);
        setShareStatus(null);
        try {
            if (document.fonts?.ready) {
                await document.fonts.ready;
            }
            const headlines = visibleGroups.slice(0, 5).map((group) => ({
                category: getCategoryLabel(group.category),
                title: group.articles[0].title,
                source: group.articles[0].source
            }));
            const rawLeadImage = visibleGroups[0]?.articles[0]?.image || null;
            const leadImageUrl = rawLeadImage
                ? await resolveImageToDataUrl(rawLeadImage).catch(() => null)
                : null;
            const canvas = await renderDigestPhotoCardToCanvas({
                editionLabel: issueLabel,
                dateLabel: today,
                headlines,
                leadImageUrl
            });
            const blob = await new Promise<Blob>((resolve, reject) => {
                canvas.toBlob(
                    (b) => (b ? resolve(b) : reject(new Error('ছবি তৈরি করা যায়নি'))),
                    'image/jpeg',
                    0.95
                );
            });
            const filename = `bangla-news-digest-${Date.now()}.jpg`;
            if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
                const { save } = await import('@tauri-apps/plugin-dialog');
                const { writeFile } = await import('@tauri-apps/plugin-fs');
                const filePath = await save({
                    defaultPath: filename,
                    filters: [{ name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }]
                });
                if (filePath) {
                    await writeFile(filePath, new Uint8Array(await blob.arrayBuffer()));
                    setShareStatus({ type: 'success', message: 'ডাইজেস্ট ফটো কার্ড সংরক্ষণ করা হয়েছে।' });
                }
            } else {
                downloadBlob(blob, filename);
                setShareStatus({ type: 'success', message: 'ডাইজেস্ট ফটো কার্ড ডাউনলোড করা হয়েছে।' });
            }
        } catch {
            setShareStatus({ type: 'error', message: 'ডাইজেস্ট ফটো কার্ড তৈরি করা যায়নি।' });
        } finally {
            setDigestCardLoading(false);
        }
    };

    const handleShare = async () => {
        const payload = buildDigestSharePayload(visibleGroups, today);
        setShareStatus(null);

        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({ title: payload.title, text: payload.text });
                setShareStatus({ type: 'success', message: 'ডেইলি ডাইজেস্ট শেয়ার করা হয়েছে।' });
                return;
            } catch (err) {
                // User canceling the native share dialog is not an error
                if ((err as { name?: string } | null)?.name === 'AbortError') {
                    return;
                }
                // Otherwise fall through to clipboard fallback
            }
        }

        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(payload.text);
                setShareStatus({ type: 'success', message: 'ডেইলি ডাইজেস্ট ক্লিপবোর্ডে কপি করা হয়েছে।' });
                return;
            } catch {
                setShareStatus({
                    type: 'error',
                    message: 'ক্লিপবোর্ডে কপি করার অনুমতি পাওয়া যায়নি। অনুগ্রহ করে ব্রাউজারের অনুমতি যাচাই করুন।'
                });
                return;
            }
        }

        setShareStatus({
            type: 'error',
            message: 'এই পরিবেশে শেয়ার বা ক্লিপবোর্ড কপি সমর্থিত নয়।'
        });
    };

    return (
        <div className="digest-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <button
                type="button"
                className="digest-close-btn"
                onClick={onClose}
                title="বন্ধ করুন"
                aria-label="ডেইলি ডাইজেস্ট বন্ধ করুন"
            >
                <X size={24} />
            </button>
            <div
                ref={modalRef}
                className="digest-paper"
                role="dialog"
                aria-modal="true"
                aria-label="আজকের বিশেষ সংস্করণ"
                tabIndex={-1}
            >
                <div className="digest-header">
                    <div className="header-top">
                        <span className="volume">{issueLabel}</span>
                        <div className="masthead">বাংলা সংবাদ</div>
                        <span className="location">ঢাকা, বাংলাদেশ</span>
                    </div>
                    <div className="header-bottom">
                        <div className="digest-date-group">
                            <span className="date">{today}</span>
                            {digestStats.totalArticles > 0 && (
                                <span className="digest-stats-pill">
                                    <Clock size={13} />
                                    <span>
                                        {toBanglaNumber(digestStats.totalArticles)}টি খবর •{' '}
                                        {toBanglaNumber(digestStats.totalSources)}টি সূত্র •{' '}
                                        ~{toBanglaNumber(digestStats.totalMinutes)} মিনিট পাঠ
                                    </span>
                                </span>
                            )}
                        </div>
                        <div className="header-actions">
                            <button
                                type="button"
                                onClick={handleDownloadDigestCard}
                                disabled={digestCardLoading || visibleGroups.length === 0}
                                title="শীর্ষ শিরোনাম দিয়ে ফটো কার্ড তৈরি করুন"
                            >
                                {digestCardLoading ? <Loader2 size={18} className="spin" /> : <ImageIcon size={18} />}
                                <span className="action-text">ফটো কার্ড</span>
                            </button>
                            <button type="button" onClick={() => window.print()} title="প্রিন্ট করুন">
                                <Printer size={18} />
                                <span className="action-text">প্রিন্ট</span>
                            </button>
                            <button type="button" onClick={handleShare} title="শেয়ার করুন">
                                <Share2 size={18} />
                                <span className="action-text">শেয়ার</span>
                            </button>
                        </div>
                    </div>

                    {digestData.length > 1 && (
                        <nav className="digest-cat-nav" aria-label="ডাইজেস্ট বিভাগ ফিল্টার">
                            <button
                                type="button"
                                className={`digest-cat-pill ${activeCategory === 'ALL' ? 'active' : ''}`}
                                onClick={() => setActiveCategory('ALL')}
                            >
                                সব বিভাগ ({toBanglaNumber(digestStats.totalArticles)})
                            </button>
                            {digestData.map((group) => (
                                <button
                                    key={group.category}
                                    type="button"
                                    className={`digest-cat-pill ${activeCategory === group.category ? 'active' : ''}`}
                                    onClick={() => setActiveCategory(group.category)}
                                >
                                    {getCategoryLabel(group.category)}
                                </button>
                            ))}
                        </nav>
                    )}

                    {shareStatus && (
                        <div
                            className={`digest-share-status ${shareStatus.type}`}
                            role={shareStatus.type === 'error' ? 'alert' : 'status'}
                        >
                            {shareStatus.message}
                        </div>
                    )}
                </div>

                {digestData.length === 0 ? (
                    <div className="digest-empty">
                        <Newspaper size={42} />
                        <h3>আজকের সংস্করণে এখনো কোনো সংবাদ লোড হয়নি</h3>
                        <p>মূল ফিড রিফ্রেশ করে আবার ডেইলি ডাইজেস্ট খুলুন।</p>
                    </div>
                ) : (
                    <>
                        {/* Front-page quick highlights briefing when viewing all categories */}
                        {activeCategory === 'ALL' && topHighlights.length > 1 && (
                            <section className="digest-briefing" aria-label="একনজরে প্রধান শিরোনাম">
                                <div className="digest-briefing-head-row">
                                    <div className="digest-briefing-head">
                                        <Sparkles size={15} />
                                        <span>একনজরে প্রধান শিরোনাম</span>
                                    </div>
                                    <button
                                        type="button"
                                        className="digest-ai-brief-btn"
                                        onClick={() => handleGenerateAiBriefing(Boolean(aiBriefing))}
                                        disabled={aiBriefingLoading}
                                    >
                                        {aiBriefingLoading ? (
                                            <>
                                                <Loader2 size={13} className="spin" />
                                                <span>তৈরি হচ্ছে...</span>
                                            </>
                                        ) : aiBriefing ? (
                                            <>
                                                <RefreshCw size={13} />
                                                <span>পুনরায় AI ব্রিফিং</span>
                                            </>
                                        ) : (
                                            <>
                                                <Sparkles size={13} />
                                                <span>১ মিনিটের AI ব্রিফিং</span>
                                            </>
                                        )}
                                    </button>
                                </div>
                                {aiBriefing && (
                                    <div className="digest-ai-summary-card fade-in">
                                        <div className="digest-ai-summary-meta">
                                            <strong>সংস্করণ সারসংক্ষেপ</strong>
                                            <span>{aiBriefing.provider}</span>
                                        </div>
                                        <p className="digest-ai-summary-text">{aiBriefing.briefing}</p>
                                        {aiBriefing.takeaways.length > 0 && (
                                            <ul className="digest-ai-takeaways">
                                                {aiBriefing.takeaways.map((item, idx) => (
                                                    <li key={idx}>{item}</li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                )}
                                <ol className="digest-briefing-list">
                                    {topHighlights.map(({ category, article }, idx) => (
                                        <li key={article.id || idx}>
                                            <button
                                                type="button"
                                                className="digest-briefing-item"
                                                onClick={() => handleArticleSelect(article)}
                                                disabled={!onSelectArticle}
                                            >
                                                <span className="digest-briefing-num">{toBanglaNumber(idx + 1)}</span>
                                                <span className="digest-briefing-body">
                                                    <span className="digest-briefing-cat">
                                                        {getCategoryLabel(category)}
                                                    </span>
                                                    <span className="digest-briefing-title">{article.title}</span>
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ol>
                            </section>
                        )}

                        <div className="digest-content">
                            {visibleGroups.map((group) => (
                                <section key={group.category} className="digest-section">
                                    <h2 className="section-title">{getCategoryLabel(group.category)}</h2>
                                    <div className="section-grid">
                                        {group.articles.map((article, aIdx) => {
                                            const isLead = aIdx === 0;
                                            const excerpt = getCleanDigestExcerpt(article, isLead ? 210 : 120);
                                            const pubTime = !article.isDateUnknown
                                                ? formatPublicationTime(article.pubDate)
                                                : '';
                                            const readingLabel = (
                                                article.readingTime as { label?: string } | undefined
                                            )?.label;

                                            return (
                                                <article
                                                    key={article.id || aIdx}
                                                    className={`digest-article ${isLead ? 'lead' : 'secondary'} ${onSelectArticle ? 'is-clickable' : ''}`}
                                                    role={onSelectArticle ? 'button' : undefined}
                                                    tabIndex={onSelectArticle ? 0 : undefined}
                                                    onClick={
                                                        onSelectArticle
                                                            ? () => handleArticleSelect(article)
                                                            : undefined
                                                    }
                                                    onKeyDown={
                                                        onSelectArticle
                                                            ? (e) => {
                                                                  if (e.key === 'Enter' || e.key === ' ') {
                                                                      e.preventDefault();
                                                                      handleArticleSelect(article);
                                                                  }
                                                              }
                                                            : undefined
                                                    }
                                                >
                                                    {isLead && article.image && (
                                                        <div className="lead-image-wrap">
                                                            <img
                                                                src={article.image}
                                                                alt=""
                                                                className="lead-image"
                                                                loading="lazy"
                                                            />
                                                        </div>
                                                    )}
                                                    <div className="digest-article-body">
                                                        <div className="digest-article-top-row">
                                                            <h3 className="article-title">{article.title}</h3>
                                                            {!isLead && article.image && (
                                                                <img
                                                                    src={article.image}
                                                                    alt=""
                                                                    className="secondary-thumb"
                                                                    loading="lazy"
                                                                />
                                                            )}
                                                        </div>
                                                        {excerpt && <p className="article-excerpt">{excerpt}</p>}
                                                        <div className="article-meta">
                                                            <span className="article-source">
                                                                {article.sourceColor && (
                                                                    <span
                                                                        className="article-source-dot"
                                                                        style={{ backgroundColor: article.sourceColor }}
                                                                    />
                                                                )}
                                                                {article.source}
                                                            </span>
                                                            {pubTime && <span>• {pubTime}</span>}
                                                            {readingLabel && <span>• {readingLabel}</span>}
                                                            {onSelectArticle && (
                                                                <span className="article-read-cue">
                                                                    <span>পড়ুন</span>
                                                                    <ArrowUpRight size={13} />
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </article>
                                            );
                                        })}
                                    </div>
                                </section>
                            ))}
                        </div>
                    </>
                )}

                <div className="digest-footer">
                    <p>© ২০২৬ বাংলা সংবাদ ডিজিটাল এডিশন। সর্বস্বত্ব সংরক্ষিত।</p>
                </div>
            </div>
        </div>
    );
};

export default DailyDigest;
