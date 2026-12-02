import React from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { useAutoUpdater } from '../hooks/useAutoUpdater';
import './UpdateBanner.css';

const UpdateBanner: React.FC = () => {
  const { updateStatus, dismissed, dismiss, applyUpdateNow } = useAutoUpdater();

  if (dismissed || !updateStatus || updateStatus.status !== 'ready') {
    return null;
  }

  const versionLabel = updateStatus.availableVersion
    ? `v${updateStatus.availableVersion}`
    : updateStatus.tagName ?? '';

  return (
    <div className="update-banner" role="status" aria-live="polite">
      <div className="update-banner-icon">
        <Download size={18} />
      </div>
      <div className="update-banner-content">
        <div className="update-banner-title">
          নতুন সংস্করণ প্রস্তুত {versionLabel && `(${versionLabel})`}
        </div>
        <div className="update-banner-subtitle">
          ডাউনলোড সম্পন্ন হয়েছে — পরবর্তী বার অ্যাপ খুললেই স্বয়ংক্রিয়ভাবে আপডেট হবে।
        </div>
      </div>
      <div className="update-banner-actions">
        <button
          type="button"
          className="update-banner-btn-primary"
          onClick={applyUpdateNow}
        >
          <RefreshCw size={14} />
          <span>এখনই আপডেট করুন</span>
        </button>
        <button
          type="button"
          className="update-banner-btn-close"
          onClick={dismiss}
          aria-label="বন্ধ করুন"
          title="পরে আপডেট হবে"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
};

export default UpdateBanner;
