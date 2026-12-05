import { clusterArticles } from '../utils/storyClustering';
import type { NewsArticle } from '../types';

export interface ClusteringWorkerRequest {
  id: number;
  articles: NewsArticle[];
}

export interface ClusteringWorkerResponse {
  id: number;
  clusters: ReturnType<typeof clusterArticles>;
}

self.onmessage = (event: MessageEvent<ClusteringWorkerRequest>) => {
  const { id, articles } = event.data;
  const clusters = clusterArticles(articles);
  const response: ClusteringWorkerResponse = { id, clusters };
  self.postMessage(response);
};
