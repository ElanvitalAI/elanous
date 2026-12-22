// BROWSER-ASK-ABOUT-SELECTION — the desktop browser pane hands a page selection (text or link/image/page URL) to the chat
// as ONE attachment chip: a local note (masked, bounded), replacing any earlier selection chip. Never a password.
import comparison from '../../../../graphs/policies/browser-comparison.json';
import { maskSecrets, type LocalNote } from './local-note-attach';

export const BROWSER_SELECTION_EVENT = 'elanous:browser-selection';
export const BROWSER_SELECTION_MAX_CHARS = 1000;
/** A picked element carries its selector, box, styles and HTML — a larger, still bounded, chip. */
export const BROWSER_ELEMENT_MAX_CHARS = 8000;
export const BROWSER_SELECTION_ID_PREFIX = 'local-sel-';

export type BrowserSelectionDetail = { text?: unknown; url?: unknown; kind?: unknown };

/** null = nothing to attach (empty / malformed / password). */
export function browserSelectionNote(detail: BrowserSelectionDetail | null | undefined, now = Date.now()): LocalNote | null {
  if (!detail || typeof detail.text !== 'string' || detail.kind === 'password') return null;
  const raw = detail.text.trim();
  if (!raw) return null;
  const max = detail.kind === 'comparison' ? comparison.maxChars
    : detail.kind === 'element' ? BROWSER_ELEMENT_MAX_CHARS : BROWSER_SELECTION_MAX_CHARS;
  // Mask BEFORE cutting: a cut can leave a half secret that no pattern matches. The raw input is capped first so masking stays cheap.
  if (detail.kind === 'comparison' && raw.length > max) return null;
  const masked = maskSecrets(detail.kind === 'comparison' ? raw : raw.slice(0, max * 4));
  if (detail.kind === 'comparison' && masked.length > max) return null;
  const text = masked.length > max ? `${masked.slice(0, max)}…` : masked;
  let host = '';
  try { host = new URL(String(detail.url ?? '')).hostname; } catch { /* no page host */ }
  const label = detail.kind === 'element' ? text.split('\n').find((l) => l.startsWith('selector:'))?.slice(10, 40) ?? 'element' : text.replace(/\s+/g, ' ').slice(0, 24);
  return {
    text: `${host ? `${host}\n` : ''}${text}`,
    meta: {
      id: `${BROWSER_SELECTION_ID_PREFIX}${now}`,
      filename: `${detail.kind === 'element' ? 'Element' : detail.kind === 'table' ? 'Table' : 'Selection'}${host ? ` · ${host}` : ''} · ${label}`,
      mediaType: 'text/plain',
      size: new TextEncoder().encode(text).length,
      downloadUrl: '',
      createdAt: now,
    },
  };
}

export const isBrowserSelectionId = (id: string): boolean => id.startsWith(BROWSER_SELECTION_ID_PREFIX);

/** Pure chip replacement: the new chip's meta joins `pending` (any earlier selection/element chip leaves), and `texts` follows. */
export function applyBrowserSelection<M extends { id: string }>(
  detail: BrowserSelectionDetail | null | undefined, pending: readonly M[], texts: Map<string, string>, toMeta: (note: LocalNote) => M,
): M[] | null {
  const note = browserSelectionNote(detail);
  if (!note) return null;
  for (const id of [...texts.keys()]) if (isBrowserSelectionId(id)) texts.delete(id);
  texts.set(note.meta.id, note.text);
  return [...pending.filter((e) => !isBrowserSelectionId(e.id)), toMeta(note)];
}
