import { useEffect, useMemo, useRef, useState } from 'react';
import { clusterArticles } from '../utils/storyClustering';
import {
  ensureArticleEmbeddings,
  findNearDuplicatePairs,
  getCachedVectorSnapshot,
} from '../services/localAi/embeddingEngine';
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
  const [embeddingVersion, setEmbeddingVersion] = useState(0);
  const externalVectorsRef = useRef<Map<string, Float32Array> | null>(null);

  // Lazily warm SQLite / Ollama / ONNX embeddings so clustering upgrades transparently once ready
  useEffect(() => {
    if (!shouldCluster || filteredNews.length === 0) return;
    let cancelled = false;
    void ensureArticleEmbeddings(filteredNews.slice(0, 250), { persist: true, maxCompute: 120 })
      .then(({ vectors }) => {
        if (cancelled || vectors.size === 0) return;
        externalVectorsRef.current = vectors;
        setEmbeddingVersion((v) => v + 1);
      })
      .catch(() => {
        // Built-in semantic fallback remains active
      });
    return () => {
      cancelled = true;
    };
  }, [shouldCluster, filteredNews]);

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

    const snapshot = externalVectorsRef.current ?? getCachedVectorSnapshot().vectors;
    const serializedVectors: Record<string, number[]> | undefined =
      snapshot.size > 0
        ? Object.fromEntries(Array.from(snapshot.entries()).map(([k, v]) => [k, Array.from(v)]))
        : undefined;

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.postMessage({ id: reqId, articles: filteredNews, externalVectors: serializedVectors });

    return () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
    };
  }, [canUseWorker, filteredNews, embeddingVersion]);

  return useMemo<FeedEntry[]>(() => {
    const extVectors = externalVectorsRef.current ?? undefined;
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
      result = clusterArticles(filteredNews, { externalVectors: extVectors }) as FeedEntry[];
    }

    // Detect syndicated near-duplicate reposts across remaining primary items
    if (shouldCluster && result.length > 1) {
      const primaries = result.map((entry) => entry.primary);
      const dupPairs = findNearDuplicatePairs(primaries, extVectors, 0.92);
      if (dupPairs.length > 0) {
        const dupMap = new Map(dupPairs.map((p) => [p.duplicateId, p]));
        result = result.map((entry) => {
          const hit = dupMap.get(entry.primary.id);
          return hit
            ? {
                ...entry,
                primary: {
                  ...entry.primary,
                  isNearDuplicate: true,
                  nearDuplicateSimilarity: hit.similarity,
                  nearDuplicateOf: hit.primaryId,
                },
              }
            : entry;
        });
      }
    }

    return enrichCoverageMetadata(result, showSourceReliability);
  }, [canUseWorker, filteredNews, shouldCluster, showSourceReliability, workerClusters, embeddingVersion]);
}
