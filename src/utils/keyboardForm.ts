import type React from 'react';

const FOCUSABLE_SELECTOR = [
  'input:not([type="hidden"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not(:disabled):not([readonly])',
  'select:not(:disabled)',
  'textarea:not(:disabled):not([readonly])',
].join(', ');

function isVisibleElement(el: HTMLElement): boolean {
  if (el.offsetParent !== null) return true;
  const rects = el.getClientRects();
  return Boolean(rects && rects.length > 0);
}

export function focusNextFormField(
  formEl: HTMLFormElement | null,
  currentEl: HTMLElement | null
): boolean {
  if (!formEl || !currentEl) return false;
  const candidates = Array.from(
    formEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter((el) => isVisibleElement(el) && el.tabIndex >= 0);

  const idx = candidates.indexOf(currentEl);
  if (idx >= 0 && idx < candidates.length - 1) {
    const next = candidates[idx + 1];
    next.focus();
    if (next instanceof HTMLInputElement && typeof next.select === 'function') {
      next.select();
    }
    return true;
  }

  const submitBtn = formEl.querySelector<HTMLButtonElement>(
    'button[type="submit"]:not(:disabled)'
  );
  if (submitBtn && isVisibleElement(submitBtn)) {
    submitBtn.focus();
    return true;
  }
  return false;
}

/**
 * Keyboard-first form Enter handler:
 * - Enter inside inputs/selects advances cleanly to the next field instead of prematurely submitting.
 * - Ctrl+Enter / Cmd+Enter or Ctrl+S / Cmd+S submits cleanly (or invokes onSaveShortcut).
 * - Shift+Enter in textarea preserves newline; Enter in buttons behaves normally.
 * - Opt-in direct submit on a specific input using data-enter-submit="true".
 */
export function handleFormEnterAdvance(
  e: React.KeyboardEvent<HTMLFormElement>,
  options?: { onSaveShortcut?: () => void }
): void {
  const key = e.key;
  if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 's') {
    e.preventDefault();
    if (options?.onSaveShortcut) {
      options.onSaveShortcut();
    } else {
      e.currentTarget.requestSubmit?.();
    }
    return;
  }

  if (key !== 'Enter' || e.defaultPrevented) return;

  const target = e.target as HTMLElement | null;
  if (!target) return;

  const tag = target.tagName.toUpperCase();
  if (tag === 'BUTTON' || tag === 'A') return;
  if (tag === 'TEXTAREA') {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (options?.onSaveShortcut) {
      options.onSaveShortcut();
    } else {
      e.currentTarget.requestSubmit?.();
    }
    return;
  }

  if (target.getAttribute('data-enter-submit') === 'true') {
    return;
  }

  if ((e.ctrlKey || e.metaKey) && key === 'Enter') {
    e.preventDefault();
    if (options?.onSaveShortcut) {
      options.onSaveShortcut();
    } else {
      e.currentTarget.requestSubmit?.();
    }
    return;
  }

  if (tag === 'INPUT' || tag === 'SELECT') {
    e.preventDefault();
    focusNextFormField(e.currentTarget, target);
  }
}

/**
 * Keyboard handler for invoice/document containers (div or section):
 * - Ctrl+S / Cmd+S saves without page save prompt.
 * - Enter inside standard inputs/selects never triggers accidental submission.
 */
export function handleDocumentKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  options?: { onSave?: () => void; onPrint?: () => void; onFocusProductSearch?: () => void; onFocusPartySelect?: () => void }
): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    e.stopPropagation();
    options?.onSave?.();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && options?.onPrint) {
    e.preventDefault();
    e.stopPropagation();
    options.onPrint();
    return;
  }
  if (e.key === 'F2' && options?.onFocusProductSearch) {
    e.preventDefault();
    e.stopPropagation();
    options.onFocusProductSearch();
    return;
  }
  if (e.key === 'F4' && options?.onFocusPartySelect) {
    e.preventDefault();
    e.stopPropagation();
    options.onFocusPartySelect();
  }
}
