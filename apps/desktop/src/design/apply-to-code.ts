import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { buildDesignSourceMap, validateDesignBoard, type DesignBoard } from './design-model.js';
import { noteRename } from '../../../../src/rtcu/recipe-renames.js';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { noteStep } from '../../../../src/rtcu/run-undo.js';
import { editToCode, layerFromCode, type RoundtripPorts } from '../../../../src/design/live-roundtrip.js';

export interface StylePatch { selector: string; properties: Record<string, string> }
export interface ApplyFile { project: string; file: string; undo?: { runId: string; note: (row: { id: string; runId: string; kind: 'file'; target: string; beforeHash: string; afterHash: string; handle: string; at: string }) => void } }
export interface ApplyResult { status: 'applied' | 'reverted' | 'unmatched' | 'rejected' | 'error'; reason: string; nextAction: string; id?: string; unmatched?: string[]; changedLines?: number[] }
export interface CssPlan { cssText: string; changedLines: number[]; unmatched: string[] }

function validate(patches: StylePatch[]): void {
  if (!Array.isArray(patches) || !patches.length) throw new Error('patches must be a nonempty array');
  const targets = new Set<string>();
  for (const patch of patches) {
    if (!patch || typeof patch.selector !== 'string' || !patch.selector.trim() || /[{};@]/.test(patch.selector) || !patch.properties || typeof patch.properties !== 'object' || Array.isArray(patch.properties) || !Object.keys(patch.properties).length) throw new Error('invalid patch');
    for (const [key, value] of Object.entries(patch.properties)) {
      if (!/^(?:--[a-zA-Z0-9_-]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/.test(key) || typeof value !== 'string' || !value.trim() || /url\s*\(|expression\s*\(|@import|[{};\\\x00-\x1f]|\/\*/i.test(value)) throw new Error('unsafe property or value');
      const target = `${patch.selector.trim()}\0${key.startsWith('--') ? key : key.toLowerCase()}`;
      if (targets.has(target)) throw new Error('duplicate patch target');
      targets.add(target);
      let quote = ''; let depth = 0;
      for (const c of value) {
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '(') depth++;
        else if (c === ')' && --depth < 0) throw new Error('unbalanced value');
      }
      if (quote || depth) throw new Error('unbalanced value');
    }
  }
}

// Find CSS punctuation only outside comments, strings, and parentheses.
function delimiters(text: string, start: number, end: number, wanted: string): number[] {
  const found: number[] = []; let quote = ''; let comment = false; let depth = 0;
  for (let i = start; i < end; i++) {
    const c = text[i]!; const n = text[i + 1];
    if (comment) { if (c === '*' && n === '/') { comment = false; i++; } continue; }
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '/' && n === '*') { comment = true; i++; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(' || c === '[') { depth++; continue; }
    if (c === ')' || c === ']') { if (--depth < 0) throw new Error('invalid CSS'); continue; }
    if (!depth && wanted.includes(c)) found.push(i);
  }
  if (quote || comment || depth) throw new Error('invalid CSS');
  return found;
}

export function planCssApply(cssText: string, patches: StylePatch[]): CssPlan {
  validate(patches);
  const edits: Array<{ start: number; end: number; value: string }> = [];
  const matched = new Set<number>();
  const tokens = delimiters(cssText, 0, cssText.length, '{}');
  const stack: Array<{ start: number; open: number; child: boolean }> = []; let segment = 0;
  for (const pos of tokens) {
    if (cssText[pos] === '{') { if (stack.length) stack[stack.length - 1]!.child = true; stack.push({ start: segment, open: pos, child: false }); segment = pos + 1; continue; }
    const rule = stack.pop(); if (!rule) throw new Error('invalid CSS');
    if (!rule.child) {
      const preludeEnd = delimiters(cssText, rule.start, rule.open, ';').at(-1);
      const selector = cssText.slice(preludeEnd === undefined ? rule.start : preludeEnd + 1, rule.open).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      for (let p = 0; p < patches.length; p++) {
        const patch = patches[p]!; if (selector !== patch.selector.trim()) continue;
        matched.add(p);
        const boundaries = [...delimiters(cssText, rule.open + 1, pos, ';'), pos]; let start = rule.open + 1;
        const remaining = new Map(Object.entries(patch.properties).map(([key, value]) => [key.startsWith('--') ? key : key.toLowerCase(), value]));
        const seen = new Set<string>();
        for (const end of boundaries) {
          const colon = delimiters(cssText, start, end, ':')[0];
          if (colon !== undefined) {
            const rawName = cssText.slice(start, colon).replace(/\/\*[\s\S]*?\*\//g, '').trim();
            const name = rawName.startsWith('--') ? rawName : rawName.toLowerCase();
            if (Object.keys(patch.properties).some(key => (key.startsWith('--') ? key : key.toLowerCase()) === name)) {
              if (seen.has(name)) throw new Error('duplicate target declaration');
              seen.add(name);
            }
            const value = remaining.get(name);
            if (value !== undefined) {
              const raw = cssText.slice(colon + 1, end);
              const leading = raw.match(/^(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*/)?.[0].length ?? 0;
              const trailing = raw.match(/(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*$/)?.[0].length ?? 0;
              const a = colon + 1 + leading; const b = Math.max(a, end - trailing);
              if (cssText.slice(a, b).includes('/*')) throw new Error('comment inside value cannot be safely replaced');
              if (cssText.slice(a, b) !== value) edits.push({ start: a, end: b, value });
              remaining.delete(name);
            }
          }
          start = end + 1;
        }
        if (remaining.size) {
          const body = cssText.slice(rule.open + 1, pos); const suffix = body.trim() && !body.trimEnd().endsWith(';') ? ';' : '';
          const addition = [...remaining].map(([k, v]) => ` ${k}: ${v};`).join('');
          const insertion = edits.find(edit => edit.start === pos && edit.end === pos);
          if (insertion) insertion.value += addition;
          else edits.push({ start: pos, end: pos, value: suffix + addition });
        }
      }
    }
    segment = pos + 1;
  }
  if (stack.length) throw new Error('invalid CSS');
  const sortedEdits = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sortedEdits.length; i++) {
    const previous = sortedEdits[i - 1]!; const current = sortedEdits[i]!;
    if (current.start < previous.end || current.start === previous.start) throw new Error('overlapping edits');
  }
  const unmatched = patches.filter((_, i) => !matched.has(i)).map(p => p.selector);
  const changedLines = [...new Set(edits.map(e => cssText.slice(0, e.start).split('\n').length))].sort((a, b) => a - b);
  let output = cssText;
  for (const edit of edits.sort((a, b) => b.start - a.start)) output = output.slice(0, edit.start) + edit.value + output.slice(edit.end);
  return { cssText: output, changedLines, unmatched };
}

function inside(root: string, path: string): boolean { const rel = relative(root, path); return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); }
function checked(root: string, path: string, createDirs = false): string {
  const target = resolve(root, path);
  if (!inside(root, target)) throw new Error('path outside project');
  let current = root; const parts = relative(root, target).split(sep);
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    if (!existsSync(current)) { if (createDirs && i < parts.length - 1) mkdirSync(current); else if (i < parts.length - 1) throw new Error('missing directory'); continue; }
    if (lstatSync(current).isSymbolicLink()) throw new Error('symbolic link in path');
    if (!inside(root, realpathSync(current))) throw new Error('path outside project');
  }
  return target;
}
function atomic(file: string, data: Buffer): void {
  const temp = join(dirname(file), `.design-${randomUUID()}.tmp`);
  try { writeFileSync(temp, data, { flag: 'wx', mode: lstatSync(file).mode & 0o777 }); renameSync(temp, file); }
  finally { try { unlinkSync(temp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
}
function failure(error: unknown): ApplyResult { return { status: 'rejected', reason: error instanceof Error ? error.message : 'invalid request', nextAction: 'Check the project, CSS path and patch, then retry.' }; }

export type DesignApplyPreview =
  | { status: 'ready'; file: string; selector: string; before: string; after: string; changedLines: number[] }
  | { status: 'rejected' | 'unmatched'; reason: string };

/** Prepare a read-only diff from the board's source map; never accept a renderer-supplied path. */
export function previewDesignApply(project: string, board: DesignBoard, dataEl: string, properties: Record<string, string>): DesignApplyPreview {
  try {
    if (!isAbsolute(project)) throw new Error('absolute project required');
    const validated = validateDesignBoard(board);
    if (!validated.ok) throw new Error('invalid design board');
    const entry = buildDesignSourceMap(validated.board)[dataEl];
    if (!entry?.source) return { status: 'unmatched', reason: 'element has no source anchor' };
    const root = realpathSync(project);
    const file = checked(root, entry.source.file);
    const stat = lstatSync(file);
    if (!file.endsWith('.css') || !stat.isFile()) throw new Error('target must be a CSS file');
    if (stat.size > 1024 * 1024) throw new Error('stylesheet is too large to preview');
    const original = readFileSync(file);
    const before = original.toString('utf8');
    if (original.includes(0) || !Buffer.from(before).equals(original)) throw new Error('CSS must be UTF-8 text');
    const patches = [{ selector: entry.source.selector, properties }];
    validate(patches);
    const plan = planCssApply(before, patches);
    if (plan.unmatched.length || plan.cssText === before) return { status: 'unmatched', reason: plan.unmatched.length ? 'selector not found' : 'no changes' };
    return { status: 'ready', file, selector: entry.source.selector, before, after: plan.cssText, changedLines: plan.changedLines };
  } catch (error) {
    return { status: 'rejected', reason: error instanceof Error ? error.message : 'invalid request' };
  }
}

export function applyToCode(input: ApplyFile, patches: StylePatch[], expected?: string): ApplyResult {
  try {
    validate(patches);
    if (!input || !isAbsolute(input.project) || !isAbsolute(input.file)) throw new Error('absolute project and file required');
    const logicalRoot = resolve(input.project); const logicalFile = resolve(input.file);
    if (!inside(logicalRoot, logicalFile)) throw new Error('path outside project');
    const root = realpathSync(logicalRoot); const file = checked(root, relative(logicalRoot, logicalFile));
    if (!file.endsWith('.css') || !lstatSync(file).isFile()) throw new Error('target must be a CSS file');
    const original = readFileSync(file); const text = original.toString('utf8');
    if (!Buffer.from(text).equals(original)) throw new Error('CSS must be UTF-8');
    if (expected !== undefined && text !== expected) return { status: 'rejected', reason: 'CSS conflict: file changed since preview', nextAction: 'Review the latest code before applying.' };
    const plan = planCssApply(text, patches);
    if (plan.unmatched.length) return { status: 'unmatched', reason: 'selector not found', nextAction: 'Choose a selector present in the file.', unmatched: plan.unmatched, changedLines: [] };
    if (plan.cssText === text) return { status: 'unmatched', reason: 'no changes', nextAction: 'Choose a different value.', unmatched: [], changedLines: [] };
    const id = randomUUID(); const base = `.elanous/design/apply-backup/${id}`;
    const backup = checked(root, `${base}.css`, true); const metadata = checked(root, `${base}.json`);
    writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
    writeFileSync(metadata, JSON.stringify({ file: relative(root, file), appliedHash: createHash('sha256').update(plan.cssText).digest('hex') }), { flag: 'wx', mode: 0o600 });
    if (input.undo) input.undo.note({
      id, runId: input.undo.runId, kind: 'file', target: file,
      beforeHash: createHash('sha256').update(original).digest('hex'),
      afterHash: createHash('sha256').update(plan.cssText).digest('hex'),
      handle: JSON.stringify({ project: root, id }), at: new Date().toISOString(),
    });
    atomic(file, Buffer.from(plan.cssText));
    return { status: 'applied', reason: 'CSS updated', nextAction: 'Use the backup ID to revert if needed.', id, unmatched: [], changedLines: plan.changedLines };
  } catch (error) { return failure(error); }
}

/** Re-read only the source-mapped CSS file inside the linked project. */
export function rereadDesignLayer(project: string, board: DesignBoard, dataEl: string): DesignBoard {
  if (!isAbsolute(project)) throw new Error('absolute project required');
  const validated = validateDesignBoard(board);
  if (!validated.ok) throw new Error('invalid design board');
  const source = buildDesignSourceMap(validated.board)[dataEl]?.source;
  if (!source) throw new Error('element has no source anchor');
  const file = checked(realpathSync(project), source.file);
  if (!file.endsWith('.css') || !lstatSync(file).isFile()) throw new Error('target must be a CSS file');
  const next = layerFromCode(validated.board, dataEl, readFileSync(file, 'utf8'));
  if (next === validated.board) throw new Error('CSS radius could not be read unambiguously');
  return next;
}

/** Use the existing file writer and preview, with a caller-provided browser device. */
export function applyDesignRoundtrip(project: string, board: DesignBoard, dataEl: string, properties: Record<string, string>, browser: Pick<RoundtripPorts, 'reload' | 'computed'>) {
  return editToCode({
    read: file => readFileSync(file, 'utf8'),
    preview: (current, element, styles) => previewDesignApply(project, current, element, styles),
    apply: (file, patches, expected) => applyToCode(file, patches, expected),
    ...browser,
  }, project, board, dataEl, properties);
}

export function revertApply(project: string, id: string): ApplyResult {
  try {
    if (!isAbsolute(project) || typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('invalid project or backup ID');
    const root = realpathSync(project); const base = `.elanous/design/apply-backup/${id}`;
    const backup = checked(root, `${base}.css`); const metadata = checked(root, `${base}.json`);
    if (!lstatSync(backup).isFile() || !lstatSync(metadata).isFile()) throw new Error('invalid backup');
    const info: unknown = JSON.parse(readFileSync(metadata, 'utf8'));
    if (!info || typeof info !== 'object' || !('file' in info) || typeof info.file !== 'string' || isAbsolute(info.file)) throw new Error('invalid backup metadata');
    if (!('appliedHash' in info) || typeof info.appliedHash !== 'string' || !/^[0-9a-f]{64}$/.test(info.appliedHash)) throw new Error('invalid backup metadata');
    const file = checked(root, info.file);
    if (!file.endsWith('.css') || !lstatSync(file).isFile()) throw new Error('invalid restore target');
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== info.appliedHash) return { status: 'rejected', reason: 'restore conflict: CSS changed since apply', nextAction: 'Review the current CSS and backup before restoring.', id };
    atomic(file, readFileSync(backup));
    return { status: 'reverted', reason: 'original CSS restored', nextAction: 'Review the restored file.', id };
  } catch (error) { return failure(error); }
}

export function handleApplyToCodeEvent(event: unknown, undoRoot = join(effectiveInstanceRoot(), 'rtcu')): ApplyResult {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'design.apply.code.requested' || !('project' in event) || typeof event.project !== 'string' || !('file' in event) || typeof event.file !== 'string' || !('patches' in event)) return failure(new Error('invalid event'));
  const runId = 'runId' in event ? event.runId : undefined;
  if (runId !== undefined && (typeof runId !== 'string' || !runId.trim() || runId.length > 256)) return failure(new Error('invalid run id'));
  return applyToCode({ project: event.project, file: event.file, ...(typeof runId === 'string' ? { undo: { runId, note: row => noteStep(undoRoot, row) } } : {}) }, event.patches as StylePatch[]);
}

export interface PickBounds { x: number; y: number; width: number; height: number }
export interface DesignPick { dataEl: string; bounds: PickBounds }
export interface PickOverlay { selector: string; label: string; text?: string; bounds: PickBounds }
export interface PickResult {
  status: 'picked' | 'unmapped' | 'rejected'; reason: string; nextAction: string;
  dataEl?: string; frameId?: string; layerId?: string; overlay?: PickOverlay;
  sourceAnchor: { file: string; selector: string } | null;
}
export interface DesignPickEventResult { pick: PickResult; apply?: ApplyResult }

/** Resolve an element picked in the desktop renderer (data-el + bounds) to an overlay target and its CSS source anchor (§12 ⑥). */
export function pickDesignElement(input: { project: string; board: DesignBoard }, pick: DesignPick): PickResult {
  const rejected = (reason: string): PickResult => ({ status: 'rejected', reason, nextAction: 'Pick an element with a valid data-el inside the renderer, then retry.', sourceAnchor: null });
  if (!input || !isAbsolute(input.project)) return rejected('absolute project required');
  if (!pick || typeof pick.dataEl !== 'string' || !/^[A-Za-z0-9_.:-]+$/.test(pick.dataEl)) return rejected('invalid data-el');
  const b = pick.bounds;
  if (!b || ![b.x, b.y, b.width, b.height].every(n => typeof n === 'number' && Number.isFinite(n)) || b.width < 0 || b.height < 0) return rejected('invalid bounds');
  const entry = buildDesignSourceMap(input.board)[pick.dataEl];
  if (!entry) return { status: 'unmapped', reason: 'data-el not found in design board', nextAction: 'Name the element with a data-el that exists in the design board.', dataEl: pick.dataEl, sourceAnchor: null };
  const overlay: PickOverlay = { selector: `[data-el="${pick.dataEl}"]`, label: `${entry.layerName} · ${pick.dataEl}`, ...(entry.layerText !== undefined ? { text: entry.layerText } : {}), bounds: { x: b.x, y: b.y, width: b.width, height: b.height } };
  const sourceAnchor = entry.source ? { file: join(resolve(input.project), entry.source.file), selector: entry.source.selector } : null;
  return {
    status: 'picked',
    reason: sourceAnchor ? 'element mapped to design layer and source' : 'element mapped to design layer without source anchor',
    nextAction: sourceAnchor ? 'Edit properties, preview the overlay, then apply to code.' : 'Preview the overlay; link a CSS source to apply to code.',
    dataEl: pick.dataEl, frameId: entry.frameId, layerId: entry.layerId, overlay, sourceAnchor,
  };
}

/** Write property edits for a picked element to its mapped CSS rule; picks without a source anchor never write. */
export function applyPickedEdit(project: string, pick: PickResult, properties: Record<string, string>): ApplyResult {
  if (!pick || pick.status !== 'picked' || !pick.sourceAnchor) {
    return { status: 'unmatched', reason: 'picked element has no source anchor', nextAction: 'Link the design layer to a CSS file and selector (source map), then retry.', unmatched: [pick?.dataEl ?? ''], changedLines: [] };
  }
  return applyToCode({ project, file: pick.sourceAnchor.file }, [{ selector: pick.sourceAnchor.selector, properties }]);
}

// Explicit, narrow text edit: only a single literal button with this data-el is supported.
// CSS source anchors do not identify markup, so callers must supply the markup file and old text.
export function previewTextRename(project: string, board: DesignBoard, dataEl: string, raw: unknown): { file: string; before: string; after: string; oldName: string; newName: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid text edit');
  const { file: source, oldName } = raw as Record<string, unknown>;
  const newName = buildDesignSourceMap(board)[dataEl]?.layerText;
  if (typeof source !== 'string' || typeof oldName !== 'string' || !newName || oldName === newName ||
      !/^[\w.-]+$/.test(dataEl) || !oldName.trim() || /[<>&]/.test(oldName + newName)) throw new Error('invalid text edit');
  const root = realpathSync(project);
  const file = checked(root, source);
  if (!file.endsWith('.html') || !lstatSync(file).isFile()) throw new Error('text source must be an HTML file');
  const original = readFileSync(file);
  const text = original.toString('utf8');
  if (!Buffer.from(text).equals(original)) throw new Error('HTML must be UTF-8');
  const before = `<button data-el="${dataEl}">${oldName}</button>`;
  if (text.split(`data-el="${dataEl}"`).length !== 2 || text.split(before).length !== 2) throw new Error('text source is missing or ambiguous');
  return { file, before: text, after: text.replace(before, `<button data-el="${dataEl}">${newName}</button>`), oldName, newName };
}

function applyTextRename(project: string, board: DesignBoard, dataEl: string, raw: unknown): void {
  const root = realpathSync(project);
  const plan = previewTextRename(root, board, dataEl, raw);
  checked(root, '.elanous/design/renames.json', true);
  atomic(plan.file, Buffer.from(plan.after));
  try { noteRename(root, { dataEl, oldName: plan.oldName, newName: plan.newName, boardId: board.id, at: new Date().toISOString() }); }
  catch (error) { atomic(plan.file, Buffer.from(plan.before)); throw error; }
}

export function handleDesignPickEvent(event: unknown): DesignPickEventResult {
  const reject = (reason: string): DesignPickEventResult => ({ pick: { status: 'rejected', reason, nextAction: 'Send a design.pick.requested event with project, board, dataEl and bounds.', sourceAnchor: null } });
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'design.pick.requested' || !('project' in event) || typeof event.project !== 'string' || !('dataEl' in event) || typeof event.dataEl !== 'string' || !('bounds' in event) || !('board' in event)) return reject('invalid event');
  const board = validateDesignBoard(event.board);
  if (!board.ok) return reject(`invalid design board: ${board.errors.join('; ')}`);
  const pick = pickDesignElement({ project: event.project, board: board.board }, { dataEl: event.dataEl, bounds: event.bounds as PickBounds });
  if (!('properties' in event) || event.properties === undefined) return { pick };
  const apply = applyPickedEdit(event.project, pick, event.properties as Record<string, string>);
  if (apply.status === 'applied' && 'textEdit' in event && event.textEdit !== undefined) {
    try { applyTextRename(event.project, board.board, event.dataEl, event.textEdit); }
    catch (error) {
      const reverted = apply.id ? revertApply(event.project, apply.id) : null;
      if (reverted?.status !== 'reverted') return { pick, apply: { status: 'error', reason: `Text edit failed and CSS rollback failed: ${reverted?.reason ?? 'missing backup'}`, nextAction: 'Review the CSS and backup before retrying.', id: apply.id } };
      return { pick, apply: failure(error) };
    }
  }
  return { pick, apply };
}
