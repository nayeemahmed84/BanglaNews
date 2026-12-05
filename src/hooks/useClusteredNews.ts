import { useEffect, useMemo, useRef, useState } from 'react';
import { clusterArticles } from '../utils/storyClustering';
import type { NewsCluster } from '../components/StoryCluster';
import type { NewsArticle } from '../types';
import type { ClusteringWorkerResponse } from '../workers/clusteringWorker';

export interface FeedEntry extends NewsCluster {
  id: string;
  isCluster?: boolean;
}

const WORKER_THRESHOLD = 40;

function enrichCoverageMetadata(
  entries: FeedEntry[],
  showSourceReliability: boolean
): FeedEntry[] {
  return entries.map((cluster) => {
    const distinctSources = Array.from(
      new Set(
        [cluster.primary?.source, ...(cluster.related || []).map((r) => r.source)].filter(Boolean)
      )
    );
    return {
      ...cluster,
      sources: distinctSources,
      primary: {
        ...cluster.primary,
        coverageCount: distinctSources.length,
        coverageSources: distinctSources,
        showCoverageBadge: Boolean(showSourceReliability && distinctSources.length > 1),
      },
    };
  });
}

/**
 * Offloads multi-source story clustering to a dedicated Web Worker for larger feeds
 * so the main UI thread stays responsive during feed refreshes, while falling back
 * synchronously for small feeds and test environments without Worker support.
 */
export function useClusteredNews(
  filteredNews: NewsArticle[],
  enableClustering: boolean,
  selectedCategory: string,
  searchQuery: string,
  showSourceReliability: boolean
): FeedEntry[] {
  const shouldCluster = Boolean(enableClustering && selectedCategory !== 'Offline' && !searchQuery);
  const canUseWorker =
    shouldCluster && typeof Worker !== 'undefined' && filteredNews.length >= WORKER_THRESHOLD;

  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);

  const [workerClusters, setWorkerClusters] = useState<FeedEntry[] | null>(null);

  useEffect(() => {
    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!canUseWorker) {
      setWorkerClusters(null);
      return;
    }

    if (!workerRef.current) {
      try {
        workerRef.current = new Worker(
          new URL('../workers/clusteringWorker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch {
        // Fallback to synchronous clustering if worker creation fails
        setWorkerClusters(null);
        return;
      }
    }

    const worker = workerRef.current;
    const reqId = ++requestIdRef.current;

    const handleMessage = (event: MessageEvent<ClusteringWorkerResponse>) => {
      if (event.data.id === requestIdRef.current) {
        setWorkerClusters(event.data.clusters as FeedEntry[]);
      }
    };

    const handleError = () => {
      if (reqId === requestIdRef.current) {
        setWorkerClusters(null);
      }
    };

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.postMessage({ id: reqId, articles: filteredNews });

    return () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
    };
  }, [canUseWorker, filteredNews]);

  return useMemo<FeedEntry[]>(() => {
    let result: FeedEntry[];
    if (!shouldCluster) {
      result = filteredNews.map((n) => ({
        id: n.id,
        primary: n,
        related: [],
        count: 1,
        isCluster: false,
      }));
    } else if (canUseWorker && workerClusters !== null) {
      result = workerClusters;
    } else {
      result = clusterArticles(filteredNews) as FeedEntry[];
    }
    return enrichCoverageMetadata(result, showSourceReliability);
  }, [canUseWorker, filteredNews, shouldCluster, showSourceReliability, workerClusters]);
}
