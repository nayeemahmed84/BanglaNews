import { useState, useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import { logger } from '../services/logger';
import './PWAInstallPrompt.css';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export const PWAInstallPrompt = () => {
  const { t } = useTranslation('common');
  const [showPrompt, setShowPrompt] = useState(false);
  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      deferredPromptRef.current = e as BeforeInstallPromptEvent;
      setShowPrompt(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleInstall = async () => {
    const promptEvent = deferredPromptRef.current;
    if (!promptEvent) return;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      logger.info('PWA installed by user');
    }
    deferredPromptRef.current = null;
    setShowPrompt(false);
  };

  if (!showPrompt) return null;

  return (
    <div className="pwa-install-prompt" role="dialog" aria-label={t('app.name')}>
      <div className="pwa-prompt-content">
        <Download size={22} className="pwa-prompt-icon" aria-hidden="true" />
        <div className="pwa-prompt-text">
          <strong>{t('app.name')}</strong>
          <span>ইনস্টল করুন অফলাইন পড়ার সুবিধা পেতে</span>
        </div>
        <div className="pwa-prompt-actions">
          <button type="button" onClick={handleInstall} className="pwa-install-btn">
            {t('common.add')}
          </button>
          <button
            type="button"
            onClick={() => setShowPrompt(false)}
            className="pwa-dismiss-btn"
            aria-label={t('common.close')}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default PWAInstallPrompt;
