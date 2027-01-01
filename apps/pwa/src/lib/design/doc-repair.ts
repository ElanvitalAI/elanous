// DOCS-BROKEN-FILE-HEALS — diagnose a broken document (reason, line, column), propose a repair for JSON kinds without touching the file,
// and refuse repairs for non-text files.
import type { DocKind } from '../../../../../src/design/docs/doc-kinds';
import { readDrawing } from './excalidraw-file';
import { readCanvas } from './json-canvas';

export interface DocRepairProposal {
  readonly text: string;
  readonly summary: string;
  readonly keptCount?: number;
}

export interface DocDiagnosis {
  readonly reason: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly binary: boolean;
  readonly repair: DocRepairProposal | null;
}

export interface DiffLine {
  readonly kind: 'same' | 'remove' | 'add';
  readonly text: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isThing = (value: unknown): value is Record<string, unknown> & { id: string; type: string } =>
  isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string';

const isCanvasNode = (value: unknown): boolean =>
  isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string'
  && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(value[key]));

const isCanvasEdge = (value: unknown): boolean =>
  isRecord(value) && typeof value.id === 'string' && typeof value.fromNode === 'string' && typeof value.toNode === 'string';

/** Non-printable control bytes (other than tab, LF, CR, VT, FF) mean the file is not text. */
export function isBinaryText(text: string): boolean {
  return /[\x00-\x08\x0E-\x1F]/u.test(text);
}

function lineColAt(text: string, index: number): { readonly line: number; readonly column: number } {
  const clamped = Math.max(0, Math.min(index, text.length));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < clamped; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: clamped - lastNewline };
}

/** Find a trailing comma outside strings that precedes `}` or `]`. Returns index of the comma or -1. */
function findTrailingComma(text: string): number {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/u.test(text[j]!)) j += 1;
      if (j < text.length && (text[j] === '}' || text[j] === ']')) return i;
    }
  }
  return -1;
}

/** Remove all trailing commas outside strings before `}` or `]`. */
function stripTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/u.test(text[j]!)) j += 1;
      if (j < text.length && (text[j] === '}' || text[j] === ']')) continue;
    }
    out += ch;
  }
  return out;
}

interface ScanState {
  readonly stack: readonly ('{' | '[')[];
  readonly inString: boolean;
  readonly stringStart: number;
  readonly truncated: boolean;
}

function scanJsonTail(text: string): ScanState {
  const stack: ('{' | '[')[] = [];
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; stringStart = i; continue; }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' && stack.at(-1) === '{') stack.pop();
    else if (ch === ']' && stack.at(-1) === '[') stack.pop();
  }
  const truncated = inString || stack.length > 0;
  return { stack, inString, stringStart, truncated };
}

function closeBrackets(stack: readonly ('{' | '[')[]): string {
  let out = '';
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    out += stack[i] === '{' ? '}' : ']';
  }
  return out;
}

/** Find the index of the last comma or opening brace/bracket at `targetDepth` (outside strings), or -1. */
function lastCutBefore(text: string, limit: number): number {
  let inString = false;
  let escaped = false;
  let lastDelimiter = -1;
  for (let i = 0; i < limit; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === ',' || ch === '{' || ch === '[') lastDelimiter = i;
  }
  return lastDelimiter;
}

/**
 * Attempt to repair truncated or trailing-comma JSON.
 * Drops any unclosed trailing element/property so only complete items remain, then closes open brackets.
 */
function repairJsonCandidate(text: string): unknown | null {
  const cleaned = stripTrailingCommas(text).trimEnd();
  try {
    return JSON.parse(cleaned);
  } catch { /* try closing truncated tail */ }

  const tail = scanJsonTail(cleaned);
  if (!tail.truncated) return null;

  // First try simply closing an open string (if any) and open brackets.
  const direct = `${cleaned}${tail.inString ? '"' : ''}${closeBrackets(tail.stack)}`;
  try {
    return JSON.parse(stripTrailingCommas(direct));
  } catch { /* trim back incomplete trailing member/element */ }

  // Walk backwards across delimiters (`,` / `{` / `[`) to drop the incomplete trailing piece.
  let limit = tail.inString ? tail.stringStart : cleaned.length;
  for (let step = 0; step < 32 && limit > 0; step += 1) { // not-policy: bounded backtrack across trailing tokens
    const cut = lastCutBefore(cleaned, limit);
    if (cut < 0) break;
    const ch = cleaned[cut]!;
    const prefix = ch === ',' ? cleaned.slice(0, cut) : cleaned.slice(0, cut + 1);
    const state = scanJsonTail(prefix);
    const candidate = `${stripTrailingCommas(prefix)}${closeBrackets(state.stack)}`;
    try {
      return JSON.parse(candidate);
    } catch {
      limit = cut;
    }
  }
  return null;
}

function validateAndFormatJson(kind: 'excalidraw' | 'canvas', parsed: unknown, originalText: string): DocRepairProposal | null {
  if (!isRecord(parsed)) return null;
  const indent = /\n( *)"/u.exec(originalText)?.[1]?.length ?? 2;

  if (kind === 'excalidraw') {
    if (parsed.type !== 'excalidraw' || !Array.isArray(parsed.elements)) return null;
    const seen = new Set<string>();
    const elements = parsed.elements.filter((el): el is Record<string, unknown> & { id: string; type: string } => {
      if (!isThing(el) || seen.has(el.id)) return false;
      seen.add(el.id);
      return true;
    });
    const out: Record<string, unknown> = { ...parsed, elements };
    if (parsed.appState !== undefined && !isRecord(parsed.appState)) out.appState = {};
    if (parsed.files !== undefined && !isRecord(parsed.files)) out.files = {};
    const text = `${JSON.stringify(out, null, indent)}\n`;
    if (!readDrawing(text)) return null;
    return { text, summary: 'Complete elements are kept and the drawing can be opened again.', keptCount: elements.length };
  }

  const nodes = Array.isArray(parsed.nodes) ? parsed.nodes.filter(isCanvasNode) : [];
  const edges = Array.isArray(parsed.edges) ? parsed.edges.filter(isCanvasEdge) : [];
  const out: Record<string, unknown> = { ...parsed, nodes, edges };
  const text = `${JSON.stringify(out, null, '\t')}\n`;
  if (!readCanvas(text)) return null;
  return { text, summary: 'Complete cards and arrows are kept and the canvas can be opened again.', keptCount: nodes.length };
}

function locateJsonError(text: string, error: unknown): { readonly line: number; readonly column: number; readonly kind: 'trailing-comma' | 'truncated' | 'syntax' } {
  const commaAt = findTrailingComma(text);
  if (commaAt >= 0) {
    const pos = lineColAt(text, commaAt);
    return { ...pos, kind: 'trailing-comma' };
  }
  const tail = scanJsonTail(text);
  if (tail.truncated) {
    const pos = lineColAt(text, text.trimEnd().length);
    return { ...pos, kind: 'truncated' };
  }
  const msg = error instanceof Error ? error.message : String(error);
  const lineCol = /line\s+(\d+)\s+column\s+(\d+)/iu.exec(msg);
  if (lineCol) return { line: Number(lineCol[1]), column: Number(lineCol[2]), kind: 'syntax' };
  const posMatch = /position\s+(\d+)/iu.exec(msg);
  if (posMatch) return { ...lineColAt(text, Number(posMatch[1])), kind: 'syntax' };
  return { line: 1, column: 1, kind: 'syntax' };
}

/**
 * Diagnose whether a document is broken. Returns `null` when the file is valid for its kind.
 */
export function diagnoseDoc(kind: DocKind, text: string): DocDiagnosis | null {
  if (isBinaryText(text)) {
    return {
      reason: 'This file is not text and cannot be opened here.',
      line: null,
      column: null,
      binary: true,
      repair: null,
    };
  }

  if (kind !== 'excalidraw' && kind !== 'canvas') {
    return null;
  }

  if (!text.trim()) return null;

  if (kind === 'excalidraw' && readDrawing(text)) return null;
  if (kind === 'canvas' && readCanvas(text)) return null;

  try {
    const parsed = JSON.parse(text);
    const repair = validateAndFormatJson(kind, parsed, text);
    return {
      reason: kind === 'excalidraw'
        ? 'This file is missing required drawing fields and cannot be opened.'
        : 'This file is missing required canvas fields and cannot be opened.',
      line: 1,
      column: 1,
      binary: false,
      repair,
    };
  } catch (error) {
    const loc = locateJsonError(text, error);
    const candidate = repairJsonCandidate(text);
    const repair = candidate ? validateAndFormatJson(kind, candidate, text) : null;
    const reason = loc.kind === 'trailing-comma'
      ? 'There is an extra comma that prevents reading this file.'
      : loc.kind === 'truncated'
        ? 'This file was cut off before it finished.'
        : 'This file has a syntax error and cannot be read.';
    return {
      reason,
      line: loc.line,
      column: loc.column,
      binary: false,
      repair,
    };
  }
}

export function diagnoseViewerCrash(kind: DocKind, text: string | null, error: unknown): DocDiagnosis {
  if (text !== null) {
    const diagnosed = diagnoseDoc(kind, text);
    if (diagnosed) return diagnosed;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const lineMatch = /\bline[: ]+(\d+)/iu.exec(msg);
  return {
    reason: kind === 'mermaid'
      ? 'This diagram has a syntax error and cannot be drawn.'
      : 'This file could not be opened because it is damaged.',
    line: lineMatch ? Number(lineMatch[1]) : null,
    column: null,
    binary: text === null,
    repair: null,
  };
}

/** Build a compact line diff between `before` and `after` for proposal preview. */
export function diffLines(before: string, after: string): readonly DiffLine[] {
  const a = before.split(/\r?\n/u);
  const b = after.split(/\r?\n/u);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA -= 1; endB -= 1; }

  const out: DiffLine[] = [];
  const contextStart = Math.max(0, start - 2); // not-policy: two context lines around the difference
  for (let i = contextStart; i < start; i += 1) out.push({ kind: 'same', text: a[i]! });
  for (let i = start; i <= endA; i += 1) out.push({ kind: 'remove', text: a[i]! });
  for (let i = start; i <= endB; i += 1) out.push({ kind: 'add', text: b[i]! });
  const contextEnd = Math.min(b.length - 1, endB + 2);
  for (let i = endB + 1; i <= contextEnd; i += 1) out.push({ kind: 'same', text: b[i]! });
  return out;
}

/** Backup path beside the original: `<name>.broken-<time>`. */
export function brokenBackupPath(path: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/gu, '').replace(/\.\d+Z$/u, 'Z');
  return `${path}.broken-${stamp}`;
}
