import { useEffect, useState, useCallback } from 'react';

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
        const [{ invoke }, { listen }] = await Promise.all([
          import('@tauri-apps/api/core'),
          import('@tauri-apps/api/event'),
        ]);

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
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke<boolean>('apply_update_now');
    } catch {
      // Silently ignore; update will still apply automatically on next launch
    }
  }, []);

  const checkForUpdates = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke<UpdateStatus>('check_for_updates');
      setUpdateStatus(result);
    } catch {
      // Ignore network/runtime errors
    }
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
  }, []);

  return {
    updateStatus,
    dismissed,
    dismiss,
    applyUpdateNow,
    checkForUpdates,
  };
}
