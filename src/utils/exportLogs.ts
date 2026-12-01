import { logger } from '../services/logger';

export const exportLogs = (): number => {
  const logs = logger.getBuffer();
  const payload = {
    exportedAt: new Date().toISOString(),
    service: 'banglanews',
    count: logs.length,
    entries: logs,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `banglanews-logs-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  return logs.length;
};
