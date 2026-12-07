import './i18n';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ErrorNotifications } from './components/ErrorNotifications';
import { ErrorRecovery } from './components/ErrorRecovery';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallPrompt } from './components/PWAInstallPrompt';
import { useServiceWorker } from './hooks/useServiceWorker';
import { initSentry } from './services/sentry';
import { initPerformanceMonitoring } from './services/performance';
import { installMediaPlaybackGuard } from './utils/mediaPlaybackGuard';

initSentry();
initPerformanceMonitoring();
installMediaPlaybackGuard();

function RootShell() {
  useServiceWorker();
  return (
    <ErrorBoundary>
      <App />
      <ErrorNotifications />
      <ErrorRecovery />
      <OfflineIndicator />
      <PWAInstallPrompt />
    </ErrorBoundary>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootShell />
  </StrictMode>
);
