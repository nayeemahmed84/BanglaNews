import { getDatabase } from './database/index';
import { logger } from './logger';
import type { NewsArticle, AppSettings } from '../types';

export type OfflineOperationType =
  | 'save_offline'
  | 'remove_offline'
  | 'bookmark'
  | 'settings';

export interface QueuedOperationRow {
  id: string;
  type: OfflineOperationType;
  payload: string;
  timestamp: number;
  retries: number;
  [key: string]: unknown;
}

const QUEUE_TABLE = 'offline_operation_queue';
const MAX_RETRIES = 5;

const generateId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export const initOfflineQueue = async (): Promise<void> => {
  const db = await getDatabase();
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ${QUEUE_TABLE} (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      retries INTEGER DEFAULT 0
    )
  `);
};

export const addToOfflineQueue = async (operation: {
  type: OfflineOperationType;
  payload: unknown;
}): Promise<string> => {
  await initOfflineQueue();
  const db = await getDatabase();
  const id = generateId();
  await db.execute(
    `INSERT INTO ${QUEUE_TABLE} (id, type, payload, timestamp, retries)
     VALUES (?, ?, ?, ?, 0)`,
    [id, operation.type, JSON.stringify(operation.payload), Date.now()]
  );

  if (typeof navigator !== 'undefined' && navigator.onLine) {
    void processOfflineQueue();
  }

  return id;
};

export const getQueuedOperationsCount = async (): Promise<number> => {
  await initOfflineQueue();
  const db = await getDatabase();
  const rows = await db.select<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ${QUEUE_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
};

const executeOperation = async (row: QueuedOperationRow): Promise<void> => {
  const payload = JSON.parse(row.payload) as unknown;
  switch (row.type) {
    case 'save_offline': {
      const mod = await import('./offlineStorage');
      await mod.saveForOffline(payload as NewsArticle);
      break;
    }
    case 'remove_offline': {
      const mod = await import('./offlineStorage');
      await mod.removeOfflineArticle(String(payload));
      break;
    }
    case 'bookmark': {
      const mod = await import('./database/repositories/bookmarksRepository');
      await mod.toggleBookmark(String(payload));
      break;
    }
    case 'settings': {
      const mod = await import('./database/repositories/preferencesRepository');
      await mod.saveSettings(payload as AppSettings);
      break;
    }
  }
};

export const processOfflineQueue = async (): Promise<{ processed: number; failed: number }> => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { processed: 0, failed: 0 };
  }

  await initOfflineQueue();
  const db = await getDatabase();
  const operations = await db.select<QueuedOperationRow>(
    `SELECT * FROM ${QUEUE_TABLE} ORDER BY timestamp ASC LIMIT 50`
  );

  let processed = 0;
  let failed = 0;

  for (const op of operations) {
    try {
      await executeOperation(op);
      await db.execute(`DELETE FROM ${QUEUE_TABLE} WHERE id = ?`, [op.id]);
      processed += 1;
    } catch (error) {
      failed += 1;
      const newRetries = (Number(op.retries) || 0) + 1;
      if (newRetries >= MAX_RETRIES) {
        await db.execute(`DELETE FROM ${QUEUE_TABLE} WHERE id = ?`, [op.id]);
        logger.error('Offline queue operation failed permanently', { opId: op.id, type: op.type }, error);
      } else {
        await db.execute(`UPDATE ${QUEUE_TABLE} SET retries = ? WHERE id = ?`, [newRetries, op.id]);
      }
    }
  }

  return { processed, failed };
};

if (typeof window !== 'undefined' && import.meta.env?.MODE !== 'test') {
  window.addEventListener('online', () => {
    setTimeout(() => {
      void processOfflineQueue();
    }, 1000);
  });
}
