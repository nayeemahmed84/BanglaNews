/**
 * Global runtime media playback guard.
 * Ensures any <video> or <audio> element loaded anywhere in the app:
 * 1. Never autoplays without an explicit user gesture.
 * 2. Always starts muted (`muted = true`, `defaultMuted = true`) and stays muted
 *    until the user explicitly unmutes it via a pointer/keyboard interaction.
 */

const USER_GESTURE_WINDOW_MS = 1200;

export function installMediaPlaybackGuard(doc: Document = document): () => void {
    if (!doc || typeof doc.addEventListener !== 'function') {
        return () => {};
    }

    const userUnmuted = new WeakSet<HTMLMediaElement>();
    const initializedMedia = new WeakSet<HTMLMediaElement>();
    let lastUserInteractionAt = 0;

    const hasRecentUserGesture = (): boolean => {
        if (Date.now() - lastUserInteractionAt <= USER_GESTURE_WINDOW_MS) {
            return true;
        }
        const nav = typeof navigator !== 'undefined'
            ? (navigator as Navigator & { userActivation?: { isActive?: boolean } })
            : null;
        return Boolean(nav?.userActivation?.isActive);
    };

    const enforceSafeDefaults = (el: HTMLMediaElement): void => {
        if (initializedMedia.has(el)) return;
        initializedMedia.add(el);
        try {
            el.autoplay = false;
            el.removeAttribute('autoplay');
            el.defaultMuted = true;
            if (!userUnmuted.has(el)) {
                el.muted = true;
            }
            if (!el.hasAttribute('controls')) {
                el.controls = true;
            }
            if (!hasRecentUserGesture() && !el.paused) {
                el.pause();
            }
        } catch {
            // Non-fatal in restricted DOM environments
        }
    };

    const isMediaElement = (node: EventTarget | Node | null): node is HTMLMediaElement => {
        if (!node || typeof node !== 'object' || !('tagName' in node)) return false;
        const tag = String((node as Element).tagName || '').toUpperCase();
        return tag === 'VIDEO' || tag === 'AUDIO';
    };

    const scanSubtree = (root: ParentNode | null): void => {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        root.querySelectorAll('video, audio').forEach((node) => {
            if (isMediaElement(node)) {
                enforceSafeDefaults(node);
            }
        });
    };

    const markUserInteraction = (event: Event): void => {
        if (event.isTrusted === false) return;
        lastUserInteractionAt = Date.now();
    };

    const handlePlay = (event: Event): void => {
        const target = event.target;
        if (!isMediaElement(target)) return;
        enforceSafeDefaults(target);

        if (!hasRecentUserGesture()) {
            try {
                target.muted = true;
                target.pause();
            } catch {
                // ignore pause errors
            }
            return;
        }

        // Even on user-initiated play, keep muted unless the user explicitly turned on sound
        if (!userUnmuted.has(target)) {
            target.muted = true;
        }
    };

    const handleVolumeChange = (event: Event): void => {
        const target = event.target;
        if (!isMediaElement(target)) return;

        if (!target.muted && target.volume > 0) {
            if (hasRecentUserGesture()) {
                userUnmuted.add(target);
            } else {
                // Script attempted to unmute without explicit user interaction — keep muted
                target.muted = true;
            }
        } else if (target.muted) {
            userUnmuted.delete(target);
        }
    };

    const handleLoadedMetadata = (event: Event): void => {
        const target = event.target;
        if (!isMediaElement(target)) return;
        enforceSafeDefaults(target);
    };

    scanSubtree(doc);

    doc.addEventListener('pointerdown', markUserInteraction, true);
    doc.addEventListener('click', markUserInteraction, true);
    doc.addEventListener('keydown', markUserInteraction, true);
    doc.addEventListener('play', handlePlay, true);
    doc.addEventListener('volumechange', handleVolumeChange, true);
    doc.addEventListener('loadedmetadata', handleLoadedMetadata, true);

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && doc.documentElement) {
        observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                mutation.addedNodes.forEach((node) => {
                    if (isMediaElement(node)) {
                        enforceSafeDefaults(node);
                    } else if (node && node.nodeType === 1) {
                        scanSubtree(node as Element);
                    }
                });
            }
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
    }

    return () => {
        observer?.disconnect();
        doc.removeEventListener('pointerdown', markUserInteraction, true);
        doc.removeEventListener('click', markUserInteraction, true);
        doc.removeEventListener('keydown', markUserInteraction, true);
        doc.removeEventListener('play', handlePlay, true);
        doc.removeEventListener('volumechange', handleVolumeChange, true);
        doc.removeEventListener('loadedmetadata', handleLoadedMetadata, true);
    };
}
