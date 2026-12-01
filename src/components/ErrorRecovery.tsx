import { RefreshCw, Database, AlertTriangle, X } from 'lucide-react';
import { useStore } from '../store';

export const ErrorRecovery = () => {
  const storageError = useStore((s) => s.storageError);
  const storageWriteError = useStore((s) => s.storageWriteError);
  const setStorageError = useStore((s) => s.setStorageError);
  const setStorageWriteError = useStore((s) => s.setStorageWriteError);

  if (!storageError && !storageWriteError) return null;

  return (
    <div className="error-notifications" role="region" aria-label="Storage recovery">
      {storageError && (
        <div className="error-notification-toast error" role="alert">
          <Database size={18} aria-hidden="true" />
          <div className="notification-content">
            <p>{storageError}</p>
            <button
              type="button"
              className="offline-banner-btn"
              onClick={() => {
                setStorageError(null);
                window.location.reload();
              }}
            >
              <RefreshCw size={14} aria-hidden="true" /> আবার চেষ্টা করুন
            </button>
          </div>
        </div>
      )}

      {storageWriteError && (
        <div className="error-notification-toast warning" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className="notification-content">
            <p>{storageWriteError}</p>
          </div>
          <button
            type="button"
            className="notification-dismiss"
            onClick={() => setStorageWriteError(null)}
            aria-label="বন্ধ করুন"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};

export default ErrorRecovery;
