import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
].join(', ');

/**
 * Manages accessible modal focus:
 * - Saves the triggering element before focus enters the dialog
 * - Moves focus into the dialog on open
 * - Traps Tab / Shift+Tab within the dialog
 * - Closes on Escape (when onClose is provided)
 * - Restores focus to the triggering element on close/unmount
 */
export const useModalFocusTrap = (
    isOpen: boolean,
    containerRef: RefObject<HTMLElement | null>,
    onClose?: () => void
): void => {
    const onCloseRef = useRef(onClose);
    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        if (!isOpen) return;

        const previousActive = document.activeElement;
        const container = containerRef.current;

        if (container) {
            const focusables = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
            if (focusables.length > 0) {
                focusables[0].focus({ preventScroll: true });
            } else {
                container.focus({ preventScroll: true });
            }
        }

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && typeof onCloseRef.current === 'function') {
                e.stopPropagation();
                onCloseRef.current();
                return;
            }

            if (e.key !== 'Tab' || !container) return;

            const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
                (el) => el.offsetParent !== null || el === document.activeElement
            );
            if (focusables.length === 0) {
                e.preventDefault();
                container.focus();
                return;
            }

            const first = focusables[0];
            const last = focusables[focusables.length - 1];

            if (e.shiftKey) {
                if (document.activeElement === first || !container.contains(document.activeElement)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (document.activeElement === last || !container.contains(document.activeElement)) {
                e.preventDefault();
                first.focus();
            }
        };

        document.addEventListener('keydown', handleKeyDown);

        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            if (previousActive instanceof HTMLElement && typeof previousActive.focus === 'function') {
                previousActive.focus({ preventScroll: true });
            }
        };
    }, [isOpen, containerRef]);
};
