import { useState, useEffect } from 'react';
import { WifiOff, AlertCircle, RefreshCw } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import { onSWUpdateAvailable } from '../hooks/useServiceWorker';
import './OfflineIndicator.css';

export const OfflineIndicator = () => {
  const { t } = useTranslation('common');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [swUpdateAvailable, setSwUpdateAvailable] = useState(false);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const unsub = onSWUpdateAvailable(() => setSwUpdateAvailable(true));

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      unsub();
    };
  }, []);

  if (isOnline && !swUpdateAvailable) return null;

  return (
    <div
      className={`offline-banner ${isOnline ? 'update-available' : 'offline'}`}
      role="status"
      aria-live="polite"
    >
      {isOnline ? (
        <>
          <AlertCircle size={16} aria-hidden="true" />
          <span>আপডেট উপলব্ধ — নতুন সংস্করণ লোড করুন</span>
          <button
            type="button"
            className="offline-banner-btn"
            onClick={() => window.location.reload()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {t('common.refresh')}
          </button>
        </>
      ) : (
        <>
          <WifiOff size={16} aria-hidden="true" />
          <span>{t('common.offline')} — ক্যাশ করা কন্টেন্ট দেখানো হচ্ছে</span>
        </>
      )}
    </div>
  );
};

export default OfflineIndicator;
