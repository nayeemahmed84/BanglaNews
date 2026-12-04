import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import packageJson from '../../package.json';

export const APP_VERSION: string = packageJson.version;

export interface UpdateStatus {
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'up_to_date' | 'error';
  currentVersion: string;
  availableVersion?: string | null;
  tagName?: string | null;
  progressPercent?: number | null;
  releaseNotes?: string | null;
  error?: string | null;
}

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function useAutoUpdater() {
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlisten: (() => void) | undefined;
    let active = true;

    (async () => {
      try {
        if (!active) return;

        const initial = await invoke<UpdateStatus>('get_update_status');
        if (active && initial) {
          setUpdateStatus(initial);
        }

        unlisten = await listen<UpdateStatus>('updater-status', (event) => {
          if (!active) return;
          setUpdateStatus(event.payload);
          if (event.payload.status === 'ready') {
            setDismissed(false);
          }
        });
      } catch {
        // Ignore in non-Tauri or test environments
      }
    })();

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const applyUpdateNow = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      await invoke<boolean>('apply_update_now');
    } catch {
      // Silently ignore; update will still apply automatically on next launch
    }
  }, []);

  const checkForUpdates = useCallback(async () => {
    const fallbackVersion = updateStatus?.currentVersion || APP_VERSION;
    if (!isTauriRuntime()) {
      setUpdateStatus({
        status: 'up_to_date',
        currentVersion: fallbackVersion,
      });
      return;
    }
    setUpdateStatus((prev) => ({
      status: 'checking',
      currentVersion: prev?.currentVersion || fallbackVersion,
      availableVersion: prev?.availableVersion ?? null,
      tagName: prev?.tagName ?? null,
      progressPercent: null,
      releaseNotes: prev?.releaseNotes ?? null,
      error: null,
    }));
    try {
      const result = await invoke<UpdateStatus>('check_for_updates');
      setUpdateStatus(result);
    } catch (err) {
      setUpdateStatus({
        status: 'error',
        currentVersion: fallbackVersion,
        error: err instanceof Error ? err.message : 'Update check failed',
      });
    }
  }, [updateStatus?.currentVersion]);

  const dismiss = useCallback(() => {
    setDismissed(true);
  }, []);

  const currentVersion = updateStatus?.currentVersion || APP_VERSION;

  return {
    currentVersion,
    updateStatus,
    dismissed,
    dismiss,
    applyUpdateNow,
    checkForUpdates,
  };
}
