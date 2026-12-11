/**
 * HAND-CWD-UNDER-WORK-ROOT — single source of truth for hand/harness worktree & scratch roots.
 *
 * Prevents hand tabs and harness children from running in `~`, `/tmp`, or `<hqRoot>` and leaking
 * `mktemp -d <hqRoot>/<SEAT>-<purpose>-XXXXXX` full-tree copies outside allowed directories:
 * - Worktree root: `<handRoot>/<SEAT>/work` (`ELANOUS_WORK_ROOT`)
 * - Scratch root : `<handRoot>/<SEAT>/tmp`  (`ELANOUS_SCRATCH_ROOT`, also injected as `TMPDIR`)
 * HAND-WORKSPACE (대표 12-02): the layout and the only folder maker live in src/kit/hand-workspace (policy
 * graphs/policies/hand-workspace.yaml · one hand root per host). `ensureDirs` makes them through that kit — a resolver that
 * moves a child's cwd into a folder nobody made was the 12-02 ENOENT (81 GATE-DESK launches · VM hands' first turn).
 * Legacy `<hqRoot>/work/<SEAT>` · `<hqRoot>/tmp/<SEAT>` stay allowed for in-progress trees (migration = its own cell).
 * WORKSPACE-BY-NEED (대표 12-02 13:3x «작업 공간이 반드시 다들 있어야 하는가»): «who» (ELANOUS_TRACK · attribution) and «where»
 * (a work folder) are two things. Only a seat whose seat-roles rule declares `workspace: worktree` (the hands) gets the hand
 * folder, cwd move and TMPDIR here; any other identity — a loop, a coordinator, a GATE-DESK job requester, a CLI query — gets
 * nothing (null: cwd and TMPDIR untouched · no folder made). A folder that cannot be made never fails a launch: the child keeps
 * its own existing cwd or drops to the OS temp folder, and `ensureError` says why.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { RAIL_EDGE_CHECKOUT } from '../kit/stage-ledger/rail-world-install.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { ensureHandWorkspace, handWorkspacePaths, loadHandWorkspacePolicy, type HandKind } from '../kit/hand-workspace/index.js';

export const WORK_ROOT_ENV = 'ELANOUS_WORK_ROOT';

/** WORKSPACE-BY-NEED: does this seat declare a lasting hand folder (seat-roles.yaml `workspace: worktree`)? Lazy read — the
 *  seat-roles reader pulls the checklist module, and this file sits under every spawn. Unreadable = no (no folder · no move). */
export function seatNeedsHandWorkspace(seat: string): boolean {
  try {
    const sa = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    return sa.liveSeatWorkspace(seat) === 'worktree';
  } catch { return false; }
}

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };
/** The folder a child drops to when its hand folder cannot be made: the OS temp folder when it exists, else /tmp. */
function fallbackTmp(): string { const t = tmpdir(); return isDir(t) ? t : '/tmp'; }
export const SCRATCH_ROOT_ENV = 'ELANOUS_SCRATCH_ROOT';

const hqDirName = DEFAULT_SEAT_STATE_SEGMENTS[0]!;
const seatNameRe = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const cwdSeatRe = /^(.*)\/(?:seats|work|tmp)\/([A-Za-z][A-Za-z0-9_-]{0,63})(?:\/|$)/;
/** `<hq>/<handRoot>/<SEAT>/…` — matched first and non-greedy: the hand tree has its own `work`/`tmp` folders below the seat. */
function handCwdMatch(normalized: string): { hq: string; seat: string } | null {
  let root: string;
  try { root = loadHandWorkspacePolicy().root; } catch { return null; }
  if (root.startsWith('/')) return null;
  const m = new RegExp(`^(.*?)/${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([A-Za-z][A-Za-z0-9_-]{0,63})(?:/|$)`).exec(normalized);
  return m?.[1] && m[2] ? { hq: m[1], seat: m[2] } : null;
}
const forbiddenHomeScratchRe = /^(?:\.?(?:cc|cx|hand|tchcc)\d+[-._]|tmp-|.*[-.][A-Za-z0-9]{6,8}$)/i;

const allowedHqTopLevel = new Set([
  'seats', 'work', 'worktrees', 'repo.git', 'repo-fresh.git', 'seat-state', 'tmp', 'bin', 'tools', 'receipts', 'evidence',
  ...(() => { try { const r = loadHandWorkspacePolicy().root; return r.startsWith('/') ? [] : [r]; } catch { return []; } })(),
]);

export function normalizeSeatId(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  return seatNameRe.test(s) ? s.toUpperCase() : null;
}

/** Infer seat identity from explicit env (`ELANOUS_TRACK` · `ELANOUS_SEAT` · `ELANOUS_ELS_PARENT_SEAT`) or cwd path. */
export function inferSeatFromCwdOrEnv(
  cwd?: string,
  env: Readonly<Record<string, string | undefined>> = {},
): string | null {
  const fromEnv = normalizeSeatId(env.ELANOUS_TRACK)
    ?? normalizeSeatId(env.ELANOUS_SEAT)
    ?? normalizeSeatId(env.ELANOUS_ELS_PARENT_SEAT);
  if (fromEnv) return fromEnv;
  if (cwd) {
    const normalized = cwd.replace(/\\/g, '/');
    const h = handCwdMatch(normalized);
    if (h) return normalizeSeatId(h.seat);
    const m = cwdSeatRe.exec(normalized);
    if (m?.[2]) return normalizeSeatId(m[2]);
  }
  return null;
}

/** Derive `<hqRoot>` from a seat/work/tmp cwd when present, otherwise `<homeDir>/<hqDirName>`. */
export function inferHqRoot(cwd?: string, homeDir = homedir()): string {
  if (cwd) {
    const normalized = cwd.replace(/\\/g, '/');
    const h = handCwdMatch(normalized);
    if (h) return h.hq;
    const m = cwdSeatRe.exec(normalized);
    if (m?.[1]) return m[1];
  }
  return join(homeDir, hqDirName);
}

export function workRootForSeat(seat: string, hqRoot: string): string {
  const s = normalizeSeatId(seat);
  if (!s) throw new Error(`invalid seat id for work root: ${seat}`);
  return handWorkspacePaths(s, { hqRoot }).workDir;
}

export function scratchRootForSeat(seat: string, hqRoot: string): string {
  const s = normalizeSeatId(seat);
  if (!s) throw new Error(`invalid seat id for scratch root: ${seat}`);
  return handWorkspacePaths(s, { hqRoot }).tmpDir;
}

function isWithin(target: string, root: string): boolean {
  const t = resolve(target);
  const r = resolve(root);
  return t === r || t.startsWith(`${r}${sep}`);
}

/** True when `cwd` points to an unsafe shared root (`~`, `<hqRoot>`, `/tmp`, `/private/tmp`, OS `tmpdir()`). */
export function isUnsafeRootCwd(cwd: string, hqRoot: string, homeDir = homedir()): boolean {
  const resolved = resolve(cwd);
  const unsafe = new Set([
    resolve(homeDir),
    resolve(hqRoot),
    '/tmp',
    '/private/tmp',
    resolve(tmpdir()),
  ]);
  return unsafe.has(resolved);
}

/**
 * True when `targetPath` sits directly under `<hqRoot>` outside allowed top-level roots
 * (e.g. `mktemp -d <hqRoot>/<seat>-<purpose>-XXXXXX`), or directly under `~` matching leaked scratch patterns.
 */
export function isForbiddenRootScratchPath(targetPath: string, hqRoot: string, homeDir = homedir()): boolean {
  const abs = resolve(targetPath);
  const absHq = resolve(hqRoot);
  const absHome = resolve(homeDir);

  if (abs === absHq || abs === absHome) return true;

  if (abs.startsWith(`${absHq}${sep}`)) {
    const rel = abs.slice(absHq.length + 1);
    const top = rel.split(sep)[0] ?? '';
    return !allowedHqTopLevel.has(top);
  }

  if (abs.startsWith(`${absHome}${sep}`)) {
    const rel = abs.slice(absHome.length + 1);
    const top = rel.split(sep)[0] ?? '';
    if (top === hqDirName) return false;
    return forbiddenHomeScratchRe.test(top);
  }

  return false;
}

/** True only when `targetPath` stays strictly inside the seat's hand folder `<handRoot>/<SEAT>`, `<hqRoot>/seats/<SEAT>`,
 *  or the legacy `<hqRoot>/work/<SEAT>` · `<hqRoot>/tmp/<SEAT>` (in-progress trees before the hand root). */
export function isAllowedHandWorkspacePath(targetPath: string, seat: string, hqRoot: string): boolean {
  const s = normalizeSeatId(seat);
  if (!s) return false;
  return (
    isWithin(targetPath, handWorkspacePaths(s, { hqRoot }).seatDir)
    || isWithin(targetPath, join(hqRoot, 'work', s))
    || isWithin(targetPath, join(hqRoot, 'tmp', s))
    || isWithin(targetPath, join(hqRoot, 'seats', s))
  );
}

export interface ResolveHandWorkRootsOpts {
  readonly seat?: string | null;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly hqRoot?: string;
  readonly homeDir?: string;
  /** Make the folders through kit hand-workspace (throws HandWorkspaceError with a clear reason: disk-low · not-writable …). */
  readonly ensureDirs?: boolean;
  /** Which hand is being born (policy `kinds`) — default `job`. */
  readonly kind?: HandKind;
  /** WORKSPACE-BY-NEED: does the seat need a hand folder? Default = its seat-roles rule (`workspace: worktree`). */
  readonly needsWorkspace?: (seat: string) => boolean;
}

export interface HandWorkRoots {
  readonly seat: string;
  readonly hqRoot: string;
  readonly workRoot: string;
  readonly scratchRoot: string;
  readonly logsRoot: string;
  readonly worktreesRoot: string;
  readonly effectiveCwd: string;
  /** The hand folders could not be made: the child keeps its own existing cwd or drops to the OS temp folder (it starts; this says why). */
  readonly ensureError?: string;
  readonly env: {
    readonly ELANOUS_WORK_ROOT: string;
    readonly ELANOUS_SCRATCH_ROOT: string;
    readonly TMPDIR: string;
  };
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try { return realpathSync(absolute); } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(canonicalPath(parent), absolute.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
  }
}

/**
 * Resolve worktree root, scratch root, effective cwd, and injected env for a hand tab or harness child.
 * Returns `null` when no seat identity is known, or the seat declares no hand folder (WORKSPACE-BY-NEED: loops · coordinators ·
 * job requesters · CLI queries) — those callers stay untouched (no folder · no cwd move · no TMPDIR).
 */
export function resolveHandWorkRoots(opts: ResolveHandWorkRootsOpts): HandWorkRoots | null {
  const env = opts.env ?? {};
  const seat = normalizeSeatId(opts.seat) ?? inferSeatFromCwdOrEnv(opts.cwd, env);
  if (!seat) return null;
  if (!(opts.needsWorkspace ?? seatNeedsHandWorkspace)(seat)) return null;

  const homeDir = opts.homeDir ?? homedir();
  const protectedCheckout = canonicalPath(join(homeDir, RAIL_EDGE_CHECKOUT));
  const assertSafeCwd = (cwd: string) => {
    const actual = canonicalPath(cwd);
    if (actual === protectedCheckout || actual.startsWith(protectedCheckout + sep)) {
      throw new Error(`hand cwd refused: ${actual} is inside rail checkout ${protectedCheckout}; choose a hand worktree`);
    }
  };
  assertSafeCwd(opts.cwd ?? process.cwd());
  const hqRoot = opts.hqRoot ?? inferHqRoot(opts.cwd, homeDir);
  const paths = handWorkspacePaths(seat, { hqRoot, homeDir });
  const defaultWork = paths.workDir;
  const defaultScratch = paths.tmpDir;

  // An inherited env root is kept only when it already exists or sits inside this seat's hand folder: a parent's stale
  // legacy root that is gone must not become a child cwd nobody makes (12-02 ENOENT).
  const keep = (v: string | undefined): string | null => {
    const t = v?.trim();
    if (!t || isForbiddenRootScratchPath(t, hqRoot, homeDir)) return null;
    return isWithin(t, paths.seatDir) || existsSync(t) ? t : null;
  };
  const workRoot = keep(env[WORK_ROOT_ENV]) ?? defaultWork;
  const scratchRoot = keep(env[SCRATCH_ROOT_ENV]) ?? defaultScratch;

  const requestedCwd = opts.cwd?.trim();
  let effectiveCwd = !requestedCwd || isUnsafeRootCwd(requestedCwd, hqRoot, homeDir) ? workRoot : requestedCwd;
  let tmpRoot = scratchRoot;

  // The folders are made through the kit. A refusal (disk-low · not-writable …) never fails the launch (WORKSPACE-BY-NEED ③):
  // a child whose cwd was moved into the hand folder keeps its own existing cwd, else drops to the OS temp folder — and so does
  // its TMPDIR — with the reason in `ensureError`.
  assertSafeCwd(effectiveCwd);
  let ensureError: string | undefined;
  if (opts.ensureDirs) {
    try { ensureHandWorkspace({ seat, kind: opts.kind ?? 'job', hqRoot, homeDir }); }
    catch (error) {
      ensureError = error instanceof Error ? error.message : String(error);
      if (effectiveCwd !== requestedCwd) effectiveCwd = requestedCwd && isDir(requestedCwd) ? requestedCwd : fallbackTmp();
      if (!isDir(tmpRoot)) tmpRoot = fallbackTmp();
    }
  }

  assertSafeCwd(effectiveCwd);
  return {
    seat,
    hqRoot,
    workRoot,
    scratchRoot: tmpRoot,
    logsRoot: paths.logsDir,
    worktreesRoot: paths.worktreesDir,
    effectiveCwd,
    ...(ensureError ? { ensureError } : {}),
    env: {
      ELANOUS_WORK_ROOT: workRoot,
      ELANOUS_SCRATCH_ROOT: tmpRoot,
      TMPDIR: tmpRoot,
    },
  };
}

/** Concise 1-line preamble rule for hand seats naming `$ELANOUS_WORK_ROOT`, `$ELANOUS_SCRATCH_ROOT`, and worktree-only discipline. */
export function handWorkRootPreamble(cwd: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const roots = resolveHandWorkRoots({ cwd, env });
  const workHint = roots ? roots.workRoot : `~/${hqDirName}/hands/<SEAT>/work`;
  const scratchHint = roots ? roots.scratchRoot : `~/${hqDirName}/hands/<SEAT>/tmp`;
  return `Work & scratch roots (HAND-CWD-UNDER-WORK-ROOT): create git worktrees under $ELANOUS_WORK_ROOT (${workHint}) and scratch files under $ELANOUS_SCRATCH_ROOT / $TMPDIR (${scratchHint}). Never run mktemp -d ~/${hqDirName}/<SEAT>-* or copy full non-git repo trees into ~ or ~/${hqDirName} root — always use git worktree.`;
}
