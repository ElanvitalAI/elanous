// kit/work-pull/panes-cache — WORK-NEXT-NO-SIDE-LS-CHILD (0.4.12 P0 · OP 12-12 02:50 KST).
// S: every `eln work next` (and every in-process TUI knock) that asked for owners' activity spawned `eln side ls --json` —
//    a second bun boot per pull (110~120% CPU, ~1 s each). 12-12 02:50 HQ load 54: the top 5 CPU rows were those children,
//    each under a hand's `work next --json --seat HAND-NN`; work-next.jsonl = 1,190 pulls in 58 min (31 hands · ~55 s apart ·
//    98% «일감 0»).
// A: the same federation list the child printed (`federation().list()` · its `panes` rows — the only field parsePanes reads),
//    read IN PROCESS and shared through one small file under the instance root for `panes.ttl_s` (graphs/policies/work-pull.yaml).
//    Every pull within the ttl — any seat, any process on this instance — reads the file; a stale file (≤ max_stale_s) is
//    used while one in-process refresh runs. One refresher at a time across processes (`<file>.lock`, O_EXCL · a lock older
//    than max_stale is taken over). `work next` waits at most panes.refresh_wait_s. Child processes: 0.
// 세 얼굴: 관측 = debug `pool work-next-panes-refresh` rows (ok · ms · panes / error) · 판단 근거 = the file's `atMs` against
//          the policy ttl · 수복과 인계 = a failed refresh keeps the last good file (until max_stale) · none = «panes
//          unreadable» (every owner counts as active · no lease is taken — the pre-fix failure path of the child read).
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { PANES_CACHE_DEFAULT, type PanesCachePolicy } from './policy.js';

export const panesCachePath = (root: string = effectiveInstanceRoot()): string => join(root, 'steward', 'work-next-panes.json');

/** One federation pane listing — the `els ls` answer body (`{ panes: [...] , ... }`). */
export type PanesFetch = () => Promise<unknown>;

/** The live read: this host's els ⊕ the registered hosts ⊕ herdr, in process (what `eln side ls --json` printed, minus the
 *  viewer terminal size and the loop/organ rows — parsePanes reads `panes` only). */
export const liveFederationPanes: PanesFetch = async () => {
  const { federation } = await import('../../els/federation-client.js');
  const answer = await federation().list();
  if (answer.exitCode !== 0) throw new Error(`els ls rc=${answer.exitCode}: ${answer.message.slice(0, 120)}`);
  return JSON.parse(answer.message) as unknown;
};

export interface PanesCacheDeps {
  readonly path?: string;
  readonly fetch?: PanesFetch;
  readonly now?: () => number;
}

/** The file, if readable: the body and its age. */
export function readPanesCache(path: string, nowMs: number): { body: unknown; ageMs: number } | null {
  try {
    if (!existsSync(path)) return null;
    const row = JSON.parse(readFileSync(path, 'utf8')) as { atMs?: unknown; body?: unknown };
    if (typeof row.atMs !== 'number' || !Number.isFinite(row.atMs) || !row.body || typeof row.body !== 'object') return null;
    return { body: row.body, ageMs: Math.max(0, nowMs - row.atMs) };
  } catch { return null; }
}

function writePanesCache(path: string, body: unknown, atMs: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ atMs, body }));
  renameSync(tmp, path);
}

let inflight: Promise<unknown> | null = null;

/** The cross-process refresher lock: O_EXCL create carrying this refresher's token. A lock older than `staleMs` (a
 *  refresher that died) is taken over by an atomic rename to a private name first — of two racing takers only one wins
 *  the rename. Any filesystem failure = no lock (the caller reads what the file has · never throws). */
function takeLock(lock: string, token: string, nowMs: number, staleMs: number): boolean {
  try {
    mkdirSync(dirname(lock), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try { const fd = openSync(lock, 'wx'); try { writeFileSync(fd, token); } finally { closeSync(fd); } return true; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
        if (nowMs - statSync(lock).mtimeMs <= staleMs) return false;
        const grave = `${lock}.stale.${token}`;
        renameSync(lock, grave); // throws (ENOENT) when another taker renamed it first → no lock here
        try { unlinkSync(grave); } catch { /* a leftover grave is harmless */ }
      }
    }
  } catch { /* unwritable root · lost the takeover race */ }
  return false;
}

/** Release only our own lock (a taker may have replaced a lock it judged dead). */
function releaseLock(lock: string, token: string): void {
  try { if (readFileSync(lock, 'utf8') === token) unlinkSync(lock); } catch { /* already gone */ }
}

/** One refresh — in this process concurrent callers share it; across processes the lock holder refreshes and the others
 *  answer null at once (they keep reading the file). Success writes the file; failure keeps the old one. */
export function refreshPanes(deps: PanesCacheDeps & { lockStaleMs?: number } = {}): Promise<unknown> {
  if (inflight) return inflight;
  const path = deps.path ?? panesCachePath();
  const now = deps.now ?? Date.now;
  const started = now();
  const lock = `${path}.lock`;
  const token = `${process.pid}-${started}-${Math.random().toString(36).slice(2)}`;
  if (!takeLock(lock, token, started, deps.lockStaleMs ?? PANES_LOCK_STALE_DEFAULT_MS)) {
    debug.log('pool', 'work-next-panes-refresh', { skipped: 'another-refresher' });
    return Promise.resolve(null);
  }
  inflight = (async () => {
    try {
      const body = await (deps.fetch ?? liveFederationPanes)();
      const panes = (body as { panes?: unknown })?.panes;
      if (!Array.isArray(panes)) throw new Error('els ls: no panes');
      try { writePanesCache(path, body, now()); } catch (error) { debug.log('pool', 'work-next-panes-write-failed', { error: String(error).slice(0, 200) }); }
      debug.log('pool', 'work-next-panes-refresh', { ok: true, ms: now() - started, panes: panes.length });
      return body;
    } catch (error) {
      debug.log('pool', 'work-next-panes-refresh', { ok: false, ms: now() - started, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
      return null;
    } finally { inflight = null; releaseLock(lock, token); }
  })();
  return inflight;
}

/** The lock is stale after this long when no policy is given (= PANES_CACHE_DEFAULT.maxStaleMs). */
const PANES_LOCK_STALE_DEFAULT_MS = PANES_CACHE_DEFAULT.maxStaleMs;

/** `eln work next` (async door): make the file fresh before the walk — a read within ttl costs nothing, else one refresh,
 *  waited for at most `refreshWaitMs` (then the walk reads what the file has: stale ≤ max_stale, else «unreadable»).
 *  Never throws, never hangs a pull on a slow host. */
export async function primePanes(policy: PanesCachePolicy, deps: PanesCacheDeps = {}): Promise<void> {
  const path = deps.path ?? panesCachePath();
  const hit = readPanesCache(path, (deps.now ?? Date.now)());
  if (hit && hit.ageMs <= policy.ttlMs) return;
  const refresh = refreshPanes({ ...deps, path, lockStaleMs: policy.maxStaleMs });
  const waitMs = policy.refreshWaitMs ?? PANES_CACHE_DEFAULT.refreshWaitMs!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([refresh, new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  if (timer) clearTimeout(timer);
}

/** The walk's (sync) read: fresh → the body · stale ≤ max_stale → the body and one background refresh · none → null and one
 *  background refresh (the next pull reads it). Never spawns a process. */
export function panesForWalk(policy: PanesCachePolicy, deps: PanesCacheDeps = {}): unknown | null {
  const path = deps.path ?? panesCachePath();
  const hit = readPanesCache(path, (deps.now ?? Date.now)());
  if (hit && hit.ageMs <= policy.ttlMs) return hit.body;
  void refreshPanes({ ...deps, path, lockStaleMs: policy.maxStaleMs });
  return hit && hit.ageMs <= policy.maxStaleMs ? hit.body : null;
}

/** Tests only — forget an in-flight refresh. */
export function resetPanesRefreshForTest(): void { inflight = null; }
