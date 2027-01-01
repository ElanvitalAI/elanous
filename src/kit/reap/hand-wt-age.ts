// HAND-WORKTREE-AGE-HYGIENE (0.4.6 P0 · 대표 12-05 08:09 «공격적으로 워크트리 정리 · 이틀 이상된 워크트리 정리 · 랜딩 20 초록 10 계속 달리게»).
//
// S: 12-05 overnight minih sat at 100% disk for 5h+ (116MB free); hand worktrees were 62GB and hands blocked 9 times. The only
//    cleaner that ran was a one-off scratch script (remove a hand tree untouched for 2 days · skip a live process's cwd · save a
//    patch for a dirty tree first).
// C: the macrophage's wt-hygiene walks the shared repo's registrations only (14 days · clean only · maintenance window) — the
//    hand folders under each host's hand root (kit hand-workspace) belonged to nobody, and a full disk never left hand
//    placement or pregate (the world row said «healthy»).
// Q: how does a host keep its hand trees young, and stop taking work while its disk is still full?
// A: one host pass (this kit · `eln hand workspace gc --worktrees`): the numbers are graphs/policies/macrophage-hygiene.yaml
//    `hand_wt_age:` (age · pressure mode · caches · hold). The guardian's macrophage sub runs it on every host each spawn
//    (detached unless held · held hosts answer after cleanup) and writes a fact per host into its world row
//    (`meta.diskGc` · `meta.diskHold`); a held host is `reserved` (src/guardian-agent/hosts.ts) until it recovers.
//
// 세 얼굴: 관측 = the receipt (<instance>/loops/hand-wt-age.json · freed bytes · free after · removed · salvaged · kept with why)
//          ⊕ the host's world row (`eln world` · kit resource-facts) / 판단 근거 = hand_wt_age (YAML) — age, pressure, caches,
//          hold and release are values there / 수복과 인계 = the pass removes (a dirty tree's patch first) · the hold takes the
//          host out of routing and puts it back · a host still held past the guardian's case SLA → the L0 (detector hand-disk).
import { checkoutsIn, originAsker, originSavedAt, startsOf } from './origin-saved.js';
import { COMMIT_UNKNOWN, KEPT_COPY, markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from './removed-commit-ledger.js';
import { salvageTree } from './salvage-tree.js';
import { ignoredWork } from './worktree-reclaim.js';
import type { DeletionList } from './listed-first.js';
import { checkoutHolds, holdsRepository, missionIndex, reapMissionWorktrees } from './mission-worktrees.js';
import { reapFleetCapsules } from './fleet-capsule.js';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, defaultResolveBusyPaths, matchesBusyEntry } from './hygiene.js';
import { prodInstanceRoot } from '../../instance/resolve.js';

const MIB = 1024 * 1024;   // not-policy: byte unit
const MS_PER_HOUR = 60 * 60 * 1000;

export interface HandWtAgePolicy {
  readonly missionIdleHours: number;
  /** Push the unsaved files of an ended mission to origin. Only a written `true` does: what is pushed cannot be taken back. */
  readonly saveEndedToOrigin: boolean;
  readonly maxAgeDays: number;
  readonly mtimeScanDepth: number;
  readonly mtimeSkipDirs: readonly string[];
  readonly treeDirs: readonly string[];
  /** folder names no pass ever removes, at any age or disk pressure */
  readonly neverRemove: readonly string[];
  readonly maxRemovePerRun: number;
  readonly salvageDir: string;
  readonly salvageMaxMb: number;
  readonly originAskSec: number;
  readonly originUnaskedNotifyAbove: number;
  readonly hostTimeoutSec: number;
  readonly runStaleMin: number;
  /** a folder stands on the list this long before a pass deletes it */
  readonly listedForMin: number;
  readonly pressure: { readonly freeMbBelow: number; readonly maxAgeHours: number; readonly fleetBatchRoot: string; readonly fleetBatchMaxAgeHours: number; readonly caches: readonly string[] };
  readonly hold: { readonly freeMbBelow: number; readonly releaseFreeMbAtLeast: number };
}

const fail = (m: string): never => { throw new Error(`macrophage-hygiene policy: hand_wt_age.${m}`); };
const pos = (v: unknown, k: string): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fail(`${k} must be a non-negative number`));
const strs = (v: unknown, k: string): string[] => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : fail(`${k} must be a list of strings`));

const MISSION_IDLE_HOURS = 6; // not-policy: what a missing or broken mission_idle_hours means, so that such a value never deletes sooner

/** Parse the `hand_wt_age:` block of graphs/policies/macrophage-hygiene.yaml (fail-closed — a bad value names itself). */
export function parseHandWtAgePolicy(yamlText: string): HandWtAgePolicy {
  const raw = (parseYaml(yamlText) as Record<string, unknown> | null)?.hand_wt_age as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return fail('block missing');
  const pr = (raw.pressure ?? {}) as Record<string, unknown>;
  const hd = (raw.hold ?? {}) as Record<string, unknown>;
  const caches = strs(pr.caches, 'pressure.caches');
  const fleetBatchRoot = typeof pr.fleet_batch_root === 'string' ? pr.fleet_batch_root : fail('pressure.fleet_batch_root must be a folder under ~/');
  if (!fleetBatchRoot.startsWith('~/') || fleetBatchRoot.length <= 2 || fleetBatchRoot.split('/').includes('..')) fail('pressure.fleet_batch_root must be a folder under ~/');
  // only folders under the host user's home — a cache list never reaches outside it (and never `~` itself)
  for (const c of caches) if (!c.startsWith('~/') || c.length <= 2 || c.split('/').includes('..')) fail(`pressure.caches entry ${JSON.stringify(c)} must be a folder under ~/`);
  const salvageDir = typeof raw.salvage_dir === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.salvage_dir) ? raw.salvage_dir : fail('salvage_dir must be one folder name');
  const policy: HandWtAgePolicy = {
    missionIdleHours: typeof raw.mission_idle_hours === 'number' && Number.isFinite(raw.mission_idle_hours) && raw.mission_idle_hours >= 1 ? raw.mission_idle_hours : MISSION_IDLE_HOURS,
    saveEndedToOrigin: raw.save_ended_to_origin === true,
    maxAgeDays: pos(raw.max_age_days, 'max_age_days'),
    mtimeScanDepth: pos(raw.mtime_scan_depth, 'mtime_scan_depth'),
    mtimeSkipDirs: strs(raw.mtime_skip_dirs, 'mtime_skip_dirs'),
    treeDirs: strs(raw.tree_dirs, 'tree_dirs'),
    neverRemove: strs(raw.never_remove, 'never_remove'),
    maxRemovePerRun: pos(raw.max_remove_per_run, 'max_remove_per_run'),
    salvageDir,
    salvageMaxMb: pos(raw.salvage_max_mb, 'salvage_max_mb'),
    originAskSec: pos(raw.origin_ask_sec, 'origin_ask_sec') || fail('origin_ask_sec must be positive'),
    originUnaskedNotifyAbove: pos(raw.origin_unasked_notify_above, 'origin_unasked_notify_above'),
    hostTimeoutSec: pos(raw.host_timeout_sec, 'host_timeout_sec'),
    runStaleMin: pos(raw.run_stale_min, 'run_stale_min'),
    listedForMin: pos(raw.listed_for_min, 'listed_for_min'),
    pressure: { freeMbBelow: pos(pr.free_mb_below, 'pressure.free_mb_below'), maxAgeHours: pos(pr.max_age_hours, 'pressure.max_age_hours'), fleetBatchRoot, fleetBatchMaxAgeHours: pos(pr.fleet_batch_max_age_hours, 'pressure.fleet_batch_max_age_hours'), caches },
    hold: { freeMbBelow: pos(hd.free_mb_below, 'hold.free_mb_below'), releaseFreeMbAtLeast: pos(hd.release_free_mb_at_least, 'hold.release_free_mb_at_least') },
  };
  if (policy.hold.releaseFreeMbAtLeast < policy.hold.freeMbBelow) fail('hold.release_free_mb_at_least must be ≥ hold.free_mb_below');
  return policy;
}

export function loadHandWtAgePolicy(path = DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH): HandWtAgePolicy {
  return parseHandWtAgePolicy(readFileSync(path, 'utf8'));
}

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type HandWtMode = 'normal' | 'pressure';

/** Pure: free space under pressure.free_mb_below = pressure mode (unknown free space = normal — never guess pressure). */
export function handWtMode(freeMb: number | null, p: HandWtAgePolicy): HandWtMode {
  return freeMb !== null && freeMb < p.pressure.freeMbBelow ? 'pressure' : 'normal';
}

/** Pure: a file newer than this (ms) keeps the tree. */
export function handWtCutoffMs(nowMs: number, mode: HandWtMode, p: HandWtAgePolicy): number {
  return nowMs - (mode === 'pressure' ? p.pressure.maxAgeHours : p.maxAgeDays * 24) * MS_PER_HOUR;
}

export interface HandTreeObs {
  readonly path: string;
  /** a file changed after the cutoff · null = could not tell (kept) */
  readonly recent: boolean | null;
  readonly busy: boolean;
  /** uncommitted changes · null = git could not tell (kept) */
  readonly dirty: boolean | null;
  /** HAND-WT-ORPHAN-REAP: the tree's `.git` file names a gitdir that no longer exists — git can never read it again, so «git could
   *  not tell» is permanent (12-19 minim5: 20 such trees · ~25 GB kept as git-unreadable while the disk sat at 100 %) */
  readonly orphan?: boolean;
  /** a commit or stash that only this folder holds (or git could not tell) */
  readonly unsaved?: boolean;
  /** a login, credential, key, or environment file is present; never remove the folder */
  readonly login?: boolean | null;
  /** another repository sits inside, and git's answers about this folder leave its work out (kept) */
  readonly nested?: boolean;
  /** origin gave no answer, so nobody knows whether the commits are saved (kept) */
  readonly unasked?: boolean;
  /** a mission of this host still works in it · null = the mission store could not be read (kept) */
  readonly mission?: boolean | null;
}
export type HandTreeVerdict = { readonly path: string; readonly verdict: 'remove' | 'salvage-remove' | 'orphan-salvage-remove' } | { readonly path: string; readonly verdict: 'keep'; readonly why: string };

/** Pure: which hand trees go (oldest-first order is the caller's) — busy · recent · unreadable stay; the cap keeps the rest. */
export function planHandTrees(trees: readonly HandTreeObs[], p: HandWtAgePolicy): HandTreeVerdict[] {
  let n = 0;
  return trees.map((t): HandTreeVerdict => {
    if (p.neverRemove.includes(basename(t.path))) return { path: t.path, verdict: 'keep', why: 'never-remove' };
    if (t.busy) return { path: t.path, verdict: 'keep', why: 'busy' };
    if (t.mission !== undefined) return { path: t.path, verdict: 'keep', why: t.mission ? 'mission-running' : 'mission-status-unreadable' };
    if (t.login !== undefined) return { path: t.path, verdict: 'keep', why: t.login ? 'login-file' : 'login-status-unreadable' };
    if (t.recent === null) return { path: t.path, verdict: 'keep', why: 'mtime-unreadable' };
    if (t.recent) return { path: t.path, verdict: 'keep', why: 'recent' };
    if (t.dirty === null) return { path: t.path, verdict: 'keep', why: 'git-unreadable' };
    if (t.nested) return { path: t.path, verdict: 'keep', why: 'nested-repository' };
    if (t.unasked) return { path: t.path, verdict: 'keep', why: 'origin-unasked' };
    if (t.unsaved) return { path: t.path, verdict: 'keep', why: 'commits-only-here' };
    // Dirty trees are salvaged before removal; the salvage proof itself refuses when it cannot preserve the files.
    if (n >= p.maxRemovePerRun) return { path: t.path, verdict: 'keep', why: 'run-cap' };
    n += 1;
    if (t.orphan) return { path: t.path, verdict: 'orphan-salvage-remove' };
    return { path: t.path, verdict: t.dirty ? 'salvage-remove' : 'remove' };
  });
}

export interface DiskHold { readonly since: string; readonly freeMb: number; readonly why: string }
export type DiskHoldChange = 'held' | 'released' | 'kept' | 'none';

/** Pure: the host's disk hold after a pass. A host is held only once a pass has run (`cleaned`) and free space is still under
 *  hold.free_mb_below; it is released at hold.release_free_mb_at_least (the gap stops it flapping). Unknown free space changes
 *  nothing. */
export function diskHoldStep(prev: DiskHold | null, freeMb: number | null, cleaned: boolean, p: HandWtAgePolicy, at: string): { hold: DiskHold | null; change: DiskHoldChange } {
  if (freeMb === null) return { hold: prev, change: prev ? 'kept' : 'none' };
  if (prev) {
    if (freeMb >= p.hold.releaseFreeMbAtLeast) return { hold: null, change: 'released' };
    return { hold: { ...prev, freeMb }, change: 'kept' };
  }
  if (cleaned && freeMb < p.hold.freeMbBelow) return { hold: { since: at, freeMb, why: `free ${freeMb}MB < ${p.hold.freeMbBelow}MB after the hand worktree pass` }, change: 'held' };
  return { hold: null, change: 'none' };
}

/** Pure: a cache entry of the policy (`~/…`) → its absolute path under `home`; anything that escapes home → null. */
export function cachePathUnderHome(entry: string, home: string): string | null {
  if (!entry.startsWith('~/')) return null;
  const abs = resolve(home, entry.slice(2));
  const rel = relative(resolve(home), abs);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? abs : null;
}

// ── the host pass ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RemovedFolderCommit {
  readonly folder: string;
  readonly commit: string;
}

export interface HandWtAgeReceipt {
  readonly schema: 'hand-wt-age-receipt/1';
  readonly at: string;
  readonly root: string;
  readonly apply: boolean;
  readonly mode: HandWtMode;
  readonly cutoff: string;
  readonly freeMbBefore: number | null;
  readonly freeMbAfter: number | null;
  readonly disks?: readonly { readonly path: string; readonly freeMb: number | null }[];
  /** measured by free space (before → after) — the trees' own sizes are never walked */
  readonly freedBytes: number;
  readonly trees: number;
  readonly removed: readonly string[];
  readonly removedCommits?: readonly RemovedFolderCommit[];
  readonly salvaged: readonly string[];
  readonly kept: Readonly<Record<string, number>>;
  readonly caches: readonly string[];
  /** hand folders kept because origin does not have their commit: somebody must push or fetch it before the space comes back */
  readonly onlyHere?: readonly string[];
  /** commits of finished folders that HQ was not yet seen to hold: HQ asks for this list (`eln capsule ws unsaved`), and once it says it holds them the folders go */
  readonly hqLacks?: readonly string[];
  /** folders kept because origin could not answer for them */
  readonly originUnasked?: readonly string[];
  /** may go, but no earlier pass named them (LISTED-BEFORE-DELETED): the next pass after listed_for_min may delete them */
  readonly waiting?: readonly string[];
  /** set when the pass refused to remove anything (busy paths unverified …) */
  readonly refused?: string;
}

export interface HandWtAgeDeps {
  readonly now: () => Date;
  readonly freeMb: (path: string) => number | null;
  readonly device?: (path: string) => number;
  readonly busyPaths: () => readonly string[];
  readonly git: (args: readonly string[], cwd: string, timeoutMs?: number, env?: Readonly<Record<string, string>>) => { status: number; stdout: string };
  readonly removeDir: (path: string) => boolean;
  readonly notifyGuardian?: (folders: readonly string[], info: { readonly at: string; readonly root: string; readonly threshold: number }) => void;
  /** Injectable network boundary for the HQ bundle receiver. */
  readonly hqBundleTransport?: import('./fleet-hq-save.js').HqBundleTransport;
  readonly hqHost?: () => string | null;
  /** HQ said that it holds this commit whole, under a name no clean-up removes (kept-at-hq.ts) */
  readonly heldAtHq?: (stateRoot: string, commit: string) => boolean;
}

export const liveHandWtAgeDeps: HandWtAgeDeps = {
  now: () => new Date(),
  freeMb: (p) => { try { const s = statfsSync(p); return Math.floor((Number(s.bavail) * Number(s.bsize)) / MIB); } catch { return null; } },
  busyPaths: () => defaultResolveBusyPaths(true),
  heldAtHq: (stateRoot, commit) => {
    const { heldAnswer } = require('../../worker/capsule-workspace-store.js') as typeof import('../../worker/capsule-workspace-store.js');
    return heldAnswer(stateRoot, commit);
  },
  git: (args, cwd, timeoutMs, env) => {
    try { return { status: 0, stdout: execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * MIB, ...(env ? { env: { ...process.env, ...env } } : {}), ...(timeoutMs ? { timeout: timeoutMs } : {}) }) }; }
    catch (e) { const x = e as { status?: number | null; stdout?: string }; return { status: typeof x.status === 'number' ? x.status : 1, stdout: x.stdout ?? '' }; }
  },
  removeDir: (p) => { try { rmSync(p, { recursive: true, force: true }); return !existsSync(p); } catch { return false; } },
};

const isDir = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

const LOGIN_NAME = /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.codex|\.claude|credentials(?:\..*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.netrc|\.npmrc|\.pypirc)$/iu;
const LOGIN_SUFFIX = /\.(?:pem|key|p12|pfx|jks|secret|token)$/iu;
/** Read-only credential guard. A failure to inspect any entry is unknown, never permission to delete. */
function loginFiles(dir: string, depth = 6): boolean | null {
  const walk = (d: string, left: number): boolean | null => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      if (LOGIN_NAME.test(entry.name) || LOGIN_SUFFIX.test(entry.name)) return true;
      if (entry.isDirectory() && left > 0 && entry.name !== '.git' && entry.name !== 'node_modules') {
        const found = walk(join(d, entry.name), left - 1);
        if (found !== false) return found;
      }
    }
    return false;
  };
  return walk(dir, depth);
}

/** Measure each configured place, following missing paths to their nearest existing ancestor. */
function measureDisks(root: string, home: string, p: HandWtAgePolicy, deps: Pick<HandWtAgeDeps, 'freeMb' | 'device'>) {
  const fleet = cachePathUnderHome(p.pressure.fleetBatchRoot, home);
  const places = [...new Set([root, ...(fleet ? [fleet] : []), home, '/', ...p.pressure.caches.flatMap(c => { const path = cachePathUnderHome(c, home); return path ? [path] : []; })])];
  const readings = places.map(path => {
    let probe = resolve(path);
    try {
      let device: number;
      for (;;) {
        try { device = deps.device ? deps.device(probe) : statSync(probe).dev; break; }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(probe) === probe) throw e;
          probe = dirname(probe);
        }
      }
      const freeMb = deps.freeMb(probe);
      return { path, freeMb: typeof freeMb === 'number' && Number.isFinite(freeMb) && freeMb >= 0 ? freeMb : null, device };
    } catch { return { path, freeMb: null, device: null }; }
  });
  const valid = readings.flatMap(r => r.freeMb === null ? [] : [r.freeMb]);
  return { readings, freeMb: valid.length ? Math.min(...valid) : null };
}

function freedAcrossDisks(before: ReturnType<typeof measureDisks>, after: ReturnType<typeof measureDisks>): number {
  const seen = new Set<number>(); let freed = 0;
  for (const b of before.readings) {
    if (b.device === null || b.freeMb === null || seen.has(b.device)) continue;
    const a = after.readings.find(r => r.path === b.path && r.device === b.device && r.freeMb !== null);
    if (!a || a.freeMb === null) continue;
    seen.add(b.device); freed += Math.max(0, a.freeMb - b.freeMb) * MIB;
  }
  return freed;
}

/** The hand trees under a hand root: <root>/<SEAT>/<tree_dir>/<x> and <root>/<SEAT>/<x> that hold a `.git` (seat folders
 *  starting with `_` or `.` — salvage · job scratch — are not seats). */
export function listHandTrees(root: string, p: HandWtAgePolicy): string[] {
  const out = new Set<string>();
  let seats: string[]; try { seats = readdirSync(root); } catch { return []; }
  for (const seat of seats) {
    if (seat.startsWith('_') || seat.startsWith('.')) continue;
    const sd = join(root, seat); if (!isDir(sd)) continue;
    const kids = (d: string): string[] => { try { return readdirSync(d).map((n) => join(d, n)).filter(isDir); } catch { return []; } };
    for (const td of p.treeDirs) for (const t of kids(join(sd, td))) if (existsSync(join(t, '.git'))) out.add(t);
    for (const t of kids(sd)) if (existsSync(join(t, '.git'))) out.add(t);
  }
  return [...out].sort();
}

/** True when the tree itself or anything up to `depth` below it (skip dirs left out) changed after `cutoffMs` · null = unreadable root. */
export function hasRecentChange(dir: string, cutoffMs: number, depth: number, skip: readonly string[]): boolean | null {
  let rootM: number; try { rootM = statSync(dir).mtimeMs; } catch { return null; }
  if (rootM > cutoffMs) return true;
  const walk = (d: string, left: number): boolean => {
    if (left <= 0) return false;
    let names: string[]; try { names = readdirSync(d); } catch { return false; }
    for (const n of names) {
      if (skip.includes(n)) continue;
      const f = join(d, n);
      let st; try { st = lstatSync(f); } catch { continue; }
      if (st.mtimeMs > cutoffMs) return true;
      if (st.isDirectory() && walk(f, left - 1)) return true;
    }
    return false;
  };
  return walk(dir, depth);
}

/** HAND-WT-ORPHAN-REAP · a linked tree whose `.git` file points at a gitdir that does not exist · false = a normal tree or unreadable. */
export function isOrphanTree(tree: string): boolean {
  try {
    const g = join(tree, '.git');
    if (!lstatSync(g).isFile()) return false;
    const m = /^gitdir:\s*(.+)$/mu.exec(readFileSync(g, 'utf8'));
    if (!m) return false;
    const dir = resolve(tree, m[1]!.trim());
    return !existsSync(dir);
  } catch { return false; }
}

/** Save an orphan tree's edits without git — «what we cannot read, we do not delete»: every entry (only `.git` — the dangling pointer
 *  — and `node_modules` — installed, regenerable — are not walked) changed after the tree was made (its birth time ⊕ a minute — the
 *  checkout itself writes everything at birth) is copied under <dest>/<name>.orphan/ (a symlink as a symlink with its target), and
 *  the manifest goes beside it (<name>.orphan.manifest.txt · never inside the copy). Any unreadable folder or entry, an entry that is
 *  neither file, folder nor symlink, a salvage folder already there, edits over salvage_max_mb or a failed copy → refused, the tree
 *  is kept. */
export function salvageOrphan(tree: string, root: string, dest: string, p: HandWtAgePolicy, bornMs?: number): { ok: true; files: number } | { ok: false; why: string } {
  const name = relative(root, tree).split('/').join('__');
  let born: number;
  try { const st = statSync(tree); born = (bornMs ?? (st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs)) + 60_000; } catch { return { ok: false, why: 'orphan-unreadable' }; }
  const picked: { rel: string; size: number; link?: string }[] = []; let bytes = 0;
  type Walk = 'ok' | 'unreadable' | 'too-large' | 'special';
  const walk = (d: string): Walk => {
    let names: string[]; try { names = readdirSync(d); } catch { return 'unreadable'; }
    for (const n of names) {
      if ((d === tree && n === '.git') || n === 'node_modules') continue;
      const f = join(d, n); let st; try { st = lstatSync(f); } catch { return 'unreadable'; }
      if (st.isDirectory()) { const r = walk(f); if (r !== 'ok') return r; continue; }
      if (st.mtimeMs <= born) continue;
      if (st.isSymbolicLink()) { let target: string; try { target = readlinkSync(f); } catch { return 'unreadable'; } picked.push({ rel: relative(tree, f), size: 0, link: target }); continue; }
      if (!st.isFile()) return 'special';
      bytes += st.size; if (bytes > p.salvageMaxMb * MIB) return 'too-large';
      picked.push({ rel: relative(tree, f), size: st.size });
    }
    return 'ok';
  };
  const w = walk(tree);
  if (w !== 'ok') return { ok: false, why: `orphan-salvage-${w}` };
  const out = join(dest, `${name}.orphan`); const manifest = `${out}.manifest.txt`;
  if (existsSync(out) || existsSync(manifest)) return { ok: false, why: 'orphan-salvage-exists' };
  try {
    mkdirSync(out, { recursive: true });
    for (const f of picked) {
      const to = join(out, f.rel); mkdirSync(dirname(to), { recursive: true });
      if (f.link !== undefined) symlinkSync(f.link, to); else writeFileSync(to, readFileSync(join(tree, f.rel)), { flag: 'wx' });
    }
    writeFileSync(manifest, `${tree}\norphan: gitdir missing · edits after ${new Date(born).toISOString()}\n${picked.map(f => `${f.size}\t${f.rel}${f.link !== undefined ? ` -> ${f.link}` : ''}`).join('\n')}\n`, { flag: 'wx' });
  } catch { return { ok: false, why: 'orphan-salvage-failed' }; }
  return { ok: true, files: picked.length };
}

/** Remove one hand tree: `git worktree remove --force` from its own repo, else the folder (only under the hand root), then prune. */
function removeTree(tree: string, root: string, deps: HandWtAgeDeps): boolean {
  const rel = relative(root, tree);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
  const common = deps.git(['rev-parse', '--path-format=absolute', '--git-common-dir'], tree);
  const commonDir = common.status === 0 ? common.stdout.trim() : '';
  const isLinked = existsSync(join(tree, '.git')) && !isDir(join(tree, '.git'));
  if (isLinked && commonDir) deps.git(['--git-dir', commonDir, 'worktree', 'remove', '--force', tree], dirname(tree));
  const gone = !existsSync(tree) || deps.removeDir(tree);
  if (gone && isLinked && commonDir) deps.git(['--git-dir', commonDir, 'worktree', 'prune'], root);
  return gone;
}

export interface RunHandWtAgeInput {
  readonly root: string;
  readonly apply: boolean;
  readonly policy?: HandWtAgePolicy;
  readonly homeDir?: string;
  readonly stateRoot?: string;
  /** finished fleet folders go under this much free space too (the caller's own line, host-room.yaml) · absent = only in pressure mode */
  readonly fleetBelowMb?: number;
  /** Every folder is named here first; only a pass that deletes keeps the names (the caller saves). Absent = the caller deletes what it finds (tests). */
  readonly list?: DeletionList;
  /** When provided, finished fc-* folders not in this set are kept until their run records reach HQ. */
  readonly recordsAtHq?: ReadonlySet<string>;
  /** HQ said it holds this commit. Given (the command always gives it): a folder goes only when HQ holds every commit it would take along, and a
   *  folder with unsaved files stays. Absent = GitHub's answer is enough and unsaved files are copied on this machine (tests of those parts). */
  readonly heldAtHq?: (commit: string) => boolean;
}

/** One host pass. Dry run (apply false) plans and reports only. Busy paths that cannot be read refuse the removal (fail-closed). */
export function runHandWtAge(input: RunHandWtAgeInput, deps: HandWtAgeDeps = liveHandWtAgeDeps): HandWtAgeReceipt {
  const p = input.policy ?? loadHandWtAgePolicy();
  const now = deps.now(); const at = now.toISOString();
  const root = resolve(input.root);
  const home = input.homeDir ?? homedir();
  const before = measureDisks(root, home, p, deps);
  const freeMbBefore = before.freeMb;
  const mode = handWtMode(freeMbBefore, p);
  const cutoffMs = handWtCutoffMs(now.getTime(), handWtMode(before.readings[0]?.freeMb ?? null, p), p);
  const trees = listHandTrees(root, p);
  const kept: Record<string, number> = {};
  const bump = (why: string) => { kept[why] = (kept[why] ?? 0) + 1; };
  const removed: string[] = []; const salvaged: string[] = []; const caches: string[] = [];
  /** A dry run shows it, a pass deletes it only when an earlier pass named it. */
  const mayGo = (path: string, version?: string): boolean => {
    // Pressure is per filesystem: deleting a roomy volume cannot recover the full one.
    if (mode === 'pressure' || (input.fleetBelowMb !== undefined && freeMbBefore !== null && freeMbBefore < input.fleetBelowMb)) {
      let device: number | null = null;
      const fleetPath = cachePathUnderHome(p.pressure.fleetBatchRoot, home);
      let fleetDevice: number | null = null;
      try { device = deps.device ? deps.device(path) : statSync(path).dev; } catch { /* unknown is not permission */ }
      try { if (fleetPath) fleetDevice = deps.device ? deps.device(fleetPath) : statSync(fleetPath).dev; } catch { /* unknown is not permission */ }
      const line = device !== null && device === fleetDevice ? Math.max(p.pressure.freeMbBelow, input.fleetBelowMb ?? 0) : p.pressure.freeMbBelow;
      const disk = before.readings.filter(r => r.device !== null && r.device === device)
        .sort((a, b) => (a.freeMb ?? Infinity) - (b.freeMb ?? Infinity))[0];
      if (!disk || disk.freeMb === null || disk.freeMb >= line) { bump('disk-not-short'); return false; }
    }
    if (!input.list || input.list.named(path, version) || !input.apply) return true;
    bump('not-listed-before'); return false;
  };
  const base = { schema: 'hand-wt-age-receipt/1' as const, at, root, apply: input.apply, mode, cutoff: new Date(cutoffMs).toISOString(), freeMbBefore, trees: trees.length, disks: before.readings.map(({ path, freeMb }) => ({ path, freeMb })) };
  const ask = originAsker(deps, p.originAskSec * 1_000);   // not-policy: seconds to ms
  let busy: readonly string[];
  try { busy = deps.busyPaths(); } catch (e) {
    return { ...base, freeMbAfter: freeMbBefore, freedBytes: 0, removed, salvaged, kept: { 'busy-unverified': trees.length }, caches, refused: `busy paths unverified (${e instanceof Error ? e.message.slice(0, 120) : String(e)})` };
  }
  const stateRoot = input.stateRoot ?? (input.homeDir ? prodInstanceRoot(home) : join(root, '.elanous-reap'));
  const ledgerPath = removedFoldersLedgerPath(stateRoot);
  const records = missionIndex(stateRoot);
  const working = [...records ?? []].filter(([, r]) => r.status === 'running').map(([cwd]) => cwd);
  const obs: HandTreeObs[] = trees.map((t) => {
    if (!records || working.some(cwd => cwd === t || cwd.startsWith(`${t}/`))) return { path: t, recent: false, busy: false, dirty: false, mission: records ? true : null };
    const recent = hasRecentChange(t, cutoffMs, p.mtimeScanDepth, p.mtimeSkipDirs);
    const isBusy = busy.some((b) => matchesBusyEntry(t, b));
    if (isBusy || recent !== false) return { path: t, recent, busy: isBusy, dirty: false };
    const login = loginFiles(t);
    if (login === true) return { path: t, recent, busy: isBusy, dirty: false, login };
    if (login === null) return { path: t, recent, busy: isBusy, dirty: null };
    const st = deps.git(['--no-optional-locks', 'status', '--porcelain'], t);
    const inner = st.status === 0 ? holdsRepository(t, deps.git) : null;
    if (inner === null) return { path: t, recent, busy: isBusy, dirty: null };
    if (inner) return { path: t, recent, busy: isBusy, dirty: false, nested: true };
    const dirty = st.status === 0 ? st.stdout.trim().length > 0 : null;
    // A clone takes its branches and stash with it. A linked tree leaves its branch in the shared repo, but that repo goes with the host: ask origin too.
    const origin = dirty === null ? 'saved' : ask(t, startsOf(t, isDir(join(t, '.git')), deps));
    return { path: t, recent, busy: isBusy, dirty, ...(origin === 'only-here' ? { unsaved: true } : origin === 'unasked' ? { unasked: true } : {}),
      ...(dirty === null && isOrphanTree(t) ? { orphan: true } : {}) };
  });
  const lacking = new Set<string>();
  /** HQ holds every commit that would go with this folder. One it does not is named, so that HQ is asked and the folder can go in a later pass.
   *  Also one that is part of main here: «origin» can be a copy on this very machine, and a wrong fetch can move its main. HQ answers for main at once. */
  const atHq = (tree: string): boolean => {
    if (!input.heldAtHq) return true;
    const held = input.heldAtHq, starts = startsOf(tree, isDir(join(tree, '.git')), deps), lacks = starts.filter(id => !held(id));
    for (const id of lacks) lacking.add(id);
    return starts.length > 0 && !lacks.length; // none = git could not say what would go
  };
  const savedAt = (tree: string, commit: string): string | null =>
    input.heldAtHq?.(commit) ? `hq:${commit}` : originSavedAt(ask, tree, commit);
  const salvageDest = join(root, p.salvageDir, at.slice(0, 10).replace(/-/g, ''));
  const onlyHere: string[] = [];
  const originUnasked: string[] = [];
  const removedCommits: RemovedFolderCommit[] = [];
  for (const v of planHandTrees(obs, p)) {
    if (v.verdict === 'keep') {
      bump(v.why);
      if (v.why === 'commits-only-here') onlyHere.push(v.path);
      if (v.why === 'origin-unasked') originUnasked.push(v.path);
      continue;
    }
    // git calls a folder with ignored files clean, and neither the save nor the removal says a word about them. They are not saved: a key or a
    // login would then exist twice. `matching` names an ignored folder once, and `all` finds one inside a new folder too.
    const st = deps.git(['--no-optional-locks', 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all'], v.path);
    const ignored = st.status === 0 ? ignoredWork(v.path, st.stdout) : null;
    if (!ignored || ignored.length) { bump(ignored ? 'ignored-files' : 'ignored-unreadable'); continue; }
    // Asked again here: a pass judges every folder first, and a file may have been written since.
    if (input.heldAtHq && (v.verdict !== 'remove' || st.stdout.split('\0').some(row => row && !row.startsWith('!! ')))) { bump(v.verdict === 'orphan-salvage-remove' ? 'git-unreadable' : 'unsaved-files'); continue; }
    const held = atHq(v.path);
    if (!mayGo(v.path)) continue; // named first in any case: HQ may answer within the hour
    if (!held) { bump('hq-does-not-hold-it-yet'); continue; }
    if (!input.apply) { (v.verdict === 'remove' ? removed : salvaged).push(v.path); continue; }
    if (v.verdict === 'orphan-salvage-remove') {
      const s = salvageOrphan(v.path, root, salvageDest, p);
      if (!s.ok) { bump(s.why); continue; }
      salvaged.push(v.path);
      const row = { folder: v.path, commit: COMMIT_UNKNOWN }, kept = recordFolderCommitBeforeRemove(ledgerPath, { ...row, where: `${KEPT_COPY}${join(salvageDest, `${relative(root, v.path).split('/').join('__')}.orphan`)}`, by: 'hand-wt-age', at });
      if (!kept.ok) { bump(kept.why); continue; }
      const gone = removeTree(v.path, root, deps);
      markFolderCommitOutcome(ledgerPath, { ...row, ok: gone });
      if (gone) { removed.push(v.path); removedCommits.push({ folder: v.path, commit: COMMIT_UNKNOWN }); } else bump('remove-failed');
      continue;
    }
    const head = deps.git(['rev-parse', '--verify', 'HEAD'], v.path);
    const commit = head.status === 0 ? head.stdout.trim() : '';
    const where = commit ? savedAt(v.path, commit) : null;
    if (!commit || !where) { bump('origin-unasked'); originUnasked.push(v.path); continue; }
    if (v.verdict === 'salvage-remove') {
      const s = salvageTree(v.path, root, salvageDest, p.salvageMaxMb * MIB, deps);
      if (!s.ok) { bump(s.why); continue; }
      salvaged.push(v.path);
    }
    const recorded = recordFolderCommitBeforeRemove(ledgerPath, { folder: v.path, commit, where, by: 'hand-wt-age', at });
    if (!recorded.ok) { bump(recorded.why); continue; }
    const headNow = deps.git(['rev-parse', '--verify', 'HEAD'], v.path);
    if (headNow.status !== 0 || headNow.stdout.trim() !== commit) {
      markFolderCommitOutcome(ledgerPath, { folder: v.path, commit, ok: false, error: 'head-changed' });
      bump('head-changed');
      continue;
    }
    const ok = removeTree(v.path, root, deps);
    markFolderCommitOutcome(ledgerPath, { folder: v.path, commit, ok, ...(ok ? {} : { error: 'remove-failed' }) });
    if (ok) { removed.push(v.path); removedCommits.push({ folder: v.path, commit }); } else bump('remove-failed');
  }
  const fleet = cachePathUnderHome(p.pressure.fleetBatchRoot, home);
  const fleetFreeMb = before.readings.find(r => r.path === fleet)?.freeMb ?? null;
  const fleetPressure = handWtMode(fleetFreeMb, p) === 'pressure';
  if (fleet && (input.stateRoot || input.homeDir)) reapMissionWorktrees({
    fleet, stateRoot, records, apply: input.apply,
    cutoff: now.getTime() - p.missionIdleHours * MS_PER_HOUR, cap: p.maxRemovePerRun,
    busy, deps, ask, removed, removedCommits, keep: bump, onOriginUnasked: (folder) => originUnasked.push(folder), mayGo, atHq, savedAt,
    saveToOrigin: p.saveEndedToOrigin, saveMaxBytes: p.salvageMaxMb * MIB, originTimeoutMs: p.originAskSec * 1_000,
  });
  if (fleet && (input.stateRoot || input.homeDir)) reapFleetCapsules({
    // On a nearly full disk the tree of a finished capsule does not wait the quiet hours (#55733 had dropped this by accident).
    fleet, stateRoot: input.stateRoot ?? prodInstanceRoot(home), cutoff: now.getTime() - (fleetPressure ? p.pressure.fleetBatchMaxAgeHours : p.missionIdleHours) * MS_PER_HOUR,
    apply: input.apply, cap: p.maxRemovePerRun, maxBytes: p.salvageMaxMb * MIB,
    busy, deps, removed, removedCommits, keep: bump, onOriginUnasked: (folder) => originUnasked.push(folder), mayGo, listPresent: Boolean(input.list), recent: (tree, cutoff) => hasRecentChange(tree, cutoff, p.mtimeScanDepth, p.mtimeSkipDirs),
  });
  if (mode === 'pressure' || (fleetFreeMb !== null && fleetFreeMb < (input.fleetBelowMb ?? 0))) {
    // Above the pressure line there is time: a finished folder keeps the same quiet hours as a finished mission.
    const fleetIdleMs = (fleetPressure ? p.pressure.fleetBatchMaxAgeHours : p.missionIdleHours) * MS_PER_HOUR;
    if (fleet && (fleetPressure || (fleetFreeMb !== null && fleetFreeMb < (input.fleetBelowMb ?? 0))) && lstatSync(fleet, { throwIfNoEntry: false })?.isDirectory()) {
      for (const entry of readdirSync(fleet, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^fc-[a-zA-Z0-9_-]+$/.test(entry.name)) continue;
        const batch = join(fleet, entry.name);
        const goals = join(batch, 'goals.json');
        const rc = join(batch, 'batch.rc');
        // HAND-WT-ORPHAN-REAP · FLEET-MISSION-CAPSULE (12-19 minim5): the mission capsule layout (fleet-conductor graph-nodes.ts —
        // launch.pid · receipt.json · result.md · a linked worktree at tree/) never had goals.json ⊕ batch.rc, so 310 finished capsules
        // (each a full checkout) were skipped without a word while the disk sat at 100 %. Its own branch below · any other layout is
        // counted (fleet-layout-unknown), never silently passed over.
        if (existsSync(join(batch, 'launch.pid')) || existsSync(join(batch, 'tree'))) continue;
        if (input.recordsAtHq && !input.recordsAtHq.has(entry.name)) { bump('records-not-at-hq'); continue; }
        if (!statSync(goals, { throwIfNoEntry: false })?.isFile() || !statSync(rc, { throwIfNoEntry: false })?.isFile()) { bump('fleet-layout-unknown'); continue; }
        if (busy.some((b) => matchesBusyEntry(batch, b))) { bump('busy'); continue; }
        const fleetCutoffMs = now.getTime() - fleetIdleMs;
        const recent = hasRecentChange(batch, fleetCutoffMs, p.mtimeScanDepth, p.mtimeSkipDirs);
        if (recent !== false) { bump(recent === null ? 'mtime-unreadable' : 'recent'); continue; }
        const pidFile = join(batch, 'batch.pid');
        if (existsSync(pidFile) && pidAlive(Number(readFileSync(pidFile, 'utf8').trim()))) { bump('busy'); continue; }
        // A completed batch may still contain a checkout with work nobody else has. The whole folder goes, so every one is asked.
        const checkouts = checkoutsIn(batch, p.mtimeSkipDirs);
        if (!checkouts) { bump('fleet-tree-unreadable'); continue; }
        const why = checkouts.map((checkout) => {
          const holds = checkoutHolds(checkout, deps);
          if (holds) return holds;
          const origin = ask(checkout, startsOf(checkout, isDir(join(checkout, '.git')), deps));
          return origin === 'saved' ? null : origin === 'unasked' ? 'origin-unasked' : 'commits-only-here';
        }).find((w) => w !== null);
        if (why) { if (why === 'origin-unasked') originUnasked.push(batch); bump(why); continue; }
        // Fail closed on oversized or unreadable receipts rather than deleting evidence.
        try {
          if (statSync(goals).size > MIB || statSync(rc).size > MIB) { bump('fleet-receipt-oversized'); continue; }
          const held = checkouts.map(atHq).every(Boolean); // every one is asked: all the missing commits are named at once
          if (!mayGo(batch)) continue;
          if (!held) { bump('hq-does-not-hold-it-yet'); continue; }
          if (input.apply) {
            const commits: Array<{ folder: string; commit: string; where: string }> = [];
            let missing: string | null = null;
            for (const checkout of checkouts) {
              const head = deps.git(['rev-parse', '--verify', 'HEAD'], checkout);
              const commit = head.status === 0 ? head.stdout.trim() : '';
              const where = commit ? savedAt(checkout, commit) : null;
              if (!commit || !where) { missing = 'origin-unasked'; break; }
              commits.push({ folder: checkout, commit, where });
            }
            if (missing) { if (missing === 'origin-unasked') originUnasked.push(batch); bump(missing); continue; }
            if (!commits.length) commits.push({ folder: batch, commit: COMMIT_UNKNOWN, where: `${KEPT_COPY}${join(salvageDest, `fleet__${entry.name}.goals.json`)}` });   // it holds no checkout
            let writeErr: string | null = null;
            for (const c of commits) {
              const rec = recordFolderCommitBeforeRemove(ledgerPath, { ...c, by: 'fleet-batch', at });
              if (!rec.ok) { writeErr = rec.why; break; }
            }
            if (writeErr) { bump(writeErr); continue; }
            let changed = false;
            for (const c of commits) {
              if (c.commit === COMMIT_UNKNOWN) continue;
              const headNow = deps.git(['rev-parse', '--verify', 'HEAD'], c.folder);
              if (headNow.status !== 0 || headNow.stdout.trim() !== c.commit) { changed = true; break; }
            }
            if (changed) {
              for (const c of commits) markFolderCommitOutcome(ledgerPath, { folder: c.folder, commit: c.commit, ok: false, error: 'head-changed' });
              bump('head-changed');
              continue;
            }
            mkdirSync(salvageDest, { recursive: true });
            writeFileSync(join(salvageDest, `fleet__${entry.name}.goals.json`), readFileSync(goals), { flag: 'wx' });
            writeFileSync(join(salvageDest, `fleet__${entry.name}.batch.rc`), readFileSync(rc), { flag: 'wx' });
            const ok = deps.removeDir(batch);
            for (const c of commits) markFolderCommitOutcome(ledgerPath, { folder: c.folder, commit: c.commit, ok, ...(ok ? {} : { error: 'remove-failed' }) });
            if (!ok) { bump('remove-failed'); continue; }
            for (const c of commits) removedCommits.push({ folder: c.folder, commit: c.commit });
          }
          removed.push(batch);
        } catch { bump('fleet-salvage-failed'); }
      }
    }
  }
  for (const entry of p.pressure.caches) {
    const abs = cachePathUnderHome(entry, home);
    if (!abs || !isDir(abs) || !mayGo(abs)) continue;
    // A cache can itself be a mount: check its filesystem even when the configured roots have space.
    let free: number | null;
    try { free = deps.freeMb(abs); } catch { continue; }
    if (free === null || !Number.isFinite(free) || free >= p.pressure.freeMbBelow) continue;
    if (!input.apply || deps.removeDir(abs)) caches.push(abs);
  }
  const uniqueOriginUnasked = [...new Set(originUnasked)];
  if (input.apply && uniqueOriginUnasked.length > p.originUnaskedNotifyAbove) {
    if (deps.notifyGuardian) {
      deps.notifyGuardian(uniqueOriginUnasked, { at, root, threshold: p.originUnaskedNotifyAbove });
    } else {
      try {
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
        try {
          const digest = createHash('sha256').update(JSON.stringify({ at, root, folders: uniqueOriginUnasked })).digest('hex').slice(0, 16);
          store.postIdempotent(`hand-wt-age:origin-unasked:${digest}`, {
            from: 'HAND-WT-AGE',
            to: 'GUARDIAN',
            kind: 'alert',
            intent: 'alert',
            refs: ['hand-wt-age:origin-unasked'],
            body: `[hand-wt-age] origin could not answer for ${uniqueOriginUnasked.length} folders (threshold ${p.originUnaskedNotifyAbove}) under ${root}: ${uniqueOriginUnasked.join(', ')}`,
          });
        } finally {
          store.close();
        }
      } catch { /* mail store unavailable: receipt still records originUnasked */ }
    }
  }
  const after = measureDisks(root, home, p, deps);
  const freeMbAfter = after.freeMb;
  const freedBytes = input.apply ? freedAcrossDisks(before, after) : 0;
  return {
    ...base,
    freeMbAfter,
    freedBytes,
    removed,
    ...(input.apply ? { removedCommits } : {}),
    salvaged,
    kept,
    caches,
    ...(onlyHere.length ? { onlyHere } : {}),
    ...(lacking.size ? { hqLacks: [...lacking] } : {}),
    ...(uniqueOriginUnasked.length ? { originUnasked: uniqueOriginUnasked } : {}),
    ...(input.apply && input.list ? { waiting: [...input.list.waiting] } : {}),
  };
}

// ── the receipt file ⊕ one pass at a time (the guardian starts it detached and harvests it on its next spawn) ────────────

export const handWtAgeReceiptPath = (instanceRoot: string): string => join(instanceRoot, 'loops', 'hand-wt-age.json');
export const handWtAgeReceiptLogPath = (instanceRoot: string): string => join(instanceRoot, 'loops', 'hand-wt-age.jsonl');
export const receiptLogPathFor = (file: string): string => (file.endsWith('.json') ? `${file}l` : `${file}.jsonl`);

export function readHandWtAgeReceipt(file: string): HandWtAgeReceipt | null {
  try { const r = JSON.parse(readFileSync(file, 'utf8')) as HandWtAgeReceipt; return r?.schema === 'hand-wt-age-receipt/1' ? r : null; } catch { return null; }
}

export function readHandWtAgeReceiptLog(file: string): HandWtAgeReceipt[] {
  if (!existsSync(file)) return [];
  const out: HandWtAgeReceipt[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed) as HandWtAgeReceipt;
      if (r?.schema === 'hand-wt-age-receipt/1') out.push(r);
    } catch { /* ignore truncated tail line from a mid-write crash */ }
  }
  return out;
}

export function writeHandWtAgeReceipt(file: string, r: HandWtAgeReceipt): void {
  mkdirSync(dirname(file), { recursive: true });
  const line = `${JSON.stringify(r)}\n`;
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  const tmpFd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(tmpFd, line, undefined, 'utf8');
    fsyncSync(tmpFd);
  } finally {
    closeSync(tmpFd);
  }
  renameSync(tmp, file);
  const logFile = receiptLogPathFor(file);
  const logFd = openSync(logFile, 'a', 0o600);
  try {
    writeSync(logFd, line, undefined, 'utf8');
    fsyncSync(logFd);
  } finally {
    closeSync(logFd);
  }
}

const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** Is a pass running (lock held by a live pid, younger than run_stale_min)? */
export function handWtAgeRunning(file: string, p: HandWtAgePolicy, nowMs = Date.now()): boolean {
  try {
    const l = JSON.parse(readFileSync(`${file}.lock`, 'utf8')) as { pid?: number; at?: string };
    return typeof l.pid === 'number' && pidAlive(l.pid) && nowMs - Date.parse(String(l.at)) < p.runStaleMin * 60_000;
  } catch { return false; }
}

/** Take the pass lock (a stale one is taken over) · false = another pass is running. */
export function takeHandWtAgeLock(file: string, p: HandWtAgePolicy, now = new Date()): boolean {
  if (handWtAgeRunning(file, p, now.getTime())) return false;
  mkdirSync(dirname(file), { recursive: true });
  try { rmSync(`${file}.lock`, { force: true }); } catch { /* replaced below */ }
  try { const fd = openSync(`${file}.lock`, 'wx'); writeSync(fd, JSON.stringify({ pid: process.pid, at: now.toISOString() })); closeSync(fd); return true; } catch { return false; }
}

export function dropHandWtAgeLock(file: string): void { try { rmSync(`${file}.lock`, { force: true }); } catch { /* gone */ } }

/** What one host answers the guardian: the last pass ⊕ free space now ⊕ whether a new pass was started (detached). */
export interface HandWtAgeAnswer {
  readonly schema: 'hand-wt-age-answer/1';
  readonly root: string;
  readonly freeMbNow: number | null;
  readonly last: HandWtAgeReceipt | null;
  readonly running: boolean;
  readonly started: boolean;
}

/** `--last --detach`: read the last receipt, and start the next pass as a detached child of this CLI when none runs. */
export function answerAndStart(o: { root: string; receiptFile: string; argv: readonly string[]; policy?: HandWtAgePolicy; homeDir?: string; deps?: Pick<HandWtAgeDeps, 'freeMb' | 'now' | 'device'>; start?: (argv: readonly string[]) => boolean }): HandWtAgeAnswer {
  const p = o.policy ?? loadHandWtAgePolicy();
  const deps = o.deps ?? liveHandWtAgeDeps;
  const running = handWtAgeRunning(o.receiptFile, p, deps.now().getTime());
  const start = o.start ?? ((argv) => {
    try { const c = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: 'ignore' }); c.on('error', () => { /* the next answer shows no receipt */ }); c.unref(); return c.pid !== undefined; } catch { return false; }
  });
  const started = running ? false : start(o.argv);
  return { schema: 'hand-wt-age-answer/1', root: o.root, freeMbNow: measureDisks(resolve(o.root), o.homeDir ?? homedir(), p, deps).freeMb, last: readHandWtAgeReceipt(o.receiptFile), running, started };
}

// ── the guardian's view of one host (pure) ───────────────────────────────────────────────────────────────────────────

export type HandDiskStatus = 'ok' | 'pressure' | 'held' | 'released' | 'unknown';
export interface HandDiskRow {
  readonly host: string;
  readonly status: HandDiskStatus;
  readonly hold: DiskHold | null;
  readonly change: DiskHoldChange;
  readonly facts: {
    readonly freeMbNow: number | null; readonly freeMbAfter: number | null; readonly freedBytes: number; readonly removed: number; readonly salvaged: number;
    readonly mode: HandWtMode | null; readonly lastAt: string | null; readonly started: boolean; readonly why: string;
  };
}

/** Pure: one host's answer (or its error) ⊕ the hold its world row carries → the row the macrophage sub checks. */
export function handDiskRow(host: string, answer: HandWtAgeAnswer | { error: string }, prevHold: DiskHold | null, p: HandWtAgePolicy, at: string): HandDiskRow {
  if ('error' in answer) {
    return { host, status: prevHold ? 'held' : 'unknown', hold: prevHold, change: prevHold ? 'kept' : 'none',
      facts: { freeMbNow: null, freeMbAfter: null, freedBytes: 0, removed: 0, salvaged: 0, mode: null, lastAt: null, started: false, why: answer.error.slice(0, 160) } };
  }
  const last = answer.last && answer.last.apply ? answer.last : null;
  // A historical detached receipt cannot release an existing hold on an unknown reading.
  const free = answer.freeMbNow ?? (prevHold ? null : last?.freeMbAfter ?? null);
  const step = diskHoldStep(prevHold, free, last !== null, p, at);
  const mode = free === null ? null : handWtMode(free, p);
  const status: HandDiskStatus = step.change === 'released' ? 'released' : step.hold ? 'held' : free === null ? 'unknown' : mode === 'pressure' ? 'pressure' : 'ok';
  const why = step.hold ? step.hold.why : step.change === 'released' ? `free ${free}MB ≥ ${p.hold.releaseFreeMbAtLeast}MB — back in placement` : free === null ? 'free space unread' : `free ${free}MB`;
  const unrun = last?.refused ? `the last clean-up could not run: ${last.refused} · ` : '';
  return { host, status, hold: step.hold, change: step.change,
    facts: { freeMbNow: answer.freeMbNow, freeMbAfter: last?.freeMbAfter ?? null, freedBytes: last?.freedBytes ?? 0, removed: last?.removed.length ?? 0, salvaged: last?.salvaged.length ?? 0,
      mode, lastAt: last?.at ?? null, started: answer.started, why: `${unrun}${why}` } };
}

/** The world-row meta for a host's disk fact (`meta.diskGc` ⊕ `meta.diskHold` — null clears a hold). */
export function handDiskMeta(r: HandDiskRow, at: string): Record<string, unknown> {
  return { diskGc: { at, status: r.status, ...r.facts }, diskHold: r.hold };
}

/** Pure: a world row's disk hold (meta.diskHold) — malformed = none. */
export function diskHoldOf(meta: Readonly<Record<string, unknown>> | undefined): DiskHold | null {
  const h = meta?.diskHold as Partial<DiskHold> | null | undefined;
  return h && typeof h === 'object' && typeof h.since === 'string' && typeof h.freeMb === 'number' ? { since: h.since, freeMb: h.freeMb, why: typeof h.why === 'string' ? h.why : 'disk pressure' } : null;
}


// ── live: one host's answer (this host = a child of this CLI · another host = one ssh to its installed eln) ──────────────

/** Held hosts answer with this pass. Other hosts start the next pass detached. Never throws (an error is the answer). */
export function askHostHandWtAge(host: string, local: boolean, p: HandWtAgePolicy = loadHandWtAgePolicy(), held = false,
  run?: (args: readonly string[]) => { status: number; stdout: string; stderr?: string; error?: Error }): HandWtAgeAnswer | { error: string } {
  const { declaredHqHost } = require('../../hq/declaration.js') as typeof import('../../hq/declaration.js');
  const hqHost = declaredHqHost();
  const { cleanDecisionByName, loadRoomPolicy } = require('../../guardian/host-room.js') as typeof import('../../guardian/host-room.js');
  let room: import('../../guardian/host-room.js').RoomPolicy | null = null;
  try { room = loadRoomPolicy(); } catch { /* fail closed */ }
  const decision = cleanDecisionByName(room, host);
  const args = ['hand', 'workspace', 'gc', '--worktrees', ...(decision.allowed ? [...(held ? ['--apply'] : ['--last', '--detach']), '--allowed-by', decision.value] : []), '--json',
    ...(hqHost && /^[a-z0-9][a-z0-9.-]*$/iu.test(hqHost) ? ['--hq-host', hqHost] : [])];
  const r = run ? run(args) : local
    ? spawnSync(process.execPath, [process.argv[1]!, ...args], { encoding: 'utf8', timeout: p.hostTimeoutSec * 1000 })
    : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `~/.local/share/elanous/bin/eln ${args.join(' ')}`], { encoding: 'utf8', timeout: p.hostTimeoutSec * 1000 });
  if (r.status !== 0) return { error: (String(r.stderr ?? '') || String(r.stdout ?? '') || r.error?.message || `exit ${r.status}`).trim().split('\n').pop()?.slice(0, 160) ?? 'failed' };
  try {
    const a = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() ?? '') as HandWtAgeAnswer | HandWtAgeReceipt;
    if (a?.schema === 'hand-wt-age-receipt/1' && (held || !decision.allowed)) {
      return { schema: 'hand-wt-age-answer/1', root: a.root, last: a, freeMbNow: a.freeMbAfter, running: false, started: decision.allowed };
    }
    return a?.schema === 'hand-wt-age-answer/1' ? a : { error: 'answer unreadable (older install?)' };
  } catch { return { error: 'answer unreadable (older install?)' }; }
}

/** The macrophage's `hand-wt-age` step (guardian · every spawn): ask every host for its last pass (and start the next one there,
 *  detached unless held), fold the hold its world row carries, and write the fact back into the row (`meta.diskGc` ⊕ `meta.diskHold` — a
 *  newly held host is `reserved` at once; the guardian's host-facts write keeps it so while the hold stands). Rows for the sub's
 *  `hand-disk` check · null = no policy / no ledger (unknown, never «ok»). `ask` is injectable (sims answer without ssh). */
export function sweepHandDisk(hosts: readonly string[], o: {
  readonly isLocal: (host: string) => boolean;
  /** the world row of a host (`host:<h>` · `vm:<h>` — the guardian's own naming) */
  readonly actorOf: (host: string) => { id: string; kind: 'host' | 'vm' };
  readonly now?: Date; readonly path?: string;
  readonly ask?: (host: string, local: boolean, held: boolean) => HandWtAgeAnswer | { error: string };
}): HandDiskRow[] | null {
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const { readWorldView } = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
  const now = o.now ?? new Date(); const path = o.path ?? rl.resourceLedgerPath();
  let policy: HandWtAgePolicy; try { policy = loadHandWtAgePolicy(); } catch { return null; }
  let actors: ReadonlyArray<{ id: string; meta: Readonly<Record<string, unknown>> }>;
  try { actors = readWorldView(path, now).actors; } catch { return null; }
  const ask = o.ask ?? ((h, l, held) => askHostHandWtAge(h, l, policy, held));
  const at = now.toISOString();
  const rows = [...new Set(hosts)].map((host) => {
    const a = o.actorOf(host);
    const meta = actors.find(x => x.id === a.id)?.meta;
    const hold = diskHoldOf(meta);
    const row = handDiskRow(host, ask(host, o.isLocal(host), !!hold), hold, policy, at);
    const phase = (meta?.maintenance as { phase?: string } | undefined)?.phase;
    const maintaining = phase === 'draining' || phase === 'maintenance';
    const diskOwned = meta?.health === 'reserved' && String(meta.healthNote).startsWith('disk pressure');
    const reserve = !!row.hold && !maintaining && meta?.health !== 'reserved';
    const release = row.change === 'released' && meta?.health === 'reserved'
      && diskOwned && !maintaining;
    const deferredHold = maintaining && diskOwned && row.change === 'released' ? hold : null;
    return { a, row, reserve, release, deferredHold };
  });
  const events: import('../../resource-ledger/world-ledger-events.js').WorldActorEvent[] = rows.map(({ a, row, reserve, release, deferredHold }) => ({ event: 'world-actor' as const, at, by: 'loop:guardian/macrophage',
    actor: { id: a.id, kind: a.kind, mode: 'owner' as const, registered: true, host: row.host,
      meta: { ...handDiskMeta(row, at), ...(deferredHold ? { diskHold: deferredHold } : {}),
        ...(release ? { health: 'healthy', healthNote: null, diskFreeMb: row.facts.freeMbNow } : {}),
        ...(reserve ? { health: 'reserved', healthNote: `disk pressure — ${row.hold?.why ?? ''}`.slice(0, 160) } : {}) } } }));
  try { rl.recordWorldEvents(events, path); } catch { /* the rows still reach the check · the write is tried again next spawn */ }
  return rows.map(r => r.row);
}
