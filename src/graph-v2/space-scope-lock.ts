import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { withFileLockSync } from '../storage/file-lock.js';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from './lower.js';
import type { GraphManifestAllowDeclaration, GraphV2PolicyIssue, LoweredGraphManifest } from './policy-manifest.js';

export function readSpacePolicyLock(path: string): SpacePolicyLock | undefined {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // Absent only when nothing is there — a dangling link is a broken lock, not «no lock».
      try { lstatSync(path); }
      catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw statError;
      }
    }
    throw error;
  }
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
  const list = (value: unknown): boolean => Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0);
  if (!record(raw) || Object.keys(raw).some(key => key !== 'hitl' && key !== 'allow') ||
      (raw.hitl !== undefined && !list(raw.hitl)) ||
      (raw.allow !== undefined && (!record(raw.allow) || Object.entries(raw.allow).some(([key, value]) =>
        !['recipes', 'skills', 'domainPacks', 'capabilities', 'mcp'].includes(key) || !list(value))))) {
    throw new Error('invalid space policy lock');
  }
  return raw as SpacePolicyLock;
}

export interface SpacePolicyLock {
  readonly hitl?: readonly string[];
  readonly allow?: Partial<Record<Exclude<keyof GraphManifestAllowDeclaration, 'maxSideEffects'>, readonly string[]>>;
}

/** A locked HITL list is a minimum; a locked allow list is a maximum. */
export function checkSpacePolicyLock(label: string, lock: SpacePolicyLock, hitl: readonly string[], allow: GraphManifestAllowDeclaration): GraphV2PolicyIssue[] {
  const issues: GraphV2PolicyIssue[] = [];
  if (lock.hitl && lock.hitl.some(item => !hitl.includes(item))) {
    issues.push({ path: `${label}/policy/hitl`, message: '공간의 잠긴 HITL을 완화할 수 없습니다. 관리자에게 잠금 변경을 요청하세요.' });
  }
  for (const [key, permitted] of Object.entries(lock.allow ?? {})) {
    const actual = allow[key as keyof NonNullable<SpacePolicyLock['allow']>];
    const covered = (item: string) => permitted.some(pattern => pattern === item || (key === 'skills' &&
      (pattern === '*' || (pattern.endsWith('/*') && item.startsWith(pattern.slice(0, -1))))));
    if (!actual || (key === 'skills' && actual.length === 0 && !permitted.includes('*')) || actual.some(item => !covered(item))) {
      issues.push({ path: `${label}/allow/${key}`, message: '공간의 잠긴 허용 목록을 확장할 수 없습니다. 관리자에게 잠금 변경을 요청하세요.' });
    }
  }
  return issues;
}

// ─── who may change the lock (E1) ───────────────────────────────────────────────────────────────────────────────────
// The lock lives next to the graph publication store (`<root>/<ledgerSubdir>/space-policy-lock.json`); every change
// appends one row to the lock history beside it, so «who unlocked» is always answerable.

export const SPACE_POLICY_LOCK_FILE = 'space-policy-lock.json';
export const SPACE_POLICY_LOCK_HISTORY_FILE = 'space-policy-lock.history.jsonl';

export interface SpaceActor { readonly id: string; readonly role: 'admin' | 'member' }

export interface SpacePolicyLockRow {
  readonly action: 'lock' | 'unlock';
  readonly by: string;
  readonly before: SpacePolicyLock | null;
  readonly after: SpacePolicyLock | null;
  readonly why: string;
  readonly at: string;
}

export function spacePolicyLockPath(store: string): string { return join(store, SPACE_POLICY_LOCK_FILE); }

/** The one mutex of a space lock store: lock changes and every publish/rollback check→activate take it (no race where
 *  a graph checked against the old lock is activated after a tighter lock lands). */
export function spacePolicyLockMutexPath(store: string): string { return join(store, `${SPACE_POLICY_LOCK_FILE}.mutex`); }

export function withSpacePolicyLockMutex<T>(store: string, fn: () => T): T {
  mkdirSync(store, { recursive: true });
  return withFileLockSync(spacePolicyLockMutexPath(store), fn, { breakDeadHolder: true }); // a holder killed mid-change must not wedge the store
}

const PENDING_FILE = `${SPACE_POLICY_LOCK_HISTORY_FILE}.pending`;

/** Fault points for the commit procedure (tests inject a crash or a torn write here; production passes nothing). */
export interface SpaceLockCommitFaults {
  readonly afterIntent?: () => void;
  readonly afterMove?: () => void;
  /** Replaces the history append (a test writes part of the row and dies). */
  readonly appendHistory?: (path: string, line: string) => void;
}

/** A history whose last line was cut off by a crash ends without a newline: cut that torn line before anything is added. */
function repairHistoryTail(historyPath: string): void {
  if (!existsSync(historyPath)) return;
  const text = readFileSync(historyPath, 'utf8');
  if (!text.length || text.endsWith('\n')) return;
  truncateSync(historyPath, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1), 'utf8'));
}
const sameLock = (a: SpacePolicyLock | null, b: SpacePolicyLock | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Recoverable commit (call under the mutex): a change writes its row to `<history>.pending` first, then moves the lock,
 * then appends the row and drops the pending file. A process that died in between leaves the pending row; here it is
 * settled — the lock already shows the row's `after` → the row is appended (the change happened, «who» is kept);
 * otherwise the change never happened → the row is dropped.
 */
function settlePendingLockRow(store: string): void {
  const pendingPath = join(store, PENDING_FILE);
  if (!existsSync(pendingPath)) return;
  let row: SpacePolicyLockRow | undefined;
  try { row = JSON.parse(readFileSync(pendingPath, 'utf8')) as SpacePolicyLockRow; } catch { row = undefined; }
  if (row) {
    let current: SpacePolicyLock | null | undefined;
    try { current = readSpacePolicyLock(spacePolicyLockPath(store)) ?? null; } catch { current = undefined; }
    const historyPath = join(store, SPACE_POLICY_LOCK_HISTORY_FILE);
    repairHistoryTail(historyPath);
    const history = readHistoryRows(store);
    const last = history[history.length - 1];
    if (current !== undefined && sameLock(current, row.after ?? null) && JSON.stringify(last) !== JSON.stringify(row)) {
      appendFileSync(historyPath, `${JSON.stringify(row)}\n`);
    }
  }
  rmSync(pendingPath, { force: true });
}

/** Set (lock) or clear (unlock) the space policy lock. Only a space admin may; a member is refused and nothing changes. */
export function setSpacePolicyLock(input: {
  readonly store: string;
  readonly actor: SpaceActor;
  readonly lock: SpacePolicyLock | null;
  readonly why: string;
  readonly now?: () => string;
  readonly faults?: SpaceLockCommitFaults;
}): { ok: true; row: SpacePolicyLockRow } | { ok: false; error: 'not_space_admin' | 'invalid_space_lock'; detail: string } {
  if (input.actor.role !== 'admin' || !input.actor.id.trim()) {
    return { ok: false, error: 'not_space_admin', detail: `${input.actor.id || '?'} is not a space admin — only a space admin changes the lock` };
  }
  return withSpacePolicyLockMutex(input.store, () => {
    settlePendingLockRow(input.store);
    const path = spacePolicyLockPath(input.store);
    let before: SpacePolicyLock | null;
    try { before = readSpacePolicyLock(path) ?? null; }
    catch (error) { return { ok: false as const, error: 'invalid_space_lock' as const, detail: String(error) }; }
    const row: SpacePolicyLockRow = {
      action: input.lock ? 'lock' : 'unlock', by: input.actor.id, before, after: input.lock, why: input.why,
      at: (input.now ?? (() => new Date().toISOString()))(),
    };
    // Validate the new lock before anything moves (a private temp name — two writers never share one).
    const text = input.lock ? JSON.stringify(input.lock) : null;
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    if (text !== null) {
      writeFileSync(tmp, text);
      try { readSpacePolicyLock(tmp); }
      catch (error) { rmSync(tmp, { force: true }); return { ok: false as const, error: 'invalid_space_lock' as const, detail: String(error) }; }
    }
    // 1. intent (durable «who»)  2. move the lock  3. history row  4. drop the intent — see settlePendingLockRow.
    const pendingPath = join(input.store, PENDING_FILE);
    const historyPath = join(input.store, SPACE_POLICY_LOCK_HISTORY_FILE);
    try { writeFileSync(`${pendingPath}.tmp`, JSON.stringify(row)); renameSync(`${pendingPath}.tmp`, pendingPath); }
    catch (error) { rmSync(tmp, { force: true }); rmSync(`${pendingPath}.tmp`, { force: true }); throw error; }
    input.faults?.afterIntent?.();
    try {
      if (text !== null) renameSync(tmp, path);
      else if (existsSync(path)) rmSync(path);
    } catch (error) {
      rmSync(tmp, { force: true });
      rmSync(pendingPath, { force: true });
      throw error;
    }
    input.faults?.afterMove?.();
    repairHistoryTail(historyPath);
    const historySize = existsSync(historyPath) ? statSync(historyPath).size : 0;
    try { (input.faults?.appendHistory ?? ((p: string, line: string) => appendFileSync(p, line)))(historyPath, `${JSON.stringify(row)}\n`); }
    catch (error) {
      // No row → no change: cut whatever part of the row got written, put the lock back as it was, drop the intent.
      try { if (existsSync(historyPath)) truncateSync(historyPath, historySize); } catch { /* the intent still settles it */ }
      if (before) writeFileSync(path, JSON.stringify(before)); else rmSync(path, { force: true });
      rmSync(pendingPath, { force: true });
      throw error;
    }
    rmSync(pendingPath, { force: true });
    return { ok: true as const, row };
  });
}

function readHistoryRows(store: string): SpacePolicyLockRow[] {
  const path = join(store, SPACE_POLICY_LOCK_HISTORY_FILE);
  if (!existsSync(path)) return [];
  const rows: SpacePolicyLockRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line) as SpacePolicyLockRow); } catch { /* skip malformed line */ }
  }
  return rows;
}

/** The lock history, oldest first (an interrupted change is settled first). Malformed lines are skipped. */
export function readSpacePolicyLockHistory(store: string): SpacePolicyLockRow[] {
  if (existsSync(join(store, PENDING_FILE))) withSpacePolicyLockMutex(store, () => settlePendingLockRow(store));
  return readHistoryRows(store);
}

/**
 * The lock's findings for one v2 graph source: lower it as is (no lowering option — the lowering stays the one
 * pipeline), then read the effective HITL (declared policy.hitl, else the hitl nodes) and allow lists it produced.
 * A source that does not lower cleanly is reported by the lowering itself; here it yields no lock finding.
 */
export function spaceLockIssuesForSource(source: string, label: string, lock: SpacePolicyLock): GraphV2PolicyIssue[] {
  const lowered = lowerGraphV2(source, { label });
  if (lowered.errors.length > 0) return [];
  let doc: unknown;
  try { doc = parseYaml(source); } catch { return []; }
  const nodes = doc !== null && typeof doc === 'object' && Array.isArray((doc as { nodes?: unknown }).nodes) ? (doc as { nodes: unknown[] }).nodes : [];
  const hitlNodeIds = nodes.flatMap(node => {
    const n = node !== null && typeof node === 'object' ? node as { type?: unknown; id?: unknown } : {};
    return n.type === 'hitl' && typeof n.id === 'string' ? [n.id] : [];
  });
  return spaceLockIssuesForManifest(label, lock, lowered.manifest, hitlNodeIds);
}

/** The lock against a lowered manifest (absent = nothing declared: HITL = the graph's hitl nodes, allow lists empty). */
export function spaceLockIssuesForManifest(label: string, lock: SpacePolicyLock, manifest: LoweredGraphManifest | undefined, hitlNodeIds: readonly string[]): GraphV2PolicyIssue[] {
  const allow: GraphManifestAllowDeclaration = manifest?.allow ?? { recipes: [], skills: [], domainPacks: [] };
  return checkSpacePolicyLock(label, lock, manifest?.hitl ?? hitlNodeIds, allow);
}
