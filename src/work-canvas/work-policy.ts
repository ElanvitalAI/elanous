// DESKTOP-WORK-CANVAS — graphs/policies/work-canvas.yaml, parsed and checked. Every number and word table the organ event
// store, the artifacts ledger and the board projection use comes from that file; a malformed file throws here.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type BoardColumnId = 'todo' | 'doing' | 'review' | 'needs' | 'done';
export type CardStatus = 'waiting' | 'running' | 'needs-you' | 'failed' | 'verifying' | 'done';
export type NodeKind = 'llm' | 'code' | 'decision' | 'verify' | 'human' | 'unit' | 'autopsy';
export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'text';

export interface WorkCanvasPolicy {
  readonly store: { appendMaxEvents: number; requestMaxBytes: number; pageMax: number; waitMaxMs: number; listMax: number };
  readonly artifacts: {
    listMax: number;
    serveMaxBytes: number;
    icons: Readonly<Record<string, string>>;
    preview: Readonly<Record<PreviewKind, readonly string[]>>;
    mime: Readonly<Record<string, string>>;
  };
  readonly board: {
    columns: readonly { id: BoardColumnId; label: string; status: readonly CardStatus[] }[];
    kinds: readonly NodeKind[];
    toolKind: Readonly<Record<string, NodeKind>>;
    reviewKinds: readonly NodeKind[];
    fallbackColor: string;
    cardsPerColumnMax: number;
    logTextMax: number;
  };
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WORK_CANVAS_POLICY_PATH = resolve(repoRoot, 'graphs', 'policies', 'work-canvas.yaml');

const COLUMN_IDS: readonly BoardColumnId[] = ['todo', 'doing', 'review', 'needs', 'done'];
const STATUSES: readonly CardStatus[] = ['waiting', 'running', 'needs-you', 'failed', 'verifying', 'done'];
const KINDS: readonly NodeKind[] = ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'];
const PREVIEWS: readonly PreviewKind[] = ['image', 'video', 'audio', 'pdf', 'html', 'text'];

const fail = (where: string, what: string): never => { throw new Error(`work-canvas policy: ${where} ${what}`); };
const map = (v: unknown, where: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, 'must be a map');
const posInt = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = o[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(`${where}.${key}`, 'must be a positive integer');
};
const words = (v: unknown, where: string): string[] =>
  Array.isArray(v) && v.every((w) => typeof w === 'string' && w.length > 0) ? (v as string[]) : fail(where, 'must be a list of words');
const stringMap = (v: unknown, where: string): Record<string, string> => {
  const o = map(v, where);
  for (const [k, w] of Object.entries(o)) if (typeof w !== 'string' || !w) fail(`${where}.${k}`, 'must be a word');
  return o as Record<string, string>;
};
function oneOf<T extends string>(v: unknown, allowed: readonly T[], where: string): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fail(where, `must be one of ${allowed.join(', ')}`);
}

export function parseWorkCanvasPolicy(text: string): WorkCanvasPolicy {
  const doc = map(parseYaml(text), 'file');
  if (doc.version !== 1) fail('version', 'must be 1');
  const s = map(doc.store, 'store');
  const a = map(doc.artifacts, 'artifacts');
  const b = map(doc.board, 'board');
  const previewRaw = map(a.preview, 'artifacts.preview');
  const preview = {} as Record<PreviewKind, string[]>;
  for (const key of Object.keys(previewRaw)) preview[oneOf(key, PREVIEWS, `artifacts.preview.${key}`)] = words(previewRaw[key], `artifacts.preview.${key}`).map((w) => w.toLowerCase());
  for (const key of PREVIEWS) preview[key] ??= [];
  if (!Array.isArray(b.columns) || b.columns.length !== COLUMN_IDS.length) fail('board.columns', `must list the ${COLUMN_IDS.length} columns`);
  const columns = (b.columns as unknown[]).map((raw, i) => {
    const c = map(raw, `board.columns[${i}]`);
    const label = typeof c.label === 'string' && c.label ? c.label : fail(`board.columns[${i}].label`, 'must be a word');
    return { id: oneOf(c.id, COLUMN_IDS, `board.columns[${i}].id`), label, status: words(c.status, `board.columns[${i}].status`).map((w, j) => oneOf(w, STATUSES, `board.columns[${i}].status[${j}]`)) };
  });
  for (const status of STATUSES) if (!columns.some((c) => c.status.includes(status))) fail('board.columns', `leave status ${status} without a column`);
  const toolKindRaw = stringMap(b.toolKind, 'board.toolKind');
  const toolKind: Record<string, NodeKind> = {};
  for (const [tool, kind] of Object.entries(toolKindRaw)) toolKind[tool] = oneOf(kind, KINDS, `board.toolKind.${tool}`);
  const fallbackColor = typeof b.fallbackColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.fallbackColor) ? b.fallbackColor : fail('board.fallbackColor', 'must be #rrggbb');
  return {
    store: {
      appendMaxEvents: posInt(s, 'appendMaxEvents', 'store'),
      requestMaxBytes: posInt(s, 'requestMaxBytes', 'store'),
      pageMax: posInt(s, 'pageMax', 'store'),
      waitMaxMs: posInt(s, 'waitMaxMs', 'store'),
      listMax: posInt(s, 'listMax', 'store'),
    },
    artifacts: {
      listMax: posInt(a, 'listMax', 'artifacts'),
      serveMaxBytes: posInt(a, 'serveMaxBytes', 'artifacts'),
      icons: stringMap(a.icons, 'artifacts.icons'),
      preview,
      mime: stringMap(a.mime, 'artifacts.mime'),
    },
    board: {
      columns,
      kinds: words(b.kinds, 'board.kinds').map((w, i) => oneOf(w, KINDS, `board.kinds[${i}]`)),
      toolKind,
      reviewKinds: words(b.reviewKinds, 'board.reviewKinds').map((w, i) => oneOf(w, KINDS, `board.reviewKinds[${i}]`)),
      fallbackColor,
      cardsPerColumnMax: posInt(b, 'cardsPerColumnMax', 'board'),
      logTextMax: posInt(b, 'logTextMax', 'board'),
    },
  };
}

let cached: WorkCanvasPolicy | null = null;
export function workCanvasPolicy(): WorkCanvasPolicy {
  cached ??= parseWorkCanvasPolicy(readFileSync(WORK_CANVAS_POLICY_PATH, 'utf8'));
  return cached;
}
