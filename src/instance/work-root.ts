/**
 * HAND-CWD-UNDER-WORK-ROOT — single source of truth for hand/harness worktree & scratch roots.
 *
 * Prevents hand tabs and harness children from running in `~`, `/tmp`, or `<hqRoot>` and leaking
 * `mktemp -d <hqRoot>/<SEAT>-<purpose>-XXXXXX` full-tree copies outside allowed directories:
 * - Worktree root: `<hqRoot>/work/<SEAT>` (`ELANOUS_WORK_ROOT`)
 * - Scratch root : `<hqRoot>/tmp/<SEAT>`  (`ELANOUS_SCRATCH_ROOT`, also injected as `TMPDIR`)
 */
import { mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';

export const WORK_ROOT_ENV = 'ELANOUS_WORK_ROOT';
export const SCRATCH_ROOT_ENV = 'ELANOUS_SCRATCH_ROOT';

const hqDirName = DEFAULT_SEAT_STATE_SEGMENTS[0]!;
const seatNameRe = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const cwdSeatRe = /^(.*)\/(?:seats|work|tmp)\/([A-Za-z][A-Za-z0-9_-]{0,63})(?:\/|$)/;
const forbiddenHomeScratchRe = /^(?:\.?(?:cc|cx|hand|tchcc)\d+[-._]|tmp-|.*[-.][A-Za-z0-9]{6,8}$)/i;

const allowedHqTopLevel = new Set([
  'seats', 'work', 'worktrees', 'repo.git', 'repo-fresh.git', 'seat-state', 'tmp', 'bin', 'tools', 'receipts', 'evidence',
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
    const m = cwdSeatRe.exec(normalized);
    if (m?.[2]) return normalizeSeatId(m[2]);
  }
  return null;
}

/** Derive `<hqRoot>` from a seat/work/tmp cwd when present, otherwise `<homeDir>/<hqDirName>`. */
export function inferHqRoot(cwd?: string, homeDir = homedir()): string {
  if (cwd) {
    const normalized = cwd.replace(/\\/g, '/');
    const m = cwdSeatRe.exec(normalized);
    if (m?.[1]) return m[1];
  }
  return join(homeDir, hqDirName);
}

export function workRootForSeat(seat: string, hqRoot: string): string {
  const s = normalizeSeatId(seat);
  if (!s) throw new Error(`invalid seat id for work root: ${seat}`);
  return join(hqRoot, 'work', s);
}

export function scratchRootForSeat(seat: string, hqRoot: string): string {
  const s = normalizeSeatId(seat);
  if (!s) throw new Error(`invalid seat id for scratch root: ${seat}`);
  return join(hqRoot, 'tmp', s);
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

/** True only when `targetPath` stays strictly inside `<hqRoot>/work/<SEAT>`, `<hqRoot>/tmp/<SEAT>`, or `<hqRoot>/seats/<SEAT>`. */
export function isAllowedHandWorkspacePath(targetPath: string, seat: string, hqRoot: string): boolean {
  const s = normalizeSeatId(seat);
  if (!s) return false;
  return (
    isWithin(targetPath, workRootForSeat(s, hqRoot))
    || isWithin(targetPath, scratchRootForSeat(s, hqRoot))
    || isWithin(targetPath, join(hqRoot, 'seats', s))
  );
}

export interface ResolveHandWorkRootsOpts {
  readonly seat?: string | null;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly hqRoot?: string;
  readonly homeDir?: string;
  readonly ensureDirs?: boolean;
}

export interface HandWorkRoots {
  readonly seat: string;
  readonly hqRoot: string;
  readonly workRoot: string;
  readonly scratchRoot: string;
  readonly effectiveCwd: string;
  readonly env: {
    readonly ELANOUS_WORK_ROOT: string;
    readonly ELANOUS_SCRATCH_ROOT: string;
    readonly TMPDIR: string;
  };
}

/**
 * Resolve worktree root, scratch root, effective cwd, and injected env for a hand tab or harness child.
 * Returns `null` when no seat identity is known (non-seat callers stay untouched).
 */
export function resolveHandWorkRoots(opts: ResolveHandWorkRootsOpts): HandWorkRoots | null {
  const env = opts.env ?? {};
  const seat = normalizeSeatId(opts.seat) ?? inferSeatFromCwdOrEnv(opts.cwd, env);
  if (!seat) return null;

  const homeDir = opts.homeDir ?? homedir();
  const hqRoot = opts.hqRoot ?? inferHqRoot(opts.cwd, homeDir);
  const defaultWork = workRootForSeat(seat, hqRoot);
  const defaultScratch = scratchRootForSeat(seat, hqRoot);

  const envWork = env[WORK_ROOT_ENV]?.trim();
  const envScratch = env[SCRATCH_ROOT_ENV]?.trim();
  const workRoot = envWork && !isForbiddenRootScratchPath(envWork, hqRoot, homeDir) ? envWork : defaultWork;
  const scratchRoot = envScratch && !isForbiddenRootScratchPath(envScratch, hqRoot, homeDir) ? envScratch : defaultScratch;

  const requestedCwd = opts.cwd?.trim();
  const effectiveCwd = !requestedCwd || isUnsafeRootCwd(requestedCwd, hqRoot, homeDir) ? workRoot : requestedCwd;

  if (opts.ensureDirs) {
    try { mkdirSync(workRoot, { recursive: true }); } catch { /* fail-soft */ }
    try { mkdirSync(scratchRoot, { recursive: true }); } catch { /* fail-soft */ }
  }

  return {
    seat,
    hqRoot,
    workRoot,
    scratchRoot,
    effectiveCwd,
    env: {
      ELANOUS_WORK_ROOT: workRoot,
      ELANOUS_SCRATCH_ROOT: scratchRoot,
      TMPDIR: scratchRoot,
    },
  };
}

/** Concise 1-line preamble rule for hand seats naming `$ELANOUS_WORK_ROOT`, `$ELANOUS_SCRATCH_ROOT`, and worktree-only discipline. */
export function handWorkRootPreamble(cwd: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const roots = resolveHandWorkRoots({ cwd, env });
  const workHint = roots ? roots.workRoot : `~/${hqDirName}/work/<SEAT>`;
  const scratchHint = roots ? roots.scratchRoot : `~/${hqDirName}/tmp/<SEAT>`;
  return `Work & scratch roots (HAND-CWD-UNDER-WORK-ROOT): create git worktrees under $ELANOUS_WORK_ROOT (${workHint}) and scratch files under $ELANOUS_SCRATCH_ROOT / $TMPDIR (${scratchHint}). Never run mktemp -d ~/${hqDirName}/<SEAT>-* or copy full non-git repo trees into ~ or ~/${hqDirName} root — always use git worktree.`;
}
