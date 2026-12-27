// CANVAS-EDIT-DIFF (0.4.12 P1 · 내부 문서 `WORKFLOW-CANVAS` §5·§7·§8) — every canvas edit is a v2 diff;
// apply = one new version hash ⊕ one append-only ledger row (who · what · why · rollback); any row can be rolled back.
//
// Reuse, not a new store: the version snapshot · active pointer · `eln graph rollback` are the GRAPH-PUBLISH-ROLLBACK
// store (src/graph-runner/graph-publish.ts · graphs/policies/graph-publish-rollback.yaml). A snapshot is published under
// version = its semantic hash, so `eln graph rollback <id> --to <hash>` restores any row from the CLI too.
// The version hash is the lowered template's `graphVersionHash` (lowerGraphV2 → ledgerExtensions.graphHash) — layout
// coordinates live in the side layout file (§5 ②) and never reach it, so a coordinates-only edit makes no new version.
// The history ledger carries no execution meaning; runs keep reading the snapshot they pinned (E1 · §8 «판 고정»).
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import {
  getActiveGraphVersion,
  loadGraphPublishPolicy,
  publishGraphVersion,
  rollbackGraphVersion,
  type GraphPublishPolicy,
} from '../../graph-runner/graph-publish.js';
import { lowerGraphV2 } from '../lower.js';
import { lintWeaveHumanDoors, validateGraphV2AgainstSchema } from '../schema.js';
import { readSpacePolicyLock, spaceLockIssuesForSource, spacePolicyLockPath } from '../space-scope-lock.js';

// ─── v2 diff ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A path segment: an object key, or `{ id }` for an element of an id-keyed array (nodes, units …). */
export type V2DiffSegment = string | { readonly id: string };

export type V2DiffOp =
  | { readonly op: 'add'; readonly path: readonly V2DiffSegment[]; readonly value: unknown }
  | { readonly op: 'remove'; readonly path: readonly V2DiffSegment[]; readonly before: unknown }
  | { readonly op: 'replace'; readonly path: readonly V2DiffSegment[]; readonly before: unknown; readonly value: unknown }
  /** Element order of an id-keyed array after add/remove (keeps `apply(base, diff)` byte-equal to the edited doc). */
  | { readonly op: 'order'; readonly path: readonly V2DiffSegment[]; readonly ids: readonly string[] };

export interface V2Diff {
  readonly format: 'graph-v2-diff@1';
  readonly ops: readonly V2DiffOp[];
}

type Json = unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function idKeyed(value: unknown): value is Array<Record<string, unknown> & { id: string }> {
  if (!Array.isArray(value) || value.length === 0) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

function stableJson(value: Json): string {
  const sort = (v: Json): Json => Array.isArray(v)
    ? v.map(sort)
    : isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(value));
}

function sameJson(a: Json, b: Json): boolean {
  return stableJson(a) === stableJson(b);
}

function diffInto(ops: V2DiffOp[], path: V2DiffSegment[], before: Json, after: Json): void {
  if (sameJson(before, after)) return;
  if (isRecord(before) && isRecord(after)) {
    for (const key of Object.keys(before)) {
      if (!(key in after)) ops.push({ op: 'remove', path: [...path, key], before: before[key] });
    }
    for (const key of Object.keys(after)) {
      if (!(key in before)) ops.push({ op: 'add', path: [...path, key], value: after[key] });
      else diffInto(ops, [...path, key], before[key], after[key]);
    }
    return;
  }
  // An id-keyed array (or one side empty and the other id-keyed) diffs by element id; any other array is replaced whole.
  const keyedPair = (idKeyed(before) || (Array.isArray(before) && before.length === 0))
    && (idKeyed(after) || (Array.isArray(after) && after.length === 0));
  if (Array.isArray(before) && Array.isArray(after) && keyedPair && (before.length > 0 || after.length > 0)) {
    const b = before as Array<{ id: string }>;
    const a = after as Array<{ id: string }>;
    const afterById = new Map(a.map((item) => [item.id, item]));
    const beforeById = new Map(b.map((item) => [item.id, item]));
    for (const item of b) if (!afterById.has(item.id)) ops.push({ op: 'remove', path: [...path, { id: item.id }], before: item });
    for (const item of a) {
      const prev = beforeById.get(item.id);
      if (!prev) ops.push({ op: 'add', path: [...path, { id: item.id }], value: item });
      else diffInto(ops, [...path, { id: item.id }], prev, item);
    }
    const kept = b.filter((item) => afterById.has(item.id)).map((item) => item.id);
    const appended = [...kept, ...a.filter((item) => !beforeById.has(item.id)).map((item) => item.id)];
    const target = a.map((item) => item.id);
    if (appended.join('\u0000') !== target.join('\u0000')) ops.push({ op: 'order', path, ids: target });
    return;
  }
  ops.push({ op: 'replace', path, before, value: after });
}

/** Structural diff of two graph-v2 documents (parsed YAML). Deterministic; `applyV2Diff(before, diff)` equals `after`. */
export function diffGraphV2(before: Json, after: Json): V2Diff {
  const ops: V2DiffOp[] = [];
  diffInto(ops, [], before, after);
  return { format: 'graph-v2-diff@1', ops };
}

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}

function child(container: unknown, seg: V2DiffSegment): unknown {
  if (typeof seg === 'string') return isRecord(container) ? container[seg] : undefined;
  return Array.isArray(container) ? container.find((item) => isRecord(item) && item.id === seg.id) : undefined;
}

function segLabel(seg: V2DiffSegment): string {
  return typeof seg === 'string' ? seg : `[id=${seg.id}]`;
}

export function formatV2DiffPath(path: readonly V2DiffSegment[]): string {
  return path.length === 0 ? '<root>' : path.map(segLabel).join('.').replace(/\.\[/g, '[');
}

/** Apply a v2 diff to a document. Throws on a path that does not exist where the diff expects it. */
export function applyV2Diff(doc: Json, diff: V2Diff): Json {
  let root = clone(doc);
  for (const op of diff.ops) {
    if (op.path.length === 0) {
      if (op.op !== 'replace') throw new Error(`v2 diff: ${op.op} at <root> is not allowed`);
      root = clone(op.value);
      continue;
    }
    const parentPath = op.path.slice(0, -1);
    const last = op.path[op.path.length - 1];
    let parent: unknown = root;
    for (const seg of parentPath) parent = child(parent, seg);
    if (op.op === 'order') {
      const arr = child(parent, last as V2DiffSegment);
      if (!Array.isArray(arr)) throw new Error(`v2 diff: order target missing at ${formatV2DiffPath(op.path)}`);
      const byId = new Map(arr.map((item) => [(item as { id: string }).id, item]));
      if (byId.size !== op.ids.length || op.ids.some((id) => !byId.has(id))) throw new Error(`v2 diff: order ids mismatch at ${formatV2DiffPath(op.path)}`);
      arr.splice(0, arr.length, ...op.ids.map((id) => byId.get(id)));
      continue;
    }
    if (typeof last === 'string') {
      if (!isRecord(parent)) throw new Error(`v2 diff: no object at ${formatV2DiffPath(parentPath)}`);
      if (op.op === 'remove') {
        if (!(last in parent)) throw new Error(`v2 diff: remove of missing ${formatV2DiffPath(op.path)}`);
        delete parent[last];
      } else {
        if (op.op === 'add' && last in parent) throw new Error(`v2 diff: add over existing ${formatV2DiffPath(op.path)}`);
        if (op.op === 'replace' && !(last in parent)) throw new Error(`v2 diff: replace of missing ${formatV2DiffPath(op.path)}`);
        parent[last] = clone(op.value);
      }
      continue;
    }
    // id-keyed array element: the parent of `{ id }` is the array itself.
    let arr = parent;
    if (op.op === 'add' && arr === undefined && parentPath.length > 0) {
      // An add into an array that the same diff just emptied keeps working; a missing array is created.
      let holder: unknown = root;
      for (const seg of parentPath.slice(0, -1)) holder = child(holder, seg);
      const key = parentPath[parentPath.length - 1];
      if (isRecord(holder) && typeof key === 'string') { holder[key] = []; arr = holder[key]; }
    }
    if (!Array.isArray(arr)) throw new Error(`v2 diff: no array at ${formatV2DiffPath(parentPath)}`);
    const index = arr.findIndex((item) => isRecord(item) && item.id === last.id);
    if (op.op === 'add') {
      if (index >= 0) throw new Error(`v2 diff: add over existing ${formatV2DiffPath(op.path)}`);
      arr.push(clone(op.value));
    } else if (op.op === 'remove') {
      if (index < 0) throw new Error(`v2 diff: remove of missing ${formatV2DiffPath(op.path)}`);
      arr.splice(index, 1);
    } else {
      if (index < 0) throw new Error(`v2 diff: replace of missing ${formatV2DiffPath(op.path)}`);
      arr[index] = clone(op.value);
    }
  }
  return root;
}

/** One-line «what» for the ledger and the history strip. */
export function summarizeV2Diff(diff: V2Diff): string {
  if (diff.ops.length === 0) return 'no change';
  const parts = diff.ops.slice(0, 4).map((op) => `${op.op} ${formatV2DiffPath(op.path)}`);
  return diff.ops.length > 4 ? `${parts.join(' · ')} · +${diff.ops.length - 4}` : parts.join(' · ');
}

// ─── version hash ⊕ validation hook ───────────────────────────────────────────────────────────────────────────────

import type { ApplyIssue } from './weave-freeze-types.js';
export type { ApplyIssue } from './weave-freeze-types.js';

export interface ApplyCheckContext {
  readonly graphId: string;
  readonly baseYaml: string;
  readonly nextYaml: string;
  readonly diff: V2Diff;
}

/** One check of the apply gate. CANVAS-CHAT-AUTHOR's «five checks» plug in here; the default is schema ⊕ lowering. */
export interface ApplyCheck {
  readonly id: string;
  readonly run: (ctx: ApplyCheckContext) => readonly ApplyIssue[];
}

export type GraphV2VersionResult =
  | { readonly ok: true; readonly hash: string }
  | { readonly ok: false; readonly issues: readonly ApplyIssue[] };

/** The semantic version hash of a v2 graph: `graphVersionHash` of its lowered template. Layout and YAML formatting do not reach it. */
export function graphV2VersionHash(yaml: string, label = 'graph'): GraphV2VersionResult {
  const lowered = lowerGraphV2(yaml, { label });
  const hash = lowered.ledgerExtensions?.graphHash;
  if (lowered.errors.length > 0 || !lowered.template || !hash) {
    return { ok: false, issues: (lowered.errors.length ? lowered.errors : [{ path: '<root>', message: 'lowering produced no template' }]).map((e) => ({ check: 'lower', path: e.path, message: e.message })) };
  }
  return { ok: true, hash };
}

export const SCHEMA_CHECK: ApplyCheck = {
  id: 'schema',
  run: ({ nextYaml }) => {
    const schema = validateGraphV2AgainstSchema(nextYaml);
    return schema.ok
      ? lintWeaveHumanDoors(nextYaml).map(issue => ({ ...issue, check: 'human-door' }))
      : schema.issues.map(issue => ({ ...issue, check: 'schema' }));
  },
};

export const LOWER_CHECK: ApplyCheck = {
  id: 'lower',
  run: (ctx) => {
    const r = graphV2VersionHash(ctx.nextYaml, ctx.graphId);
    return r.ok ? [] : r.issues;
  },
};

/** Default apply gate: schema and approval paths, followed by lowering. */
export const DEFAULT_APPLY_CHECKS: readonly ApplyCheck[] = Object.freeze([SCHEMA_CHECK, LOWER_CHECK]);

// ─── ledger ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CanvasApplyRow {
  readonly seq: number;
  readonly action: 'apply' | 'rollback';
  readonly graphId: string;
  readonly fromHash: string;
  readonly toHash: string;
  /** who */
  readonly by: string;
  /** what — the v2 diff (for a rollback: the diff from the active doc back to the target) */
  readonly what: string;
  readonly diff: V2Diff;
  /** why */
  readonly why: string;
  /** rollback — how to undo this row */
  readonly rollback: { readonly toHash: string; readonly command: string };
  /** For a rollback row: the history row it undid (when it targeted a row). */
  readonly undoes?: number;
  readonly at: string;
}

export interface ApplyHistoryOptions {
  readonly root?: string;
  readonly policy?: GraphPublishPolicy;
  readonly now?: () => string;
}

function historyPath(opts: ApplyHistoryOptions, policy: GraphPublishPolicy): string {
  if (!policy.applyHistoryFile) throw new Error('graph-publish-rollback policy has no apply_history_file');
  return join(opts.root ?? effectiveInstanceRoot(), policy.ledgerSubdir, policy.applyHistoryFile);
}

/** One lock for check → activate → row, so two appliers on the same base cannot both pass the stale check. */
function withApplyLock<T>(opts: ApplyHistoryOptions, policy: GraphPublishPolicy, fn: () => T): T {
  const lockPath = `${historyPath(opts, policy)}.lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  return withFileLockSync(lockPath, fn);
}

/** Read the append-only apply history (optionally one graph). Malformed lines are skipped. */
export function readCanvasApplyHistory(graphId?: string, opts: ApplyHistoryOptions = {}): CanvasApplyRow[] {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const path = historyPath(opts, policy);
  if (!existsSync(path)) return [];
  const rows: CanvasApplyRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as CanvasApplyRow;
      if (!graphId || row.graphId === graphId) rows.push(row);
    } catch { /* skip malformed line */ }
  }
  return rows;
}

function appendRow(opts: ApplyHistoryOptions, policy: GraphPublishPolicy, row: Omit<CanvasApplyRow, 'seq'>): CanvasApplyRow {
  const path = historyPath(opts, policy);
  mkdirSync(dirname(path), { recursive: true });
  const seq = readCanvasApplyHistory(row.graphId, opts).reduce((max, r) => Math.max(max, r.seq), 0) + 1;
  const full: CanvasApplyRow = { seq, ...row };
  appendFileSync(path, `${JSON.stringify(full)}\n`, 'utf8');
  return full;
}

function rollbackCommand(graphId: string, hash: string): string {
  return `eln graph rollback ${graphId} --to ${hash}`;
}

// ─── snapshot store (graph-publish reuse) ─────────────────────────────────────────────────────────────────────────

function graphIdOf(yaml: string): string | null {
  try {
    const doc = parseYaml(yaml) as unknown;
    if (!isRecord(doc)) return null;
    const meta = isRecord(doc.graph) ? doc.graph : undefined;
    const id = typeof meta?.id === 'string' ? meta.id : (typeof doc.id === 'string' ? doc.id : '');
    return id.trim() || null;
  } catch { return null; }
}

/** Make `hash` the active version: re-activate a stored snapshot, or publish `yaml` under version = hash. */
function activate(graphId: string, hash: string, yaml: string, by: string, why: string, opts: ApplyHistoryOptions, policy: GraphPublishPolicy): { ok: true } | { ok: false; error: string; detail: string } {
  const active = getActiveGraphVersion(graphId, opts.root, policy);
  if (active?.activeVersion === hash) return { ok: true };
  if (active?.versions[hash]) {
    const rb = rollbackGraphVersion({ graphId, toVersion: hash, root: opts.root, policy, actor: by, reason: why, now: opts.now });
    return rb.ok ? { ok: true } : { ok: false, error: rb.error, detail: rb.detail };
  }
  const stage = join(opts.root ?? effectiveInstanceRoot(), policy.ledgerSubdir, 'staging', `${graphId}-${hash}-${process.pid}.yaml`);
  mkdirSync(dirname(stage), { recursive: true });
  writeFileSync(stage, yaml, 'utf8');
  try {
    const pub = publishGraphVersion({ graphFile: stage, version: hash, root: opts.root, policy, actor: by, reason: why, now: opts.now });
    return pub.ok ? { ok: true } : { ok: false, error: pub.error, detail: pub.detail };
  } finally {
    rmSync(stage, { force: true });
  }
}

function readSnapshot(graphId: string, hash: string, opts: ApplyHistoryOptions, policy: GraphPublishPolicy): string | null {
  const meta = getActiveGraphVersion(graphId, opts.root, policy)?.versions[hash];
  return meta && existsSync(meta.snapshotPath) ? readFileSync(meta.snapshotPath, 'utf8') : null;
}

// ─── apply ⊕ rollback ⊕ pin ─────────────────────────────────────────────────────────────────────────────────────────

export interface CanvasEdit {
  /** The v2 YAML the canvas started from (the active version, or a not-yet-published graph's first text). */
  readonly baseYaml: string;
  /** The edited v2 YAML. */
  readonly nextYaml: string;
  readonly by: string;
  readonly why: string;
}

export type CanvasApplyResult =
  | { readonly ok: true; readonly changed: true; readonly hash: string; readonly row: CanvasApplyRow }
  /** Nothing with execution meaning changed (layout coordinates · formatting · comments) → no new version, no row. */
  | { readonly ok: true; readonly changed: false; readonly hash: string; readonly reason: 'same-version' }
  | { readonly ok: false; readonly error: 'checks_failed'; readonly issues: readonly ApplyIssue[] }
  | { readonly ok: false; readonly error: 'stale_base' | 'graph_id_mismatch' | 'store_failed' | 'policy_invalid'; readonly detail: string };

function refusalReason(result: Extract<CanvasApplyResult, { ok: false }>): string {
  const checks = result.error === 'checks_failed' ? [...new Set(result.issues.map(issue => issue.check))].sort() : [];
  return checks.length ? `${result.error}: ${checks.join(', ')}` : result.error;
}

export interface WeaveApplyAttempt {
  readonly result: CanvasApplyResult;
  readonly firstChatDraft: boolean;
  readonly manuallyEdited: boolean;
}

/** One reporting window (normally a week) of distinct apply attempts. No-op saves have no decision.
 * First drafts are measured against first-draft attempts, unedited saves against committed applications. */
export function weaveApplyKpis(history: readonly WeaveApplyAttempt[]) {
  let first = 0, firstApplied = 0, applied = 0, unedited = 0;
  const refusals = new Map<string, number>();
  const suggestions: { reason: string; field: string }[] = [];
  for (const { result, firstChatDraft, manuallyEdited } of history) {
    if (result.ok && !result.changed) continue;
    if (firstChatDraft) first++;
    if (result.ok) {
      applied++;
      if (firstChatDraft) firstApplied++;
      if (!manuallyEdited) unedited++;
    } else {
      const reason = refusalReason(result);
      const count = (refusals.get(reason) ?? 0) + 1;
      refusals.set(reason, count);
      if (count === 3) suggestions.push({
        reason,
        field: reason === 'graph_id_mismatch' ? 'Target graph ID' : `Authoring constraints for ${reason}`,
      });
    }
  }
  return {
    firstDraftApplyRate: first ? firstApplied / first : null,
    uneditedApplyRate: applied ? unedited / applied : null,
    suggestions,
  };
}

/** SPACE-AS-CANVAS-SCOPE: the space lock beside the publication store is part of every apply — a member edit that
 *  loosens a locked HITL or allow list is refused here (and again by publish). No lock = no issue. */
function spaceLockIssues(nextYaml: string, graphId: string, opts: ApplyHistoryOptions, policy: GraphPublishPolicy): ApplyIssue[] {
  let lock;
  try { lock = readSpacePolicyLock(spacePolicyLockPath(join(opts.root ?? effectiveInstanceRoot(), policy.ledgerSubdir))); }
  catch (error) { return [{ check: 'space-lock', path: '<space>', message: error instanceof Error ? error.message : String(error) }]; }
  if (!lock) return [];
  return spaceLockIssuesForSource(nextYaml, graphId, lock).map((e) => ({ check: 'space-lock', path: e.path, message: e.message }));
}

/**
 * Apply one canvas edit: diff → checks → new version (snapshot ⊕ active pointer) → one ledger row.
 * A run in flight is untouched — it holds the snapshot it pinned (`pinActiveGraph`).
 */
export function applyCanvasEdit(edit: CanvasEdit, opts: ApplyHistoryOptions & { readonly checks?: readonly ApplyCheck[] } = {}): CanvasApplyResult {
  const graph = graphIdOf(edit.nextYaml);
  let replay = false;
  const result = commitCanvasEdit(edit, opts, graph, () => { replay = true; });
  if (replay) return result;
  if (result.ok) {
    if (result.changed) {
      debug.log('canvas.apply', 'applied', {
        graph, from_hash: result.row.fromHash, to_hash: result.hash, by: edit.by,
      }, { registeredSinks: true });
    } else {
      debug.log('canvas.apply', 'unchanged', { graph, from_hash: result.hash, to_hash: result.hash, by: edit.by }, { registeredSinks: true });
    }
  } else {
    const reason = refusalReason(result);
    debug.log('canvas.apply', 'failed', { graph, by: edit.by, reason }, { registeredSinks: true });
  }
  return result;
}

function commitCanvasEdit(
  edit: CanvasEdit,
  opts: ApplyHistoryOptions & { readonly checks?: readonly ApplyCheck[] },
  graphId: string | null,
  markReplay: () => void,
): CanvasApplyResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const baseId = graphIdOf(edit.baseYaml);
  if (!graphId || graphId !== baseId) {
    return { ok: false, error: 'graph_id_mismatch', detail: `base=${baseId ?? '?'} next=${graphId ?? '?'}` };
  }
  let baseDoc: unknown;
  let nextDoc: unknown;
  try { baseDoc = parseYaml(edit.baseYaml); nextDoc = parseYaml(edit.nextYaml); }
  catch (error) { return { ok: false, error: 'checks_failed', issues: [{ check: 'yaml', path: '<root>', message: error instanceof Error ? error.message : String(error) }] }; }
  const diff = diffGraphV2(baseDoc, nextDoc);
  const ctx: ApplyCheckContext = { graphId, baseYaml: edit.baseYaml, nextYaml: edit.nextYaml, diff };
  const issues = [...(opts.checks ?? DEFAULT_APPLY_CHECKS).flatMap((check) => check.run(ctx)), ...spaceLockIssues(edit.nextYaml, graphId, opts, policy)];
  if (issues.length > 0) return { ok: false, error: 'checks_failed', issues };

  const base = graphV2VersionHash(edit.baseYaml, graphId);
  const next = graphV2VersionHash(edit.nextYaml, graphId);
  if (!base.ok) return { ok: false, error: 'checks_failed', issues: base.issues.map((i) => ({ ...i, check: 'base-lower' })) };
  if (!next.ok) return { ok: false, error: 'checks_failed', issues: next.issues };

  if (!policy.applyHistoryFile) return { ok: false, error: 'policy_invalid', detail: 'graph-publish-rollback policy has no apply_history_file' };

  return withApplyLock(opts, policy, (): CanvasApplyResult => {
    const active = getActiveGraphVersion(graphId, opts.root, policy);
    // Stale first: a no-op edit on an old base is still an old base.
    if (active && active.activeVersion !== base.hash) {
      // A version published by name (`eln graph publish --version 1.0.0`) is compared by its meaning, not its label.
      const activeText = readSnapshot(graphId, active.activeVersion, opts, policy);
      const activeHash = activeText === null ? null : graphV2VersionHash(activeText, graphId);
      if (!activeHash?.ok || activeHash.hash !== base.hash) {
        // The last committed edit identifies a retransmission, even across processes.
        // Preserve the stale response while keeping the original apply as the sole event.
        if (activeHash?.ok && activeHash.hash === next.hash) {
          const last = readCanvasApplyHistory(graphId, { ...opts, policy }).at(-1);
          if (last?.action === 'apply' && last.fromHash === base.hash && last.toHash === next.hash
            && last.by === edit.by && last.why === edit.why) markReplay();
        }
        return { ok: false, error: 'stale_base', detail: `active ${active.activeVersion} ≠ base ${base.hash} — reload the canvas` };
      }
    }
    if (next.hash === base.hash) return { ok: true, changed: false, hash: base.hash, reason: 'same-version' };
    // Preflight: the history must be writable before any version moves.
    try { appendFileSync(historyPath(opts, policy), '', 'utf8'); }
    catch (error) { return { ok: false, error: 'store_failed', detail: `history not writable: ${error instanceof Error ? error.message : String(error)}` }; }
    // First apply of a graph not yet published (or published under a name): store the base under its hash so the row
    // can be rolled back to it. A base that fails apply policy may be repaired without storing it.
    const baseUnstored = !active || !active.versions[base.hash];
    const baseUnsafe = baseUnstored && (
      spaceLockIssues(edit.baseYaml, graphId, opts, policy).length > 0 || lintWeaveHumanDoors(edit.baseYaml).length > 0
    );
    if (baseUnstored && !baseUnsafe) {
      const seeded = activate(graphId, base.hash, edit.baseYaml, edit.by, `base of canvas edit: ${edit.why}`, opts, policy);
      if (!seeded.ok) return { ok: false, error: 'store_failed', detail: `${seeded.error}: ${seeded.detail}` };
    }
    const rowInput = {
      action: 'apply' as const, graphId, fromHash: base.hash, toHash: next.hash, by: edit.by, what: summarizeV2Diff(diff), diff, why: edit.why,
      rollback: { toHash: base.hash, command: baseUnsafe ? `none — base ${base.hash} failed apply policy and was not stored` : rollbackCommand(graphId, base.hash) },
      at: (opts.now ?? (() => new Date().toISOString()))(),
    };
    if (baseUnsafe) {
      // No stored base to fall back to: write the row first, then activate; a failed activation takes the row back.
      const path = historyPath(opts, policy);
      const sizeBefore = existsSync(path) ? statSync(path).size : 0;
      let row: CanvasApplyRow;
      try { row = appendRow(opts, policy, rowInput); }
      catch (error) { return { ok: false, error: 'store_failed', detail: `history write failed (nothing activated): ${error instanceof Error ? error.message : String(error)}` }; }
      let stored: ReturnType<typeof activate>;
      try { stored = activate(graphId, next.hash, edit.nextYaml, edit.by, edit.why, opts, policy); }
      catch (error) { stored = { ok: false, error: 'store_failed', detail: error instanceof Error ? error.message : String(error) }; }
      if (!stored.ok) {
        truncateSync(path, sizeBefore);
        return { ok: false, error: 'store_failed', detail: `${stored.error}: ${stored.detail} (history row taken back)` };
      }
      return { ok: true, changed: true, hash: next.hash, row };
    }
    const stored = activate(graphId, next.hash, edit.nextYaml, edit.by, edit.why, opts, policy);
    if (!stored.ok) return { ok: false, error: 'store_failed', detail: `${stored.error}: ${stored.detail}` };
    try {
      const row = appendRow(opts, policy, rowInput);
      return { ok: true, changed: true, hash: next.hash, row };
    } catch (error) {
      // No row → no version change: put the active pointer back on the base, and say if even that failed.
      const restored = activate(graphId, base.hash, edit.baseYaml, edit.by, 'revert: apply history write failed', opts, policy);
      const why = error instanceof Error ? error.message : String(error);
      return { ok: false, error: 'store_failed', detail: restored.ok ? `history write failed (active restored to base): ${why}` : `history write failed: ${why} · restore failed: ${restored.error} ${restored.detail}` };
    }
  });
}

export type CanvasSeedResult =
  | { readonly ok: true; readonly seeded: boolean; readonly graphId: string; readonly hash: string }
  | { readonly ok: false; readonly error: 'checks_failed'; readonly issues: readonly ApplyIssue[] }
  | { readonly ok: false; readonly error: 'graph_id_missing' | 'store_failed' | 'policy_invalid'; readonly detail: string };

/**
 * First version of a graph the canvas opened from outside the store (an import · a file): the same gate as an apply,
 * then store it as the active version so later applies have a base and every row can roll back to it. A graph that
 * already has an active version is left alone (`seeded: false`). No history row — nothing changed yet.
 */
export function seedCanvasGraph(yaml: string, meta: { readonly by: string; readonly why: string }, opts: ApplyHistoryOptions & { readonly checks?: readonly ApplyCheck[] } = {}): CanvasSeedResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const graphId = graphIdOf(yaml);
  if (!graphId) return { ok: false, error: 'graph_id_missing', detail: 'graph.id is required' };
  let doc: unknown;
  try { doc = parseYaml(yaml); }
  catch (error) { return { ok: false, error: 'checks_failed', issues: [{ check: 'yaml', path: '<root>', message: error instanceof Error ? error.message : String(error) }] }; }
  const ctx: ApplyCheckContext = { graphId, baseYaml: yaml, nextYaml: yaml, diff: diffGraphV2(doc, doc) };
  const issues = (opts.checks ?? DEFAULT_APPLY_CHECKS).flatMap((check) => check.run(ctx));
  if (issues.length > 0) return { ok: false, error: 'checks_failed', issues };
  const version = graphV2VersionHash(yaml, graphId);
  if (!version.ok) return { ok: false, error: 'checks_failed', issues: version.issues };
  if (!policy.applyHistoryFile) return { ok: false, error: 'policy_invalid', detail: 'graph-publish-rollback policy has no apply_history_file' };
  return withApplyLock(opts, policy, (): CanvasSeedResult => {
    const active = getActiveGraphVersion(graphId, opts.root, policy);
    if (active) return { ok: true, seeded: false, graphId, hash: active.activeVersion };
    const stored = activate(graphId, version.hash, yaml, meta.by, meta.why, opts, policy);
    return stored.ok ? { ok: true, seeded: true, graphId, hash: version.hash } : { ok: false, error: 'store_failed', detail: `${stored.error}: ${stored.detail}` };
  });
}

export type CanvasRollbackResult =
  | { readonly ok: true; readonly changed: boolean; readonly hash: string; readonly yaml: string; readonly row?: CanvasApplyRow }
  | { readonly ok: false; readonly error: 'row_unknown' | 'version_unknown' | 'checks_failed' | 'store_failed'; readonly detail: string };

/**
 * Roll back to a version. `target` = a version hash, or `{ row }` = undo that history row (restore the version it
 * started from). Any row can be the target, not only the latest. Appends one rollback row.
 */
export function rollbackCanvas(
  graphId: string,
  target: string | { readonly row: number },
  meta: { readonly by: string; readonly why: string },
  opts: ApplyHistoryOptions & { readonly checks?: readonly ApplyCheck[] } = {},
): CanvasRollbackResult {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  let toHash: string;
  let undoes: number | undefined;
  if (typeof target === 'string') toHash = target;
  else {
    const row = readCanvasApplyHistory(graphId, opts).find((r) => r.seq === target.row);
    if (!row) return { ok: false, error: 'row_unknown', detail: `no history row ${target.row} for ${graphId}` };
    toHash = row.rollback.toHash;
    undoes = row.seq;
  }
  if (!policy.applyHistoryFile) return { ok: false, error: 'store_failed', detail: 'graph-publish-rollback policy has no apply_history_file' };
  return withApplyLock(opts, policy, (): CanvasRollbackResult => {
    const active = getActiveGraphVersion(graphId, opts.root, policy);
    const yaml = readSnapshot(graphId, toHash, opts, policy);
    if (!active || yaml === null) return { ok: false, error: 'version_unknown', detail: `${graphId}@${toHash} is not in the snapshot store` };
    if (opts.checks) {
      try {
        const doc = parseYaml(yaml);
        const diff = diffGraphV2(doc, doc);
        const issues = opts.checks.flatMap(check => check.run({ graphId, baseYaml: yaml, nextYaml: yaml, diff }));
        if (issues.length) return { ok: false, error: 'checks_failed', detail: 'The saved version cannot be restored from this window.' };
      } catch {
        return { ok: false, error: 'checks_failed', detail: 'The saved version cannot be read.' };
      }
    }
    if (active.activeVersion === toHash) return { ok: true, changed: false, hash: toHash, yaml };
    try { appendFileSync(historyPath(opts, policy), '', 'utf8'); }
    catch (error) { return { ok: false, error: 'store_failed', detail: `history not writable: ${error instanceof Error ? error.message : String(error)}` }; }
    const fromHash = active.activeVersion;
    const fromYaml = readSnapshot(graphId, fromHash, opts, policy) ?? '';
    const stored = activate(graphId, toHash, yaml, meta.by, meta.why, opts, policy);
    if (!stored.ok) return { ok: false, error: 'store_failed', detail: `${stored.error}: ${stored.detail}` };
    try {
      const row = appendRollbackRow(graphId, fromHash, fromYaml, toHash, yaml, meta, undoes, opts, policy);
      return { ok: true, changed: true, hash: toHash, yaml, row };
    } catch (error) {
      const restored = activate(graphId, fromHash, fromYaml, meta.by, 'revert: rollback history write failed', opts, policy);
      const why = error instanceof Error ? error.message : String(error);
      return { ok: false, error: 'store_failed', detail: restored.ok ? `history write failed (active restored): ${why}` : `history write failed: ${why} · restore failed: ${restored.error} ${restored.detail}` };
    }
  });
}

function appendRollbackRow(
  graphId: string, fromHash: string, fromYaml: string, toHash: string, toYaml: string,
  meta: { readonly by: string; readonly why: string }, undoes: number | undefined, opts: ApplyHistoryOptions, policy: GraphPublishPolicy,
): CanvasApplyRow {
  let diff: V2Diff;
  try { diff = diffGraphV2(parseYaml(fromYaml) as unknown, parseYaml(toYaml) as unknown); }
  catch { diff = { format: 'graph-v2-diff@1', ops: [] }; }
  return appendRow(opts, policy, {
    action: 'rollback', graphId, fromHash, toHash, by: meta.by, what: summarizeV2Diff(diff), diff, why: meta.why,
    rollback: { toHash: fromHash, command: rollbackCommand(graphId, fromHash) },
    ...(undoes !== undefined ? { undoes } : {}), at: (opts.now ?? (() => new Date().toISOString()))(),
  });
}

/** True when the graph was edited through the canvas door (its rollbacks must go through `rollbackCanvas`). */
export function hasCanvasHistory(graphId: string, opts: ApplyHistoryOptions = {}): boolean {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  return Boolean(policy.applyHistoryFile) && readCanvasApplyHistory(graphId, { ...opts, policy }).length > 0;
}

export interface PinnedGraph { readonly graphId: string; readonly hash: string; readonly snapshotPath: string; readonly yaml: string }

/**
 * Pin the active version for a run that is starting (§8 «판 고정»). The snapshot file is immutable, so a later apply
 * or rollback never changes what this run reads — it finishes on the hash it pinned.
 */
export function pinActiveGraph(graphId: string, opts: ApplyHistoryOptions = {}): PinnedGraph | null {
  const policy = opts.policy ?? loadGraphPublishPolicy();
  const active = getActiveGraphVersion(graphId, opts.root, policy);
  if (!active || !existsSync(active.snapshotPath)) return null;
  return { graphId, hash: active.activeVersion, snapshotPath: active.snapshotPath, yaml: readFileSync(active.snapshotPath, 'utf8') };
}

/** Check that the YAML document behind the canvas view survives loading and saving its data model. */
export function observeCanvasRoundTrip(graph: string, yaml: string): void {
  let lossless = false;
  try {
    const model = parseYaml(yaml);
    lossless = sameJson(model, parseYaml(stringifyYaml(model)));
  } catch { /* report the failed round trip without exposing YAML */ }
  debug.log('canvas.roundtrip', 'result', { graph, lossless }, { registeredSinks: true });
}
