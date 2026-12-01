import { useStore } from '../store';

export const StoreDevTools = () => {
  const allCount = useStore((s) => s.allNews.length);
  const filteredCount = useStore((s) => s.filteredNews.length);
  const loading = useStore((s) => s.loading);
  const viewMode = useStore((s) => s.viewMode);
  const selectedCategory = useStore((s) => s.selectedCategory);
  const storageReady = useStore((s) => s.storageReady);
  const theme = useStore((s) => s.theme);
  const enabledSourcesCount = useStore((s) => s.enabledSources.length);

  if (!import.meta.env?.DEV) return null;

  return (
    <details
      className="store-devtools"
      style={{
        position: 'fixed',
        bottom: 12,
        left: 12,
        zIndex: 1100,
        background: 'rgba(15, 23, 42, 0.9)',
        color: '#e2e8f0',
        padding: '6px 10px',
        borderRadius: 8,
        fontSize: 11,
        maxWidth: 280,
      }}
    >
      <summary style={{ cursor: 'pointer' }}>Store Debug</summary>
      <pre style={{ margin: '6px 0 0', overflowX: 'auto' }}>
        {JSON.stringify(
          {
            news: { all: allCount, filtered: filteredCount, loading },
            ui: { viewMode, selectedCategory, storageReady },
            settings: { theme, enabledSources: enabledSourcesCount },
          },
          null,
          2
        )}
      </pre>
    </details>
  );
};

export default StoreDevTools;
