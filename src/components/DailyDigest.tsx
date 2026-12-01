import { useState, useRef } from 'react';
import { X, Printer, Share2 } from 'lucide-react';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';
import { getCategoryLabel } from '../utils/categories';
import { buildDigestSharePayload } from '../utils/digestShare';
import type { NewsArticle } from '../types';
import './DailyDigest.css';

interface ShareStatus {
    type: 'success' | 'error';
    message: string;
}

interface DailyDigestProps {
    isOpen: boolean;
    onClose: () => void;
    news?: NewsArticle[];
    categories?: readonly string[];
}

const DailyDigest = ({ isOpen, onClose, news = [], categories = [] }: DailyDigestProps) => {
    const [shareStatus, setShareStatus] = useState<ShareStatus | null>(null);
    const modalRef = useRef<HTMLDivElement>(null);
    useModalFocusTrap(isOpen, modalRef, onClose);

    if (!isOpen) return null;

    // Grouping news by category for the digest
    const digestData = categories.slice(1).map(cat => {
        const catNews = news.filter(item => item.category === cat).slice(0, 3);
        return { category: cat, articles: catNews };
    }).filter(group => group.articles.length > 0);

    const today = new Date().toLocaleDateString('bn-BD', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    const handleShare = async () => {
        const payload = buildDigestSharePayload(digestData, today);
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
            <button type="button" className="digest-close-btn" onClick={onClose} title="বন্ধ করুন" aria-label="ডেইলি ডাইজেস্ট বন্ধ করুন">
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
                        <span className="volume">বর্ষ ১ | সংখ্যা ৪২</span>
                        <div className="masthead">বাংলা সংবাদ</div>
                        <span className="location">ঢাকা, বাংলাদেশ</span>
                    </div>
                    <div className="header-bottom">
                        <span className="date">{today}</span>
                        <div className="header-actions">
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
                    {shareStatus && (
                        <div
                            className={`digest-share-status ${shareStatus.type}`}
                            role={shareStatus.type === 'error' ? 'alert' : 'status'}
                        >
                            {shareStatus.message}
                        </div>
                    )}
                </div>

                <div className="digest-content">
                    {digestData.map((group, gIdx) => (
                        <div key={gIdx} className="digest-section">
                            <h2 className="section-title">{getCategoryLabel(group.category)}</h2>
                            <div className="section-grid">
                                {group.articles.map((article, aIdx) => (
                                    <div key={aIdx} className={`digest-article ${aIdx === 0 ? 'lead' : ''}`}>
                                        {aIdx === 0 && article.image && (
                                            <img src={article.image} alt="" className="lead-image" />
                                        )}
                                        <h3 className="article-title">{article.title}</h3>
                                        <p className="article-excerpt">
                                            {article.content?.substring(0, 150)}...
                                        </p>
                                        <div className="article-meta">
                                            <span>{article.source}</span>
                                            {Boolean((article.readingTime as { label?: string } | undefined)?.label) && (
                                                <span>• {(article.readingTime as { label: string }).label}</span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>

                <div className="digest-footer">
                    <p>© ২০২৬ বাংলা সংবাদ ডিজিটাল এডিশন। সর্বস্বত্ব সংরক্ষিত।</p>
                </div>
            </div>
        </div>
    );
};

export default DailyDigest;
