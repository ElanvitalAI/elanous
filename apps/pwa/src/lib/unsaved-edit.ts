'use client';

// CHAT-OPENS-EVERY-SCREEN — an editor says it holds an edit that is not saved, so closing its screen from the chat asks first.
// Its own event, not `beforeunload`: Electron silently refuses to close a window whose page cancels that one.
// CLOSE-ASKS-WHEN-UNSURE — every page also watches the text a person types in it, so a screen whose author wrote no line still asks;
// a frame that cannot say (another origin, a page without the watch) is not known to be safe, so it asks too.
import { useEffect } from 'react';
import { BEFORE_UPDATE, UNSAVED_CHECK_EVENT } from './unsaved-check';

export { BEFORE_UPDATE, UNSAVED_CHECK_EVENT };
const KEPT = '[data-draft-kept], .xterm';
const WATCHED = '__elanousTypedTextWatched';

export function useUnsavedEdit(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved || typeof window === 'undefined') return; // drawn without a window (a test, another renderer): nobody can ask it
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener(UNSAVED_CHECK_EVENT, hold);
    return () => window.removeEventListener(UNSAVED_CHECK_EVENT, hold);
  }, [unsaved]);
}

/** Search boxes, passwords and pickers hold nothing a person would miss. */
const NOT_TEXT = new Set(['search', 'password', 'hidden', 'checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset']);
const textOf = (field: Element): string | null => {
  const tag = field.tagName;
  if (tag === 'TEXTAREA') return (field as HTMLTextAreaElement).value;
  if (tag === 'INPUT') return NOT_TEXT.has((field as HTMLInputElement).type) || field.getAttribute('role') === 'searchbox' ? null : (field as HTMLInputElement).value;
  return (field as HTMLElement).isContentEditable ? field.textContent ?? '' : null;
};

/** Remember what each field held before the person typed; a field that is still there with other text is an edit not saved. */
export function watchTypedText(target: Window): () => void {
  const before = new Map<Element, string>();
  const focused = (event: Event) => {
    const field = event.target as Element | null;
    const text = field?.tagName ? textOf(field) : null;
    if (field && text !== null && !before.has(field)) before.set(field, text);
  };
  const typed = new Set<Element>();
  const input = (event: Event) => { const field = event.target as Element | null; if (field?.tagName && textOf(field) !== null) typed.add(field); };
  const check = (event: Event) => {
    const comesBack = (event as CustomEvent).detail === BEFORE_UPDATE;
    for (const field of typed) {
      if (comesBack && field.closest(KEPT)) continue;
      if (!field.isConnected) { typed.delete(field); before.delete(field); continue; }
      if ((textOf(field) ?? '').trim() !== (before.get(field) ?? '').trim()) { event.preventDefault(); return; }
    }
  };
  target.document.addEventListener('focusin', focused, true);
  target.document.addEventListener('input', input, true);
  target.addEventListener(UNSAVED_CHECK_EVENT, check);
  (target as unknown as Record<string, unknown>)[WATCHED] = true;
  return () => {
    target.document.removeEventListener('focusin', focused, true);
    target.document.removeEventListener('input', input, true);
    target.removeEventListener(UNSAVED_CHECK_EVENT, check);
    delete (target as unknown as Record<string, unknown>)[WATCHED];
  };
}

/** In the root layout: every page of the app reports its own typed text. */
export function TypedTextWatch(): null {
  useEffect(() => watchTypedText(window), []);
  return null;
}

/** An editor in this frame holds an edit that is not saved, or the frame cannot say. No frame = nothing open to lose. */
export function frameHasUnsavedEdit(frame: { readonly contentWindow: Window | null } | null): boolean {
  const inner = frame?.contentWindow as (Window & typeof globalThis) | null | undefined;
  if (!inner) return false;
  try {
    if (!inner.dispatchEvent(new inner.Event(UNSAVED_CHECK_EVENT, { cancelable: true }))) return true;
    // Without the watch the page cannot say, unless it is still loading: nobody typed in it yet.
    return (inner as unknown as Record<string, unknown>)[WATCHED] !== true && inner.document.readyState === 'complete';
  } catch { return true; }
}
