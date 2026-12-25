import { clusterArticles } from '../utils/storyClustering';
import type { NewsArticle } from '../types';

export interface ClusteringWorkerRequest {
  id: number;
  articles: NewsArticle[];
  externalVectors?: Record<string, number[]>;
}

export interface ClusteringWorkerResponse {
  id: number;
  clusters: ReturnType<typeof clusterArticles>;
}

self.onmessage = (event: MessageEvent<ClusteringWorkerRequest>) => {
  const { id, articles, externalVectors } = event.data;
  let vectorMap: Map<string, Float32Array> | undefined;
  if (externalVectors) {
    vectorMap = new Map<string, Float32Array>();
    for (const [k, v] of Object.entries(externalVectors)) {
      if (Array.isArray(v) && v.length > 0) {
        vectorMap.set(k, Float32Array.from(v));
      }
    }
  }
  const clusters = clusterArticles(articles, { externalVectors: vectorMap });
  const response: ClusteringWorkerResponse = { id, clusters };
  self.postMessage(response);
};
