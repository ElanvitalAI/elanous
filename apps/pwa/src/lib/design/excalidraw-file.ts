// DESIGN-DOC-EXCALIDRAW — a `.excalidraw` file as it lies in the project, and the way back into it.
//
// The drawing package fills in fields when it opens a file and leaves out what it does not know. Written back as it is, one new box would change
// every line of the file. So each thing on the board is compared with what it was right after opening: only what the person changed is written.

export type Thing = Readonly<Record<string, unknown>> & { readonly id: string; readonly type: string };
export interface DrawingFile {
  readonly raw: Readonly<Record<string, unknown>>;
  readonly elements: readonly Thing[];
  readonly appState: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, unknown>>;
  /** How the file is written: its own indent and last line. */
  readonly indent: number;
  readonly end: string;
}
export interface BoardNow {
  readonly elements: readonly Thing[];
  readonly appState: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, unknown>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isThing = (value: unknown): value is Thing => isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string';

/** null: this is not a drawing, or a damaged one. It is then never written. An empty file is a new drawing. */
export function readDrawing(text: string): DrawingFile | null {
  if (!text.trim()) return { raw: { type: 'excalidraw', version: 2, source: 'elanous' }, elements: [], appState: {}, files: {}, indent: 2, end: '\n' };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!isRecord(raw) || raw.type !== 'excalidraw' || !Array.isArray(raw.elements) || !raw.elements.every(isThing)) return null;
  if (new Set(raw.elements.map((one) => (one as Thing).id)).size !== raw.elements.length) return null; // two things of one name cannot be told apart again
  return {
    raw, elements: raw.elements, appState: isRecord(raw.appState) ? raw.appState : {}, files: isRecord(raw.files) ? raw.files : {},
    indent: /\n( *)"/u.exec(text)?.[1]?.length ?? 0, end: /\s*$/u.exec(text)![0],
  };
}

const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((one, i) => same(one, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
};

/** What the file says about one thing, with the fields that are other than right after opening. */
function back(raw: Thing, opened: Thing, now: Thing): Thing {
  const out: Record<string, unknown> = { ...raw };
  let changed = false;
  for (const key of new Set([...Object.keys(opened), ...Object.keys(now)])) {
    // The counters of the package move by themselves; they count only beside a real change.
    if (key === 'version' || key === 'versionNonce' || key === 'updated' || same(opened[key], now[key])) continue;
    changed = true;
    if (now[key] === undefined) delete out[key]; else out[key] = now[key];
  }
  if (!changed) return raw;
  for (const key of ['version', 'versionNonce', 'updated']) if (now[key] !== undefined) out[key] = now[key];
  return out as Thing;
}

/** Of the look of the board, only these belong to the file. */
const KEPT_LOOK = ['viewBackgroundColor', 'gridSize', 'gridStep', 'gridModeEnabled'] as const;

/**
 * The text of the file after the person's changes. `opened` = the board right after opening, before any change.
 * The same text comes back when nothing was changed.
 */
export function writeDrawing(file: DrawingFile, opened: BoardNow, now: BoardNow): string {
  const raws = new Map(file.elements.map((one) => [one.id, one])), before = new Map(opened.elements.map((one) => [one.id, one]));
  const there = new Set(now.elements.map((one) => one.id));
  const elements: Thing[] = [];
  for (const one of now.elements) {
    const raw = raws.get(one.id), was = before.get(one.id);
    if (raw && was) { if (one.isDeleted !== true || raw.isDeleted === true) elements.push(back(raw, was, one)); } else if (one.isDeleted !== true) elements.push(one);
  }
  // What the package could not show (a kind it does not know) is not lost by saving; it goes after the thing it stood behind.
  file.elements.forEach((raw, i) => {
    if (there.has(raw.id) || before.has(raw.id)) return;
    const at = file.elements.slice(0, i).reverse().map((one) => elements.findIndex((e) => e.id === one.id)).find((n) => n >= 0) ?? -1;
    elements.splice(at + 1, 0, raw);
  });
  const appState: Record<string, unknown> = { ...file.appState };
  for (const key of KEPT_LOOK) if (!same(opened.appState[key], now.appState[key])) appState[key] = now.appState[key];
  const files: Record<string, unknown> = { ...file.files }, used = new Set(elements.map((one) => one.fileId));
  for (const [id, picture] of Object.entries(now.files)) if (!Object.hasOwn(files, id) && used.has(id)) files[id] = picture;
  const { elements: _e, appState: _a, files: _f, ...rest } = file.raw;
  const raw = file.raw, out: Record<string, unknown> = 'elements' in raw ? { ...raw } : { ...rest };
  out.elements = elements;
  if ('appState' in raw || Object.keys(appState).length) out.appState = appState;
  if ('files' in raw || Object.keys(files).length) out.files = files;
  return `${JSON.stringify(out, null, file.indent)}${file.end}`;
}
