// Text that is typed and not saved yet stays in this browser, so that closing a window, a phone app or walking to another screen loses none of it.
// A draft keeps the version it was typed on: saving it over a file that changed since is refused, as for any other old text.
import { withProject } from './design-project';

export interface DocDraft {
  readonly text: string;
  readonly version: string;
}

const PREFIX = 'elanous.doc-draft:';
/** The same path in another project or space is another document. */
const key = (path: string): string => `${PREFIX}${withProject('')}:${path}`;

export function readDraft(path: string): DocDraft | null {
  try {
    const kept = JSON.parse(globalThis.localStorage?.getItem(key(path)) ?? 'null') as Partial<DocDraft> | null;
    return typeof kept?.text === 'string' && typeof kept.version === 'string' ? { text: kept.text, version: kept.version } : null;
  } catch {
    return null;
  }
}

/** false = this browser could not keep it (full, or storage is off). */
export function keepDraft(path: string, draft: DocDraft): boolean {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(key(path), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function dropDraft(path: string): void {
  try { globalThis.localStorage?.removeItem(key(path)); } catch { /* storage is optional */ }
}

export function hasDraft(path: string): boolean {
  return readDraft(path) !== null;
}
