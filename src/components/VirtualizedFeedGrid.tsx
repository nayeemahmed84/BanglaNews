import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';

interface VirtualizedFeedGridProps<T> {
  items: T[];
  viewMode: string;
  viewDensity: string;
  getItemKey: (item: T) => string;
  renderItem: (item: T, index: number) => React.ReactNode;
  virtualizeThreshold?: number;
}

function getColumnCount(width: number, viewMode: string): number {
  if (viewMode === 'list') return 1;
  if (width < 640) return 1;
  if (width < 1024) return 2;
  if (width < 1440) return 3;
  return 4;
}

/**
 * Window-virtualized responsive news grid backed by @tanstack/react-virtual.
 * Automatically renders directly for small lists or zero-width test environments (jsdom),
 * and virtualizes by row when displaying large feeds to keep scrolling locked at 60/120fps.
 */
export function VirtualizedFeedGrid<T>({
  items,
  viewMode,
  viewDensity,
  getItemKey,
  renderItem,
  virtualizeThreshold = 24,
}: VirtualizedFeedGridProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updateWidth = () => {
      const next = el.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const shouldVirtualize = items.length > virtualizeThreshold && containerWidth > 0;
  const columns = useMemo(
    () => getColumnCount(containerWidth || 1200, viewMode),
    [containerWidth, viewMode]
  );

  const rowCount = useMemo(
    () => (shouldVirtualize ? Math.ceil(items.length / columns) : 0),
    [columns, items.length, shouldVirtualize]
  );

  const rowVirtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => (viewMode === 'list' ? 160 : viewDensity === 'compact' ? 280 : 340),
    overscan: 3,
    scrollMargin: containerRef.current?.offsetTop ?? 0,
  });

  if (!shouldVirtualize) {
    return (
      <div ref={containerRef} className={`news-grid view-density-${viewDensity} ${viewMode}-view`}>
        {items.map((item, index) => (
          <React.Fragment key={getItemKey(item)}>{renderItem(item, index)}</React.Fragment>
        ))}
      </div>
    );
  }

  const virtualRows = rowVirtualizer.getVirtualItems();

  return (
    <div
      ref={containerRef}
      style={{
        height: `${rowVirtualizer.getTotalSize()}px`,
        width: '100%',
        position: 'relative',
      }}
    >
      {virtualRows.map((virtualRow) => {
        const startIdx = virtualRow.index * columns;
        const rowItems = items.slice(startIdx, startIdx + columns);
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={rowVirtualizer.measureElement}
            className={`news-grid view-density-${viewDensity} ${viewMode}-view`}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${virtualRow.start - rowVirtualizer.options.scrollMargin}px)`,
              paddingBottom: '16px',
            }}
          >
            {rowItems.map((item, colIdx) => {
              const globalIdx = startIdx + colIdx;
              return (
                <React.Fragment key={getItemKey(item)}>
                  {renderItem(item, globalIdx)}
                </React.Fragment>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export default VirtualizedFeedGrid;
