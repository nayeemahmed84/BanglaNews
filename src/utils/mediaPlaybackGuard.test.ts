import { describe, it, expect, vi, afterEach } from 'vitest';
import { installMediaPlaybackGuard } from './mediaPlaybackGuard';

describe('installMediaPlaybackGuard', () => {
    let cleanup: (() => void) | null = null;

    afterEach(() => {
        cleanup?.();
        cleanup = null;
        document.body.innerHTML = '';
        vi.restoreAllMocks();
    });

    it('disables autoplay, mutes newly inserted video elements, and pauses unprompted play events', async () => {
        cleanup = installMediaPlaybackGuard(document);

        const video = document.createElement('video');
        video.setAttribute('autoplay', '');
        video.muted = false;
        const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});

        document.body.appendChild(video);
        // Allow MutationObserver microtask to fire
        await Promise.resolve();

        expect(video.hasAttribute('autoplay')).toBe(false);
        expect(video.autoplay).toBe(false);
        expect(video.muted).toBe(true);
        expect(video.defaultMuted).toBe(true);

        // Simulate script-triggered play without user gesture
        video.dispatchEvent(new Event('play', { bubbles: false }));
        expect(pauseSpy).toHaveBeenCalled();
        expect(video.muted).toBe(true);
    });

    it('re-mutes media if a script tries to unmute without explicit user interaction, but allows user unmute', async () => {
        cleanup = installMediaPlaybackGuard(document);

        const video = document.createElement('video');
        document.body.appendChild(video);
        await Promise.resolve();

        // Script tries to unmute without any user gesture
        video.muted = false;
        video.volume = 1;
        video.dispatchEvent(new Event('volumechange'));
        expect(video.muted).toBe(true);

        // User explicitly clicks (active user gesture) and turns on sound
        Object.defineProperty(navigator, 'userActivation', {
            value: { isActive: true },
            configurable: true
        });

        video.muted = false;
        video.volume = 0.8;
        video.dispatchEvent(new Event('volumechange'));
        expect(video.muted).toBe(false);

        Object.defineProperty(navigator, 'userActivation', {
            value: { isActive: false },
            configurable: true
        });
    });
});
