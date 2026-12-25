import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function isVisible(element: HTMLElement): boolean {
  if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return false;
  if (element.closest('[inert]')) return false;
  return element.getClientRects().length > 0;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
}

function inertBackground(container: HTMLElement): () => void {
  const changed: HTMLElement[] = [];
  let node: Element = container;

  while (node.parentElement) {
    const parent = node.parentElement;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === node || sibling.contains(container)) continue;
      if (sibling.hasAttribute('data-dialog-backdrop')) continue;
      if (!(sibling instanceof HTMLElement)) continue;
      if (sibling.tagName === 'SCRIPT' || sibling.tagName === 'STYLE') continue;
      if (!sibling.hasAttribute('inert')) {
        sibling.setAttribute('inert', '');
        changed.push(sibling);
      }
    }
    if (parent === document.body) break;
    node = parent;
  }

  return () => {
    for (const element of changed) element.removeAttribute('inert');
  };
}

interface DialogFocusOptions {
  active?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
}

/**
 * Keeps keyboard and screen-reader focus inside a dialog-like container,
 * makes the rest of the page inert, and restores focus when it closes.
 */
export function useDialogFocus(
  containerRef: RefObject<HTMLElement | null>,
  options: DialogFocusOptions = {},
): void {
  const active = options.active ?? true;
  const onEscapeRef = useRef(options.onEscape);
  const initialFocusRef = useRef(options.initialFocusRef);
  const restoreFocusRef = useRef(options.restoreFocusRef);

  onEscapeRef.current = options.onEscape;
  initialFocusRef.current = options.initialFocusRef;
  restoreFocusRef.current = options.restoreFocusRef;

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const restoreInert = inertBackground(container);

    const focusInitial = () => {
      const current = document.activeElement;
      if (
        current instanceof HTMLElement &&
        current !== container &&
        container.contains(current) &&
        isVisible(current)
      ) {
        return;
      }
      const preferred = initialFocusRef.current?.current;
      const target =
        preferred && container.contains(preferred) && isVisible(preferred)
          ? preferred
          : getFocusableElements(container)[0] ?? container;
      target.focus();
    };

    focusInitial();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;

      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restoreInert();
      const target = restoreFocusRef.current?.current ?? previouslyFocused;
      if (target && target.isConnected) target.focus();
    };
  }, [active, containerRef]);
}
