// DESKTOP-CHAT-RICH-WIDGETS round 2 (대표 12-06 18:2x «decide inside the chat; click only for what needs high resolution») —
// the shared pieces a capture widget is made of: value chips (price · date · number · table · text), the key-region crop
// of the capture, and the source line. Pure half (no React here; tests read it directly).
//
// Where the values come from: the tool's own structured result — `values: [{ kind, value, label?, box?, rows? }]` with an
// optional `capture` (the screenshot the boxes refer to) and `source` (the page). The chat never guesses values out of
// text: no structured values, no chips. The in-chat browser card (DESKTOP-SIMPLE-MODE) plugs the same pieces into its
// card; any other tool that returns values (an extract, a scrape) gets the found-values card.

export type ValueKind = 'price' | 'date' | 'number' | 'table' | 'text';
const KINDS: ReadonlySet<string> = new Set(['price', 'date', 'number', 'table', 'text']);

/** A region of the capture, in the capture's own pixels. */
export interface Box { x: number; y: number; w: number; h: number }

export interface ValueChip {
  kind: ValueKind;
  /** What it is («Booth price», «Event date») — optional. */
  label?: string;
  /** The value as the page shows it («₩2,400,000», «2027-01-04»); a table chip reads «N rows». */
  value: string;
  /** Where on the capture it was read — the crop frames these. */
  box?: Box;
  /** Table chips: the cells (first row = header). */
  rows?: string[][];
}

export interface FoundSource { url: string; title?: string }

export interface FoundValues {
  chips: ValueChip[];
  /** The capture the boxes refer to (http(s) or data:image URL) and its size when the tool said it. */
  capture?: { src: string; width?: number; height?: number };
  source?: FoundSource;
}

/** Chips shown before «+N more». Defaults in code (no option). */
export const CHIPS_SHOWN = 6;
/** Air around the key region, in capture pixels. */
export const CROP_PAD = 16;
/** The crop never gets thinner than this (a one-line price still shows its neighbourhood). */
export const CROP_MIN_HEIGHT = 120;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

function boxOf(v: unknown): Box | undefined {
  const r = rec(v);
  if (!r) return undefined;
  const [x, y, w, h] = [num(r.x), num(r.y), num(r.w ?? r.width), num(r.h ?? r.height)];
  if (x === undefined || y === undefined || w === undefined || h === undefined || w <= 0 || h <= 0) return undefined;
  return { x, y, w, h };
}

function chipOf(v: unknown): ValueChip | null {
  const r = rec(v);
  const kind = str(r?.kind);
  if (!r || !kind || !KINDS.has(kind)) return null;
  const label = str(r.label);
  const box = boxOf(r.box);
  if (kind === 'table') {
    const rows = Array.isArray(r.rows) ? r.rows.filter(Array.isArray).map((row) => (row as unknown[]).map((c) => (c == null ? '' : String(c)))) : [];
    if (rows.length < 2) return null;
    return { kind: 'table', value: `${rows.length - 1} ${rows.length === 2 ? 'row' : 'rows'}`, rows, ...(label ? { label } : {}), ...(box ? { box } : {}) };
  }
  const value = str(r.value) ?? (num(r.value) !== undefined ? String(r.value) : undefined);
  if (!value) return null;
  return { kind: kind as ValueKind, value, ...(label ? { label } : {}), ...(box ? { box } : {}) };
}

const SAFE_IMAGE = /^(https?:\/\/|data:image\/(png|jpeg|webp|gif);base64,)/i;

/** A tool result → its found values (null when it carries none). Looks at the result, its `structured` /
 *  `structuredContent` envelope, and one level of `content[]` resources. */
export function foundValuesFromOutput(raw: unknown): FoundValues | null {
  const candidates: unknown[] = [];
  const top = rec(raw);
  if (top) {
    candidates.push(top, top.structured, top.structuredContent);
    if (Array.isArray(top.content)) for (const c of top.content) candidates.push(rec(c)?.structured, rec(c)?.structuredContent);
  }
  for (const cand of candidates) {
    const r = rec(cand);
    if (!r || !Array.isArray(r.values)) continue;
    const chips = r.values.map(chipOf).filter((c): c is ValueChip => c !== null);
    if (chips.length === 0) continue;
    const cap = rec(r.capture);
    const capSrc = str(cap?.src) ?? str(r.capture);
    const src = rec(r.source);
    const url = str(src?.url) ?? str(r.url);
    const title = str(src?.title) ?? str(r.title);
    const width = num(cap?.width);
    const height = num(cap?.height);
    return {
      chips,
      ...(capSrc && SAFE_IMAGE.test(capSrc) ? { capture: { src: capSrc, ...(width ? { width } : {}), ...(height ? { height } : {}) } } : {}),
      ...(url && /^https?:\/\//i.test(url) ? { source: { url, ...(title ? { title } : {}) } } : {}),
    };
  }
  return null;
}

/** The key region: every chip's box joined, padded, kept inside the capture, never thinner than CROP_MIN_HEIGHT.
 *  Null when no chip says where it was read (the card then shows the top of the capture). Needs the capture's real size
 *  (the tool's, or the loaded picture's) — never guessed. */
export function keyRegion(chips: readonly ValueChip[], capture: { width: number; height: number }): Box | null {
  const boxes = chips.map((c) => c.box).filter((b): b is Box => !!b);
  if (boxes.length === 0) return null;
  const capW = capture.width;
  const capH = capture.height;
  let x0 = Math.min(...boxes.map((b) => b.x)) - CROP_PAD;
  let y0 = Math.min(...boxes.map((b) => b.y)) - CROP_PAD;
  let x1 = Math.max(...boxes.map((b) => b.x + b.w)) + CROP_PAD;
  let y1 = Math.max(...boxes.map((b) => b.y + b.h)) + CROP_PAD;
  if (y1 - y0 < CROP_MIN_HEIGHT) { const grow = (CROP_MIN_HEIGHT - (y1 - y0)) / 2; y0 -= grow; y1 += grow; }
  if (y0 < 0) { y1 -= y0; y0 = 0; }
  if (y1 > capH) { y0 = Math.max(0, y0 - (y1 - capH)); y1 = capH; }
  x0 = Math.max(0, x0); x1 = Math.min(capW, x1);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
}

/** CSS for showing only `crop` of a capture `captureWidth` pixels wide, in a box as wide as the card: the frame keeps the
 *  crop's aspect ratio; the picture is scaled and shifted so the crop fills it. */
export function cropStyle(crop: Box, captureWidth: number): { frame: { aspectRatio: string }; image: { width: string; left: string; top: string } } {
  const pct = (n: number) => `${Math.round(n * 1e4) / 100}%`;
  return {
    frame: { aspectRatio: `${crop.w} / ${crop.h}` },
    image: { width: pct(captureWidth / crop.w), left: pct(-crop.x / crop.w), top: pct(-crop.y / crop.h) },
  };
}

/** The source line: the page title (or host) and the host. */
export function sourceWords(source: FoundSource): { title: string; host: string } {
  let host = source.url;
  try { host = new URL(source.url).host || source.url; } catch { /* keep the address */ }
  return { title: source.title ?? host, host };
}
