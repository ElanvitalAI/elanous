/**
 * LAND-SMART-RECEIPT-PATCHID (0.4.6 P0 · 12-05 «스마트 영수증 바로») — the one receipt identity every land receipt keys on.
 *
 * S: a review PASS / FAIL, an OP / CROWN waiver and a pregate GREEN were bound to the head sha, so a main merge (new sha, same
 *    PR change) threw them away: the review runner re-reviewed into the r5 cap, the train waited on a review that already
 *    existed, and a FAIL could be dodged by merging main. Pregate GREEN already carried by patch-id (PATCHID-1127) — the
 *    other receipts did not.
 * C: «which head was measured» was used as «which change was measured».
 * A: identity = the PR-own diff of `head` = diff(merge-base(main, head), head), keyed by its `git patch-id` (`--verbatim`
 *    when whitespace counts) — or, when the policy allows, by its own change lines (the `+`/`-` lines with file headers,
 *    context dropped: main editing a neighbouring line does not change the PR). A receipt of `oldHead` stands for `newHead`
 *    iff the identities are equal. Anything unreadable (head missing, patch-id failing) = changed (fail closed) and is
 *    reported through `onUnmeasured`. Policy = graphs/policies/land-review-hold.yaml `identity:`.
 * 세 얼굴: 관측 = land ledger `receipt.carried {from_head, to_head, patch_id, kind}` ⊕ `review.identity-unmeasured` ·
 *          판단 근거 = the YAML ⊕ git · 수복과 인계 = an own-diff change invalidates → pregate / review the new head.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import type { GitRun } from '../../git-fs/smart-run.js';
import { ownChangeLines, patchIdFromOutput, SHA40 } from '../smart-merge/delta.js';
import { guardedRepairBetween } from './guarded-mark.js';

export const RECEIPT_IDENTITY_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/land-review-hold.yaml');

export type ReceiptKind = 'review-clear' | 'review-fail' | 'waiver' | 'pregate-green';

export interface ReceiptIdentityPolicy {
  /** Only `patch-id` today (the key name is in the YAML so a reader sees what the identity is). */
  readonly key: 'patch-id';
  /** true = a whitespace-only change is a change (`patch-id --verbatim`) · false = `patch-id --stable` (whitespace ignored). */
  readonly whitespaceCounts: boolean;
  /** true = equal own change lines (context dropped) also make the identity equal (main edited a neighbouring line). */
  readonly ownChangeLinesEqual: boolean;
  /** The main ref the merge-base is taken against. */
  readonly mainRef: string;
  /** RECEIPT-IDENTITY-NO-MERGE-BASE: a shallow repo whose main history is cut is deepened back this many days (one fetch) before a
   *  head is called unmeasured. */
  readonly shallowDeepenDays: number;
  /** Which receipt kinds carry to a head of equal identity. */
  readonly carry: Readonly<Record<ReceiptKind, boolean>>;
  /** LAND-DECIDE-IDENTITY-DISK-CACHE: rows kept by the cross-process identity cache (absent = no disk cache). */
  readonly diskCacheMax?: number;
  /** REVIEW-ROUND-BY-DIFF (SMART-RECEIPT §4.4): what one review round is — `own-diff` = one PR-own diff identity (heads of an equal
   *  identity are one round) · `head` = one head (absent = head · the old count). */
  readonly roundKey?: IdentityKeyMode;
  /** REVIEW-WAIVER-FRESH-HEAD: what a review-waiver disposition (auto rationale · triage · independent check · crown card · repair row)
   *  is keyed on — `own-diff` = pr@ownDiffId (a main-merge-only head keeps it) · `head` = pr:head (absent = head). */
  readonly dispositionKey?: IdentityKeyMode;
  /** SMART-RECEIPT-GAPS-STACK: a merge-only new head whose every PR-touched file has the same bytes as the old head's is the same change
   *  even when its own diff shrank (a stack base · a duplicate change landed on main first) · absent = false. */
  readonly ownContentEqual?: boolean;
}

/** REVIEW-DISPOSITION-CARRY-FORWARD: the key a reader uses for «this change» — the head sha, or the PR-own diff identity. */
export type IdentityKeyMode = 'head' | 'own-diff';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KINDS: readonly ReceiptKind[] = ['review-clear', 'review-fail', 'waiver', 'pregate-green'];

/** Parse the `identity:` section of the policy YAML text — every key required (a missing knob is an error). */
export function parseReceiptIdentityPolicy(text: string): ReceiptIdentityPolicy {
  const root = parse(text) as unknown;
  const p = isObj(root) ? root.identity : undefined;
  if (!isObj(p)) throw new Error('receipt identity policy: identity section missing');
  if (p.key !== 'patch-id') throw new Error('receipt identity policy: identity.key must be patch-id');
  for (const k of ['whitespace_counts', 'own_change_lines_equal'] as const) if (typeof p[k] !== 'boolean') throw new Error(`receipt identity policy: identity.${k} must be true/false`);
  if (typeof p.main_ref !== 'string' || !p.main_ref.trim()) throw new Error('receipt identity policy: identity.main_ref missing');
  if (typeof p.shallow_deepen_days !== 'number' || !Number.isInteger(p.shallow_deepen_days) || p.shallow_deepen_days < 1) throw new Error('receipt identity policy: identity.shallow_deepen_days must be a positive integer');
  const c = p.carry;
  if (!isObj(c)) throw new Error('receipt identity policy: identity.carry missing');
  const carry = {} as Record<ReceiptKind, boolean>;
  for (const k of KINDS) {
    const v = c[k.replace('-', '_')];
    if (typeof v !== 'boolean') throw new Error(`receipt identity policy: identity.carry.${k.replace('-', '_')} must be true/false`);
    carry[k] = v;
  }
  const dc = p.disk_cache_max;
  if (dc !== undefined && (typeof dc !== 'number' || !Number.isInteger(dc) || dc < 1)) throw new Error('receipt identity policy: identity.disk_cache_max must be a positive integer');
  const mode = (k: 'round_key' | 'disposition_key'): IdentityKeyMode | undefined => {
    const v = p[k];
    if (v === undefined) return undefined;
    if (v !== 'head' && v !== 'own-diff') throw new Error(`receipt identity policy: identity.${k} must be head or own-diff`);
    return v;
  };
  const roundKey = mode('round_key');
  const dispositionKey = mode('disposition_key');
  const oce = p.own_content_equal;
  if (oce !== undefined && typeof oce !== 'boolean') throw new Error('receipt identity policy: identity.own_content_equal must be true/false');
  return { ...(oce ? { ownContentEqual: true } : {}), key: 'patch-id', whitespaceCounts: p.whitespace_counts as boolean, ownChangeLinesEqual: p.own_change_lines_equal as boolean, mainRef: p.main_ref, shallowDeepenDays: p.shallow_deepen_days, carry,
    ...(typeof dc === 'number' ? { diskCacheMax: dc } : {}), ...(roundKey ? { roundKey } : {}), ...(dispositionKey ? { dispositionKey } : {}) };
}

let cache: { path: string; mtimeMs: number; policy: ReceiptIdentityPolicy } | null = null;
export function resetReceiptIdentityPolicyCache(): void { cache = null; }
/** The live identity policy (re-read when the file changes). Throws when unreadable — callers treat that as «changed». */
export function loadReceiptIdentityPolicy(path = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY ?? RECEIPT_IDENTITY_POLICY_FILE): ReceiptIdentityPolicy {
  const m = statSync(path).mtimeMs;
  if (cache && cache.path === path && cache.mtimeMs === m) return cache.policy;
  const policy = parseReceiptIdentityPolicy(readFileSync(path, 'utf8'));
  cache = { path, mtimeMs: m, policy };
  return policy;
}

export type OwnIdentity =
  | { readonly ok: true; readonly head: string; readonly mergeBase: string; readonly patchId: string; readonly lines: string; readonly files: number }
  | { readonly ok: false; readonly reason: string };

const EMPTY = 'empty';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** THE-REVIEWER-LOOKS-WITHOUT-A-DOWNLOAD: a question for a commit that is not here. Without this git downloaded it by itself, and that download
 *  went on alone when the question ran out of time (12-31, a review server: 81,458 objects at a time). */
const LOOK = { env: { GIT_NO_LAZY_FETCH: '1' } };

function rev(git: GitRun, ref: string, look = false): string | null {
  const r = git(['rev-parse', '--verify', `${ref}^{commit}`], look ? LOOK : undefined);
  const s = r.stdout.trim().toLowerCase();
  return r.status === 0 && SHA40.test(s) ? s : null;
}

/** `head` resolved ⊕ its merge-base with the policy's main ref (what the identity is measured against). */
export function ownBase(git: GitRun, head: string, policy: ReceiptIdentityPolicy): { ok: true; head: string; mergeBase: string; main: string } | { ok: false; reason: string } {
  try {
    const h = rev(git, head, true);
    if (!h) return { ok: false, reason: `head ${head.slice(0, 12)} unreadable` };
    const m = rev(git, policy.mainRef);
    if (!m) return { ok: false, reason: `${policy.mainRef} unreadable` };
    const mb = git(['merge-base', m, h]);
    const mergeBase = mb.stdout.trim().toLowerCase();
    if (mb.status !== 0 || !SHA40.test(mergeBase)) return { ok: false, reason: NO_MERGE_BASE };
    // RECEIPT-IDENTITY-KEY-MEASURED-MAIN: the main sha this merge-base was measured against (a cache key must name THIS sha).
    return { ok: true, head: h, mergeBase, main: m };
  } catch (e) {
    return { ok: false, reason: `identity error: ${String(e).slice(0, 120)}` };
  }
}

/** ownBase for a full sha that is present: head and main (read live) in one process, then their merge-base · null = ask ownBase. */
function quickBase(git: GitRun, head: string, mainRef: string): { ok: true; head: string; mergeBase: string; main: string } | null {
  try {
    const r = git(['rev-parse', `${mainRef}^{commit}`, `${head}^{commit}`], LOOK);
    const [main, h, ...rest] = r.stdout.trim().toLowerCase().split('\n');
    if (r.status !== 0 || rest.length || h !== head || !SHA40.test(main ?? '')) return null;
    const mb = git(['merge-base', main!, h]), mergeBase = mb.stdout.trim().toLowerCase();
    return mb.status === 0 && SHA40.test(mergeBase) ? { ok: true, head: h, mergeBase, main: main! } : null;
  } catch { return null; }
}

/** For a door without an `ensure`: the commit git used to download by itself is fetched by name, once. Only where git would have done it. */
function fetchMissing(git: GitRun, head: string, mainRef: string): void {
  const remote = mainRef.split('/')[0]!;
  if (!SHA40.test(head) || process.env.GIT_NO_LAZY_FETCH === '1' || git(['cat-file', '-e', `${head}^{commit}`], LOOK).status === 0) return;
  if (git(['config', '--get', `remote.${remote}.promisor`]).stdout.trim() === 'true') git(['fetch', '-q', '--no-tags', remote, head]);
}

/** The identity of `head`'s PR-own diff (diff(merge-base(main, head), head)). Never throws. */
export function ownIdentity(git: GitRun, head: string, policy: ReceiptIdentityPolicy): OwnIdentity {
  const b = ownBase(git, head, policy);
  return b.ok ? identityAt(git, b.head, b.mergeBase, policy) : b;
}

/** The identity of the change `mergeBase..h` (both resolved shas). Never throws. */
export function identityAt(git: GitRun, h: string, mergeBase: string, policy: ReceiptIdentityPolicy): OwnIdentity {
  try {
    const d = git(['diff', '--no-ext-diff', '--no-color', '--binary', '--no-renames', mergeBase, h]);
    if (d.status !== 0) return { ok: false, reason: `diff ${mergeBase.slice(0, 12)}..${h.slice(0, 12)} failed` };
    const diff = d.stdout;
    const files = (diff.match(/^diff --git /gmu) ?? []).length;
    if (!diff.trim()) return { ok: true, head: h, mergeBase, patchId: EMPTY, lines: EMPTY, files: 0 };
    const pid = git(['patch-id', policy.whitespaceCounts ? '--verbatim' : '--stable'], { input: diff.endsWith('\n') ? diff : `${diff}\n` });
    const patchId = pid.status === 0 ? patchIdFromOutput(pid.stdout) : null;
    if (!patchId) return { ok: false, reason: `patch-id failed (${(pid.stderr || `rc ${pid.status}`).trim().slice(0, 120)})` };
    // A binary patch has no +/- lines to compare: its identity is the patch-id alone (the own-change-lines fallback is off).
    const binary = /^(?:GIT binary patch|Binary files )/mu.test(diff);
    const own = ownChangeLines(diff);
    const lines = binary ? `binary:${patchId}` : sha256(policy.whitespaceCounts ? own : own.replace(/[ \t\r]+/gu, ''));
    return { ok: true, head: h, mergeBase, patchId, lines, files };
  } catch (e) {
    return { ok: false, reason: `identity error: ${String(e).slice(0, 120)}` };
  }
}

/** Count the same signed, context-free lines used by identityAt, keeping multiplicity per file. */
function ownLineCounts(diff: string): Map<string, Map<string, number>> {
  const files = new Map<string, Map<string, number>>();
  let path = '';
  let inBody = false;
  for (const line of ownChangeLines(diff).split('\n')) {
    if (line.startsWith('diff --git ')) {
      path = '';
      inBody = false;
    } else if (!inBody && (line.startsWith('--- ') || line.startsWith('+++ '))) {
      const header = line.slice(4).replace(/\t$/u, '');
      if (header !== '/dev/null') path = header.replace(/^("?)[ab]\//u, '$1');
      inBody = line.startsWith('+++ ');
    } else if (inBody && path && (line.startsWith('+') || line.startsWith('-'))) {
      let counts = files.get(path);
      if (!counts) { counts = new Map(); files.set(path, counts); }
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }
  return files;
}

const oppositeLine = (line: string): string => (line.startsWith('+') ? '-' : '+') + line.slice(1);

/**
 * Compare signed PR lines against the result's PR diff. Main's diff from the old base can
 * account for missing lines only to the extent that the result doesn't undo them again.
 * For a stack's commit patches, cancel intermediate additions/removals within the stack.
 */
export function lostOwnChangeLines(
  own: string, result: string, absorbed = '', ownCommitPatches = false,
): { file: string; lines: number }[] {
  const resultFiles = ownLineCounts(result);
  const absorbedFiles = ownLineCounts(absorbed);
  const lost: { file: string; lines: number }[] = [];
  for (const [file, ownCounts] of ownLineCounts(own)) {
    const resultCounts = resultFiles.get(file);
    const absorbedCounts = absorbedFiles.get(file);
    let lines = 0;
    for (const [line, count] of ownCounts) {
      const opposite = oppositeLine(line);
      const required = count - (ownCommitPatches ? ownCounts.get(opposite) ?? 0 : 0);
      const kept = resultCounts?.get(line) ?? 0;
      const onMain = Math.max(0, (absorbedCounts?.get(line) ?? 0) - (resultCounts?.get(opposite) ?? 0));
      lines += Math.max(0, required - kept - onMain);
    }
    if (lines) lost.push({ file, lines });
  }
  return lost;
}

interface DiffRange { start: number; end: number }
interface DiffHunk { before: DiffRange; after: DiffRange; lines: string[] }
interface DiffFile { patch: string[]; hunks: DiffHunk[] }

function zeroContextFiles(diff: string): Map<string, DiffFile> {
  const files = new Map<string, DiffFile>();
  let file: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // With --no-renames both sides of this header encode the same path at equal widths.
      const names = line.slice('diff --git '.length);
      const path = names.slice(0, (names.length - 1) / 2).replace(/^("?)[ab]\//u, '$1');
      file = files.get(path) ?? { patch: [], hunks: [] };
      files.set(path, file);
      hunk = undefined;
    }
    file?.patch.push(line);
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (header && file) {
      const range = (lineNumber: string, count: string | undefined): DiffRange => {
        const length = Number(count ?? 1);
        const start = Number(lineNumber) - Number(length > 0);
        return { start, end: start + length };
      };
      hunk = { before: range(header[1]!, header[2]), after: range(header[3]!, header[4]), lines: [] };
      file.hunks.push(hunk);
    } else if (hunk && (line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) {
      // Keep the no-newline marker with the signed line it qualifies.
      if (line.startsWith('\\')) {
        const last = hunk.lines.length - 1;
        hunk.lines[last] += `\n${line}`;
      } else {
        hunk.lines.push(line);
      }
    }
  }
  return files;
}

function overlaps(a: DiffRange, b: DiffRange): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  return a.start < b.end && b.start < a.end;
}

/** Project a base hunk onto main, including the replacement lines of overlapping main edits. */
function onMain(range: DiffRange, edits: readonly DiffHunk[]): DiffRange {
  let start = range.start;
  let end = range.end;
  for (const { before, after } of edits) {
    const delta = (after.end - after.start) - (before.end - before.start);
    if (delta === 0) continue;
    if (overlaps(range, before)) {
      start = Math.min(start, after.start);
      end = before.end >= range.end ? after.end : end + delta;
    } else if (before.end <= range.start) {
      start += delta;
      end += delta;
    }
  }
  return { start, end };
}

/** Report own files absent from the result diff and own hunk locations left verbatim on main. */
export function droppedOwnHunks(
  own: string, result: string, main: string, ownCommitPatches: boolean,
  /** told each line that counts, with its sign */ named?: (file: string, line: string) => void,
): { file: string; lines: number }[] {
  const resultFiles = zeroContextFiles(result);
  const mainFiles = zeroContextFiles(main);
  const missing = new Map(lostOwnChangeLines(own, result, main, ownCommitPatches).map(({ file, lines }) => [file, lines]));
  const dropped: { file: string; lines: number }[] = [];
  for (const [file, patch] of zeroContextFiles(own)) {
    const resultFile = resultFiles.get(file);
    const mainFile = mainFiles.get(file);
    if (!resultFile) {
      const lines = missing.get(file);
      if (lines !== undefined || (!patch.hunks.length && patch.patch.join('\n').trimEnd() !== mainFile?.patch.join('\n').trimEnd())) {
        dropped.push({ file, lines: lines ?? 0 });
      }
      continue;
    }
    // Stack commit patches have different preimages. Only compare file membership for stacks.
    if (ownCommitPatches) continue;
    const mainHunks = mainFile?.hunks ?? [];
    let lines = 0;
    for (const hunk of patch.hunks) {
      const location = onMain(hunk.before, mainHunks);
      const insertion = hunk.before.start === hunk.before.end;
      if (resultFile.hunks.some(({ before }) => overlaps(location, before)
        || (insertion && before.start === before.end && (before.start === location.start || before.start === location.end)))) continue;
      const localMain = new Map<string, number>();
      for (const edit of mainHunks) {
        if (!overlaps(hunk.before, edit.before)) continue;
        for (const line of edit.lines) localMain.set(line, (localMain.get(line) ?? 0) + 1);
      }
      // Both sides replaced the same base line. Keeping main verbatim turns the PR's
      // replacement into an adjacent insertion. Credit only exact added lines there.
      if (!insertion && localMain.size) for (const edit of resultFile.hunks) {
        const { start, end } = edit.before;
        if (start !== end || (start !== location.start && start !== location.end)) continue;
        for (const line of edit.lines) if (line.startsWith('+')) localMain.set(line, (localMain.get(line) ?? 0) + 1);
      }
      for (const line of hunk.lines) {
        const absorbed = localMain.get(line) ?? 0;
        if (absorbed) localMain.set(line, absorbed - 1);
        else { lines++; named?.(file, line); }
      }
    }
    if (lines) dropped.push({ file, lines });
  }
  return dropped;
}

export const NO_MERGE_BASE = 'no merge-base with main';
/** The failure says the head itself could not be read (ownBase's own wording) — the only miss worth sharing across processes. */
export const headUnreadable = (id: OwnIdentity): boolean => !id.ok && /^head \S+ unreadable$/u.test(id.reason);

/**
 * RECEIPT-IDENTITY-NO-MERGE-BASE (12-06: 1,551 `receipt.unmeasured` «old: no merge-base with main» in 8 h on 35 PRs — the HQ land
 * repo is a shallow partial clone whose main history starts 12-05 11:50, so every head branched before that had no merge-base →
 * the receipt was voided → re-pregate / re-review). Deepen main back `shallowDeepenDays` with ONE fetch, only when the repo is
 * shallow, `mainRef` is a remote ref, and `head` itself is inside that window (an older head would not be helped — no refetch loop).
 */
export function deepenShallowMain(git: GitRun, head: string, policy: ReceiptIdentityPolicy, now = Date.now()): { deepened: boolean; attempted: boolean; reason: string } {
  try {
    if (git(['rev-parse', '--is-shallow-repository']).stdout.trim() !== 'true') return { deepened: false, attempted: false, reason: 'not shallow' };
    const m = /^([^/]+)\/(.+)$/u.exec(policy.mainRef);
    if (!m || git(['remote', 'get-url', m[1]!]).status !== 0) return { deepened: false, attempted: false, reason: `${policy.mainRef} is not a remote ref` };
    const sinceMs = now - policy.shallowDeepenDays * 86_400_000;
    const ct = Number(git(['log', '-1', '--format=%ct', head]).stdout.trim()) * 1000;
    if (!Number.isFinite(ct) || ct <= 0) return { deepened: false, attempted: false, reason: `head ${head.slice(0, 12)} date unreadable` };
    if (ct < sinceMs) return { deepened: false, attempted: false, reason: `head older than identity.shallow_deepen_days (${policy.shallowDeepenDays})` };
    const since = new Date(sinceMs).toISOString().slice(0, 10);
    const f = git(['fetch', '-q', `--shallow-since=${since}`, m[1]!, `+refs/heads/${m[2]!}:refs/remotes/${m[1]!}/${m[2]!}`]);
    return f.status === 0 ? { deepened: true, attempted: true, reason: `deepened ${policy.mainRef} since ${since}` } : { deepened: false, attempted: true, reason: `deepen failed (${(f.stderr || `rc ${f.status}`).trim().slice(0, 120)})` };
  } catch (e) {
    return { deepened: false, attempted: false, reason: `deepen error: ${String(e).slice(0, 120)}` };
  }
}

/**
 * LAND-DECIDE-IDENTITY-DISK-CACHE (12-07 08:3x 실측: land tick decide 1,548 s of 2,562 s · 600 s budget · 67 lands deferred «tick budget
 * spent» per tick · ps sampling of the tick: ~20 % of wall in `git diff --binary` ⊕ `patch-id` re-measuring the same heads every tick —
 * the memo above died with each tick process). A measured identity is a pure function of (head · merge-base · whitespace mode), so it
 * is kept in a JSON-lines file and read back by the next tick. Only `ok` identities are stored (a failure is retried, see `failed`).
 */
export interface IdentityStore { get(key: string): OwnIdentity | undefined; set(key: string, id: OwnIdentity): void }
/** File-backed identity store: loaded once per process · appended on set · compacted to the newest `max()` rows when it doubles. */
/** LAND-DECIDE-BUDGET-STARVE (12-09: the review-loop tick ran 20–38 min on the loaded HQ — thousands of rev-parse · merge-base calls,
 *  0.1 % CPU): the measured identities every process of this state root shares (the land graph's disk store · keys are shas, so the
 *  repo checkout that measured them does not matter). Positive results only — a miss stays per process. */
export function sharedIdentityStore(stateRoot: string): IdentityStore {
  return fileIdentityStore(resolve(stateRoot, 'land-graph', 'receipt-identity-cache.jsonl'), () => { try { return loadReceiptIdentityPolicy().diskCacheMax; } catch { return undefined; } });
}

/** LAND-DECIDE-BUDGET-STARVE: a small JSON map of unreadable heads → last miss (ms) · entries older than keepMs are dropped on write. */
export function fileMissStore(file: string, keepMs = 3_600_000): { get(key: string): number | undefined; set(key: string, atMs: number): void } {
  let map: Record<string, number> | null = null;
  const load = (): Record<string, number> => {
    if (map) return map;
    try { const j = JSON.parse(readFileSync(file, 'utf8')) as unknown; map = j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, number> : {}; } catch { map = {}; }
    return map;
  };
  return {
    get(key) { const v = load()[key]; return typeof v === 'number' && Number.isFinite(v) ? v : undefined; },
    set(key, atMs) {
      const m = load();
      m[key] = atMs;
      for (const [k, v] of Object.entries(m)) if (typeof v !== 'number' || atMs - v > keepMs) delete m[k];
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(m));
      renameSync(tmp, file);
    },
  };
}

export function fileIdentityStore(file: string, max: () => number | undefined): IdentityStore {
  let map: Map<string, OwnIdentity> | null = null;
  let lines = 0;
  const load = (): Map<string, OwnIdentity> => {
    if (map) return map;
    map = new Map();
    try {
      for (const l of readFileSync(file, 'utf8').split('\n')) {
        if (!l) continue;
        lines++;
        try { const r = JSON.parse(l) as { k?: unknown; id?: OwnIdentity }; if (typeof r.k === 'string' && r.id?.ok) { map.delete(r.k); map.set(r.k, r.id); } } catch { /* a torn row is skipped */ }
      }
    } catch { /* no file yet */ }
    return map;
  };
  return {
    get(key) { const n = max(); return n ? load().get(key) : undefined; },
    set(key, id) {
      const n = max();
      if (!n || !id.ok) return;
      const m = load();
      m.delete(key); m.set(key, id);
      mkdirSync(dirname(file), { recursive: true });
      if (lines + 1 > 2 * n) {
        const keep = [...m.entries()].slice(-n);
        writeFileSync(`${file}.tmp`, keep.map(([k, v]) => JSON.stringify({ k, id: v })).join('\n') + '\n');
        renameSync(`${file}.tmp`, file);
        lines = keep.length;
      } else { appendFileSync(file, `${JSON.stringify({ k: key, id })}\n`); lines++; }
    },
  };
}

export type IdentityMatch =
  | { readonly same: true; readonly via: 'same-head' | 'patch-id' | 'own-change-lines' | 'recorded-patch-id' | 'own-content'; readonly patchId: string }
  | { readonly same: false; readonly unmeasured: boolean; readonly reason: string };

/**
 * SMART-RECEIPT-GAPS-STACK (대표 12-16 «병합만 바뀐 head 는 승계» · 12-17 감사 #47331 · #47340 · 스택 #47294→#47330→#47344): a stacked PR
 * measured with its base PR's change in its own diff; after the base lands the PR merges main and its own diff shrinks to its own
 * part — the patch-id changes though not one byte of the PR moved. «Same change» then = all of:
 *   ① merge only — `old` is an ancestor of `new` and `new` adds no non-merge commit outside main (`rev-list --no-merges new ^old ^main`);
 *   ② every file in the old OR new PR-own diff has the same blob (mode ⊕ id) at both heads (`ls-tree -z` · absent at either = not same).
 * ② makes an evil merge (a merge commit that edits a PR file) and a conflict resolution a change. true = same · otherwise why not:
 * `unmeasured: false` = measured and different · `unmeasured: true` = git could not answer (read failure · exception · an
 * `--is-ancestor` exit other than 0/1) — never same either way (fail closed), but a reader can tell «different» from «don't know».
 * Main's OTHER changes are the receipts' own overlap rules (no-spin · receipt-carry), not this.
 */
export type OwnContentVerdict = true | { readonly unmeasured: boolean; readonly reason: string };
export function ownContentEqual(git: GitRun, a: { head: string; mergeBase: string }, b: { head: string; mergeBase: string }): OwnContentVerdict {
  const differ = (reason: string) => ({ unmeasured: false, reason });
  const unknown = (reason: string) => ({ unmeasured: true, reason });
  try {
    if (!SHA40.test(a.head) || !SHA40.test(b.head) || !SHA40.test(a.mergeBase) || !SHA40.test(b.mergeBase)) return unknown('heads unreadable');
    // `merge-base --is-ancestor`: 0 = ancestor · 1 = not an ancestor · anything else (128 bad object · spawn failure) = git error.
    const anc = git(['merge-base', '--is-ancestor', a.head, b.head]).status;
    if (anc === 1) return differ('not merge-only (old head is not an ancestor)');
    if (anc !== 0) return unknown(`ancestry unreadable (merge-base --is-ancestor rc=${String(anc)})`);
    const own = git(['rev-list', '--no-merges', b.head, `^${a.head}`, `^${b.mergeBase}`]);
    if (own.status !== 0) return unknown('commits unreadable');
    if (own.stdout.trim()) return differ('not merge-only (new own commit)');
    const names = (x: string, y: string): string[] | null => {
      const r = git(['diff', '--name-only', '-z', '--no-renames', x, y]);
      return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
    };
    const fa = names(a.mergeBase, a.head); const fb = names(b.mergeBase, b.head);
    if (!fa || !fb) return unknown('own files unreadable');
    const files = [...new Set([...fa, ...fb])];
    if (!files.length) return differ('empty own change');
    const tree = (rev: string): Map<string, string> | null => {
      const r = git(['ls-tree', '-r', '-z', '--full-tree', rev, '--', ...files]);
      if (r.status !== 0) return null;
      const m = new Map<string, string>();
      for (const rec of r.stdout.split('\0')) {
        const tab = rec.indexOf('\t');
        if (tab < 0) continue;
        const meta = rec.slice(0, tab).split(' ');
        if (meta.length === 3 && meta[1] === 'blob') m.set(rec.slice(tab + 1), `${meta[0]} ${meta[2]}`);
      }
      return m;
    };
    const ta = tree(a.head); const tb = tree(b.head);
    if (!ta || !tb) return unknown('trees unreadable');
    const moved = files.find((f) => { const x = ta.get(f); return x === undefined || x !== tb.get(f); });
    return moved ? differ(`PR file changed: ${moved}`) : true;
  } catch (e) { return unknown(`own content error: ${String(e).slice(0, 120)}`); }
}

/** Do `oldHead` and `newHead` carry the same PR-own change? Unreadable = not the same (`unmeasured: true`). */
export function compareIdentity(a: OwnIdentity, b: OwnIdentity, policy: ReceiptIdentityPolicy): IdentityMatch {
  if (!a.ok) return { same: false, unmeasured: true, reason: `old: ${a.reason}` };
  if (!b.ok) return { same: false, unmeasured: true, reason: `new: ${b.reason}` };
  if (a.head === b.head) return { same: true, via: 'same-head', patchId: b.patchId };
  if (a.patchId === b.patchId) return { same: true, via: 'patch-id', patchId: b.patchId };
  if (policy.ownChangeLinesEqual && a.lines === b.lines) return { same: true, via: 'own-change-lines', patchId: b.patchId };
  return { same: false, unmeasured: false, reason: 'PR-own diff changed' };
}

/** A patch-id a receipt recorded at write time (whitespaceCounts = it was taken with `--verbatim`). */
export interface RecordedPatchId { readonly patchId: string; readonly whitespaceCounts: boolean }

export interface ReceiptIdentity {
  /** Memoized identity of a head (heads are immutable; main only matters through the merge-base, which a head fixes). */
  of(head: string): OwnIdentity;
  /** Memoized comparison; an unmeasured side is reported once through `onUnmeasured`. */
  same(oldHead: string, newHead: string): IdentityMatch;
  /** Does a receipt of `kind` measured on `oldHead` stand for `newHead`? (policy carry switch ⊕ identity) · `recorded` = the patch-id
   *  the receipt recorded when it was written ⊕ its whitespace mode (pregate `patchId` = `--stable` → whitespaceCounts false): it
   *  decides when `oldHead` cannot be measured here (equal → carried · different → changed) — only when its mode is the policy's
   *  (a whitespace-blind record never stands for a whitespace-counting identity: fail closed). */
  carries(kind: ReceiptKind, oldHead: string, newHead: string, recorded?: RecordedPatchId): IdentityMatch;
  /** REVIEW-WAIVER-FRESH-HEAD: the key `same` compares — two measured heads have equal keys iff `same` says so (own change lines when
   *  the policy allows them, else the patch-id) · null = unmeasured / empty diff / policy unreadable (fail closed: keyed by head). */
  key(head: string): string | null;
}

/** The identity key `compareIdentity` decides on: own change lines when `ownChangeLinesEqual` (patch-id equality implies equal own
 *  change lines, so this one value covers both rules), else the patch-id · null for a failed or empty identity. */
export function identityKey(id: OwnIdentity, policy: Pick<ReceiptIdentityPolicy, 'ownChangeLinesEqual'>): string | null {
  if (!id.ok || id.patchId === EMPTY) return null;
  return policy.ownChangeLinesEqual ? `lines:${id.lines}` : `patch:${id.patchId}`;
}

/**
 * The shared identity door (land graph decide · train intake / review node · pregate receipt reuse · `eln self review`).
 * `ensure(head)` may fetch a missing head before it is read (the land graph fetches `pull/N/head`).
 */
export function createReceiptIdentity(o: {
  readonly git: GitRun; readonly policy: () => ReceiptIdentityPolicy;
  readonly ensure?: (head: string) => void;
  readonly onUnmeasured?: (head: string, reason: string) => void;
  /** How long an unreadable head stays unreadable before it is read again (default 10 min). */
  readonly retryMs?: number;
  /** LAND-DECIDE-IDENTITY-DISK-CACHE: a measured identity outlives the process (key = head ⊕ merge-base ⊕ whitespace — all immutable). */
  readonly store?: IdentityStore;
  /** LAND-DECIDE-BUDGET-STARVE: how long one read of the main ref is trusted (default 15 s · 0 = every call reads it). */
  readonly mainRefTtlMs?: number;
  readonly now?: () => number;
  /** LAND-DECIDE-BUDGET-STARVE: when a head was last found unreadable (a gone head · a failed fetch) — shared across tick processes so
   *  a gone head is not fetched again by every tick before retryMs passes. Absent = the in-process memo only. */
  readonly missStore?: { get(key: string): number | undefined; set(key: string, atMs: number): void };
}): ReceiptIdentity {
  const ids = new Map<string, OwnIdentity>();
  // LAND-DECIDE-BUDGET-STARVE (12-09 실측: one land decide re-measure of a PR with reviews on older heads took 17–40 s on the loaded
  // HQ — every carry check re-ran ensure · rev-parse ×2 · merge-base for BOTH heads, and the current head once per older review).
  // The identity of a head is a function of (head, main sha, whitespace knob): measured once per main sha in a process. The main ref
  // itself is read at most once per mainRefTtlMs, so a main that moves mid-tick is seen within that window.
  const clock = o.now ?? Date.now;
  const byMain = new Map<string, OwnIdentity>();
  let mainRead: { ref: string; sha: string | null; at: number } | null = null;
  const mainShaNow = (ref: string, live = false): string | null => {
    const ttl = o.mainRefTtlMs ?? 15_000;
    const t = clock();
    if (!live && mainRead && mainRead.ref === ref && ttl > 0 && t - mainRead.at < ttl) return mainRead.sha;
    const r = o.git(['rev-parse', '--verify', `${ref}^{commit}`]);
    const sha = r.stdout.trim().toLowerCase();
    mainRead = { ref, sha: r.status === 0 && SHA40.test(sha) ? sha : null, at: t };
    return mainRead.sha;
  };
  const failed = new Map<string, { at: number; id: OwnIdentity }>();
  let deepenTried = false;
  const reported = new Set<string>();
  const of = (head: string): OwnIdentity => {
    const h = head.toLowerCase();
    let policy: ReceiptIdentityPolicy;
    try { policy = o.policy(); } catch (e) { return { ok: false, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
    // A failure is remembered for a while (a gone head would otherwise be fetched on every land tick); then retried.
    const fk = `${h}\0${policy.mainRef}\0${policy.whitespaceCounts}`;
    const miss = failed.get(fk);
    if (miss && Date.now() - miss.at < (o.retryMs ?? 600_000)) return miss.id;
    const missAt = (() => { try { return o.missStore?.get(fk); } catch { return undefined; } })();
    if (!miss && missAt !== undefined && Date.now() - missAt < (o.retryMs ?? 600_000)) {
      return { ok: false, reason: `head ${h.slice(0, 12)} unreadable (seen ${Math.round((Date.now() - missAt) / 1000)} s ago · retried after ${Math.round((o.retryMs ?? 600_000) / 1000)} s)` };
    }
    const mainSha = SHA40.test(h) ? mainShaNow(policy.mainRef) : null;
    // `main\0` keys share the disk store (the next tick process reads them back while main has not moved).
    const mk = mainSha ? `main\0${h}\0${mainSha}\0${policy.whitespaceCounts}` : null;
    const known = mk ? byMain.get(mk) ?? (() => { try { return o.store?.get(mk); } catch { return undefined; } })() : undefined;
    if (known) { byMain.set(mk!, known); return known; }
    // RECEIPT-IDENTITY-KEY-MEASURED-MAIN (#44540 review must #1): a measured identity is stored under the `main\0` key of the main
    // sha it was MEASURED against (ownBase reads main live) — never under the TTL-cached sha when main moved inside mainRefTtlMs.
    let measuredMain: string | null = null;
    const remember = (id: OwnIdentity): OwnIdentity => {
      const key = measuredMain ? `main\0${h}\0${measuredMain}\0${policy.whitespaceCounts}` : mk;
      if (key && id.ok) { byMain.set(key, id); try { o.store?.set(key, id); } catch { /* the in-process memo still holds it */ } }
      return id;
    };
    // LAND-DECIDE-READS-ONCE: main moved, the head did not. Two git processes answer for a head that is here (it was five, ~100 ms each
    // on the loaded HQ). Anything they do not answer takes the full path below, which names the cause.
    const measured = mainSha ? quickBase(o.git, h, policy.mainRef) : null;
    if (!measured) try { if (o.ensure) o.ensure(h); else fetchMissing(o.git, h, policy.mainRef); } catch { /* the read below reports the missing head */ }
    // The identity is cached on everything it is computed from: the head ⊕ its merge-base with main (re-read every call, one
    // git call — a moved main that moves the merge-base re-measures) ⊕ the whitespace knob.
    let b = measured ?? ownBase(o.git, h, policy);
    // RECEIPT-IDENTITY-NO-MERGE-BASE: a cut shallow main is deepened once per process, then the merge-base is read again.
    // Only an actual fetch attempt spends the one try: an ineligible head (outside the window) never blocks a later eligible one.
    if (!b.ok && b.reason === NO_MERGE_BASE && !deepenTried) {
      const d = deepenShallowMain(o.git, h, policy);
      if (d.attempted) deepenTried = true;
      if (d.deepened) b = ownBase(o.git, h, policy);
    }
    if (b.ok && SHA40.test(h)) {
      measuredMain = b.main;
      if (b.main !== mainSha) mainRead = { ref: policy.mainRef, sha: b.main, at: clock() };  // the newest main read wins the TTL
    }
    const k = b.ok ? `${b.head}\0${b.mergeBase}\0${policy.whitespaceCounts}` : fk;
    const hit = ids.get(k) ?? (b.ok ? (() => { try { return o.store?.get(k); } catch { return undefined; } })() : undefined);
    if (hit) { ids.set(k, hit); return remember(hit); }
    const id = b.ok ? identityAt(o.git, b.head, b.mergeBase, policy) : b;
    if (id.ok) { ids.set(k, id); remember(id); try { o.store?.set(k, id); } catch { /* the in-process memo still holds it */ } }
    else {
      failed.set(fk, { at: Date.now(), id });
      // RECEIPT-IDENTITY-MISS-HEAD-ONLY (#44540 review must #2): only a head that cannot be read is shared with the next tick
      // processes — a transient main lookup · merge-base · identity failure is re-measured by the next process at once.
      if (headUnreadable(id)) { try { o.missStore?.set(fk, Date.now()); } catch { /* the in-process memo still holds it */ } }
    }
    if (!id.ok && !reported.has(fk)) { reported.add(fk); try { o.onUnmeasured?.(h, id.reason); } catch { /* observation only */ } }
    return id;
  };
  const contentMemo = new Map<string, OwnContentVerdict>();
  // what main changed since a review, by (head · main · the reviewed merge-base): three fixed commits, one answer. Unmeasured is not kept.
  const impactMemo = new Map<string, import('../receipt-carry/across-main.js').AcrossMain>();
  const ownSame = (oldHead: string, newHead: string): IdentityMatch => {
    if (oldHead.toLowerCase() === newHead.toLowerCase()) return { same: true, via: 'same-head', patchId: '' };
    let policy: ReceiptIdentityPolicy;
    try { policy = o.policy(); } catch (e) { return { same: false, unmeasured: true, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
    const a = of(oldHead); const b = of(newHead);
    const m = compareIdentity(a, b, policy);
    // SMART-RECEIPT-GAPS-STACK: the own diff changed only because main absorbed part of it — every PR-touched file kept its bytes.
    if (m.same || m.unmeasured || !policy.ownContentEqual || !a.ok || !b.ok) return m;
    const ck = `${a.head}\0${b.head}\0${a.mergeBase}\0${b.mergeBase}`;
    let eq = contentMemo.get(ck);
    // only a measured verdict is memoized — a transient git failure must not pin «unmeasured» for this pair.
    if (eq === undefined) { eq = ownContentEqual(o.git, a, b); if (eq === true || !eq.unmeasured) contentMemo.set(ck, eq); }
    if (eq === true) return { same: true, via: 'own-content', patchId: b.patchId };
    // a git failure here is «don't know», not «different» — still no carry (fail closed) but flagged unmeasured.
    return eq.unmeasured ? { same: false, unmeasured: true, reason: `${m.reason} · own-content unmeasured: ${eq.reason}` } : m;
  };
  // GUARDED-REPAIR: the fleet repaired a guarded pull request between two heads: they are not the same change to anybody. Fixed commits: read once.
  const marks = new Map<string, boolean>();
  const marked = (from: string, to: string): boolean | null => {
    const key = `${from}\0${to}`.toLowerCase();
    const mark = marks.get(key) ?? guardedRepairBetween(o.git, from, to);
    if (mark !== null) marks.set(key, mark);
    return mark;
  };
  const unlessRepaired = (oldHead: string, newHead: string, m: IdentityMatch): IdentityMatch => {
    if (!m.same || oldHead.toLowerCase() === newHead.toLowerCase()) return m;
    const mark = marked(oldHead, newHead);
    return mark === false ? m : { same: false, unmeasured: mark === null, reason: mark ? 'guarded repair since then' : 'guarded repair mark unreadable' };
  };
  const same = (oldHead: string, newHead: string): IdentityMatch => unlessRepaired(oldHead, newHead, ownSame(oldHead, newHead));
  const carries: ReceiptIdentity['carries'] = (kind, oldHead, newHead, recorded) => {
      if (oldHead.toLowerCase() === newHead.toLowerCase()) return { same: true, via: 'same-head', patchId: '' };
      let policy: ReceiptIdentityPolicy;
      try { policy = o.policy(); } catch (e) { return { same: false, unmeasured: true, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
      if (!policy.carry[kind]) return { same: false, unmeasured: false, reason: `identity.carry.${kind} off` };
      const m = ownSame(oldHead, newHead);
      if (kind === 'review-clear' && m.same) {
        const { standsAcrossMain } = require('../receipt-carry/across-main.js') as typeof import('../receipt-carry/across-main.js');
        const previous = of(oldHead);
        const main = mainShaNow(policy.mainRef, true);   // a clear verdict rests on this: main as it is now, not as it was up to 15 s ago
        const ik = previous.ok && main ? `${newHead.toLowerCase()}\0${main}\0${previous.mergeBase}` : null;
        const impact = (ik ? impactMemo.get(ik) : undefined) ?? (previous.ok ? standsAcrossMain(o.git, 'review-clear', newHead, main ?? policy.mainRef, previous.mergeBase) : undefined);
        if (ik && impact && impact.answer !== 'unread') impactMemo.set(ik, impact);
        if (!impact?.stands) return { same: false, unmeasured: !impact || impact.answer === 'unread', reason: 'Main impact requires review' };
      }
      // The old head cannot be measured here, but the receipt recorded its PR-own patch-id when it was written: judge on that.
      const rec = recorded?.patchId.toLowerCase();
      if (m.same || !m.unmeasured || !rec || !SHA40.test(rec) || !m.reason.startsWith('old: ')) return m;
      if (recorded!.whitespaceCounts !== policy.whitespaceCounts) return m;
      const cur = of(newHead);
      if (!cur.ok) return m;
      return cur.patchId === rec
        ? { same: true, via: 'recorded-patch-id', patchId: cur.patchId }
        : { same: false, unmeasured: false, reason: 'PR-own diff changed (recorded patch-id)' };
  };
  return {
    of, same,
    key(head) {
      let policy: ReceiptIdentityPolicy;
      try { policy = o.policy(); } catch { return null; }
      const id = of(head), key = identityKey(id, policy);
      return key && id.ok && marked(id.mergeBase, id.head) !== false ? null : key;   // a ruling on such a head is filed under this one head
    },
    // A failed review stands until a review of the new head: the mark frees nothing.
    carries: (kind, oldHead, newHead, recorded) => {
      const m = carries(kind, oldHead, newHead, recorded);
      return kind === 'review-fail' ? m : unlessRepaired(oldHead, newHead, m);
    },
  };
}

/** One `receipt.carried` observation (dedupe key = pr ⊕ kind ⊕ from ⊕ to). */
export interface ReceiptCarried { readonly pr: number; readonly kind: ReceiptKind; readonly from_head: string; readonly to_head: string; readonly patch_id: string; readonly via: string }

/** Wrap a sink so the same carry is written once per process (the land graph re-decides every tick). */
export function carriedOnce(sink: (c: ReceiptCarried) => void): (c: ReceiptCarried) => void {
  const seen = new Set<string>();
  return (c) => {
    const k = `${c.pr}\0${c.kind}\0${c.from_head}\0${c.to_head}`;
    if (seen.has(k)) return;
    seen.add(k);
    try { sink(c); } catch { /* observation only */ }
  };
}

/**
 * REVIEW-ROUND-BY-DIFF (SMART-RECEIPT §4.4 · audit 12-11 §2 ⑦): heads grouped by the door's PR-own diff identity — one group per
 * change, oldest head order kept. A head joins the first group holding a head of the same identity (`same` = the door's
 * `same` · memoized there). An unmeasured comparison never merges (fail closed: an unreadable head is its own group).
 */
export function identityGroups(heads: readonly string[], same: (oldHead: string, newHead: string) => IdentityMatch): string[][] {
  const groups: string[][] = [];
  for (const raw of heads) {
    const h = raw.toLowerCase();
    if (groups.some(g => g.includes(h))) continue;
    const g = groups.find(x => x.some(o => { try { return same(o, h).same; } catch { return false; } }));
    if (g) g.push(h); else groups.push([h]);
  }
  return groups;
}

/**
 * REVIEW-WAIVER-FRESH-HEAD (audit 12-11 §2 ⑧): the key a disposition of PR `pr` on `head` is filed under — `pr@<identity key>` when the
 * door measured the head's PR-own diff (a main-merge-only head files under the same key), else the legacy `pr:head` (fail closed:
 * an unmeasured head keeps its own key). `ownDiffId` = the door's `key(head)` (identityKey · equal iff the door's `same`), or null
 * when unmeasured / the policy keys dispositions by head.
 */
export function dispositionKeyOf(pr: number, head: string, ownDiffId: string | null | undefined): string {
  return ownDiffId && /^(?:lines|patch):\S+$/u.test(ownDiffId) ? `${pr}@${ownDiffId}` : `${pr}:${head.toLowerCase()}`;
}
