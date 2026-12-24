import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';

export interface HandTurnLimits {
  /** the longest one turn may take */
  maxTotalMs: number;
  /** no sign of work at all since the start */
  noSignalMs: number;
  /** nothing new since the last sign, with no tool running */
  noProgressMs: number;
  /** limit of one git command of the file check and the checkpoint */
  gitMs: number;
  /** how long to wait for a cut body to be gone before what it changed is kept */
  stopMs: number;
}

export interface HandTurnClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export type HandTurnEndReason = 'completed' | 'no_signal' | 'no_progress' | 'max_timeout';

export interface HandTurnSummary {
  heldMs: number;
  endReason: HandTurnEndReason;
}

export interface HandTurnClockOpts {
  cwd: string;
  timeoutMs?: number;
  clock?: HandTurnClock;
  now?: () => Date | number;
  stateRoot?: string;
  /** The worktree that was made for this run and that nobody else works in: after a cut `keepWork` saves a copy of what changed there.
   *  Without it nothing is ever saved. */
  ownFolder?: string;
  /** The turn works in `cwd`, so its file changes are a sign of work (always so with `ownFolder`). Callers that only ask a question leave it out. */
  watchFiles?: boolean;
  checkFileActivity?: (sinceMs: number) => boolean;
  onTimeout: (reason: Exclude<HandTurnEndReason, 'completed'>, summary: HandTurnSummary) => void;
}

/** `ref` = the git ref of the saved copy (`git show <ref>`). */
export type KeptWork = { kept: true; ref: string } | { kept: false; why: string };

export interface HandTurnClockHandle {
  /** Any sign of work. */
  recordActivity(): void;
  /** A tool call began: the turn is at work until it ends, however quiet it is (a long test). `tracked` = the peer says how this tool
   *  stands, so only its own end closes it. */
  toolStarted(id: string, tracked?: boolean): void;
  toolEnded(id: string): void;
  /** The model speaks again: a tool whose peer never said how it stands is over, but only when it ran alone. When any other tool ran next to
   *  it the text may be about that one, so it goes on; the total limit still holds. */
  untrackedToolOver(): void;
  complete(): HandTurnSummary;
  cancel(): void;
  summary(): HandTurnSummary;
  /** After a cut: wait until the stopped body is gone (`gone`), then save a copy of what changed during the turn. `why` = nothing was saved, for this reason. */
  keepWork(): KeptWork;
  keepWorkOf(agent: { gone?: (ms: number) => Promise<void> }): Promise<void>;
  /** Wait for `stopping`, but not for longer than a stopped body may take: a peer that never answers must not hold the caller. */
  stopped(stopping: Promise<unknown>): Promise<void>;
  /** Run `fn` at the latest when a stopped body should be gone. */
  onceStopped(fn: () => void): void;
}

export const systemHandTurnClock: HandTurnClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

const POLICY_FILE = 'hand-mission-control.yaml';

function requirePositiveMs(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    throw new Error(`${POLICY_FILE}: invalid turn_limit.${field}`);
  }
  return raw;
}

/** The limits of a turn: hand-mission-control.yaml turn_limit with the ops-value ledger over it. */
export function loadHandTurnLimits(stateRoot?: string): HandTurnLimits {
  const raw = parseYaml(readFileSync(join(policiesDir(), POLICY_FILE), 'utf8'));
  const doc = withOpsValues(POLICY_FILE, raw, { stateRoot, readonly: true }) as Record<string, unknown> | null;
  const section = doc?.turn_limit as Record<string, unknown> | undefined;
  if (!section || typeof section !== 'object') throw new Error(`${POLICY_FILE}: missing turn_limit section`);
  return {
    maxTotalMs: requirePositiveMs(section.max_total_ms, 'max_total_ms'),
    noSignalMs: requirePositiveMs(section.no_signal_ms, 'no_signal_ms'),
    noProgressMs: requirePositiveMs(section.no_progress_ms, 'no_progress_ms'),
    gitMs: requirePositiveMs(section.git_ms, 'git_ms'),
    stopMs: requirePositiveMs(section.stop_ms, 'stop_ms'),
  };
}

const SECRET_BASENAME_RE = /^(?:\.env(?:\..+)?|.*\.secret|.*\.token|\.cell-env.*|.*\.pem|.*\.key|id_rsa|id_ed25519)$/i;
const SECRET_PART_RE = /credentials/i;

export function isSecretFilePath(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/');
  const base = parts[parts.length - 1] ?? '';
  if (SECRET_BASENAME_RE.test(base)) return true;
  return parts.some((part) => SECRET_PART_RE.test(part));
}

function runGit(cwd: string, args: readonly string[], timeout: number, env: Record<string, string> = {}): { ok: boolean; stdout: string } {
  try {
    const res = spawnSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    });
    return { ok: res.status === 0, stdout: res.stdout ?? '' };
  } catch {
    return { ok: false, stdout: '' };
  }
}

/** Changed and new files of the worktree `cwd` is in: its root and the paths from there. */
function dirtyFiles(cwd: string, gitMs: number): { root: string; paths: string[] } | null {
  const top = runGit(cwd, ['rev-parse', '--show-toplevel'], gitMs);
  if (!top.ok) return null;
  const root = top.stdout.trim();
  const status = runGit(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], gitMs);
  if (!status.ok) return null;
  const entries = status.stdout.split('\0').filter(Boolean);
  return { root, paths: entries.map((entry) => entry.slice(3)) };
}

/** Changed files of a worktree: path -> last write (null = the file is gone). */
type Dirty = { root: string; files: ReadonlyMap<string, number | null> };
const mtimeOf = (path: string): number | null => { try { return statSync(path).mtimeMs; } catch { return null; } };
/** When the change happened: the file's last write; for a file that is gone, the last change of the nearest folder that is left. */
function changedAt(root: string, rel: string): number | null {
  for (let path = join(root, rel); path.length >= root.length; path = dirname(path)) { const at = mtimeOf(path); if (at !== null) return at; }
  return null;
}
function readDirty(cwd: string, gitMs: number): Dirty | null {
  const dirty = dirtyFiles(cwd, gitMs);
  return dirty && { root: dirty.root, files: new Map(dirty.paths.map((rel) => [rel, mtimeOf(join(dirty.root, rel))])) };
}
/** Written, new, deleted, or no longer changed (committed). */
const changed = (a: Dirty['files'], b: Dirty['files']): string[] => [
  ...[...b].filter(([rel, at]) => !a.has(rel) || a.get(rel) !== at).map(([rel]) => rel), ...[...a.keys()].filter((rel) => !b.has(rel))];

const real = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };

const CUT_TURN_REFS = 'refs/elanous/cut-turn';

/** Save a copy of what changed during the turn as a commit under `refs/elanous/cut-turn`, only in the worktree made for this run
 *  (`ownFolder`). The branch, the index and the files stay exactly as they are, so it does no harm when somebody else worked there too:
 *  what they staged is still staged and on no branch. No secrets. Never throws or pushes. */
function saveTurnWork(cwd: string, ownFolder: string | undefined, before: Dirty | null, gitMs: number): KeptWork {
  const no = (why: string): KeptWork => ({ kept: false, why });
  if (!ownFolder) return no('not a folder made for this run');
  if (!before) return no('not a worktree, or its start could not be read');
  if (real(ownFolder) === null || real(ownFolder) !== real(before.root)) return no('the folder made for this run is not this worktree');
  let scratch: string | undefined;
  try {
    const dirty = readDirty(cwd, gitMs);
    if (!dirty) return no('the changes could not be read');
    const paths = changed(before.files, dirty.files).filter((rel) => dirty.files.has(rel) && !isSecretFilePath(rel));
    if (paths.length === 0) return no('nothing new');
    scratch = mkdtempSync(join(tmpdir(), 'cut-turn-'));
    const git = (...args: string[]) => runGit(dirty.root, args, gitMs, { GIT_INDEX_FILE: join(scratch!, 'index') });
    const head = git('rev-parse', 'HEAD');
    if (!head.ok || !git('read-tree', 'HEAD').ok) return no('git read-tree failed');
    if (!git('--literal-pathspecs', 'add', '-A', '--', ...paths).ok) return no('git add failed');
    const tree = git('write-tree');
    const commit = tree.ok ? git('commit-tree', tree.stdout.trim(), '-p', head.stdout.trim(), '-m', 'chore(hand): work of a turn that was cut') : tree;
    if (!commit.ok) return no('git commit-tree failed');
    const ref = `${CUT_TURN_REFS}/${commit.stdout.trim()}`;
    return git('update-ref', ref, commit.stdout.trim()).ok ? { kept: true, ref } : no('git update-ref failed');
  } catch (e) {
    return no(e instanceof Error ? e.message : String(e));
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function resolveClock(clock?: HandTurnClock, now?: () => Date | number): HandTurnClock {
  if (clock) return clock;
  if (!now) return systemHandTurnClock;
  return {
    now: () => {
      const value = now();
      return typeof value === 'number' ? value : value.getTime();
    },
    setTimeout: systemHandTurnClock.setTimeout,
    clearTimeout: systemHandTurnClock.clearTimeout,
  };
}

/** The one clock of a hand turn. One turn of an ACP body can be the whole job, so time alone does not end it: a turn is cut when it
 *  never shows a sign of work, when nothing new came for long with no tool running, or at the total limit (the caller's timeoutMs when
 *  given). Signs = output, a tool call, a changed file. Numbers: hand-mission-control.yaml turn_limit. */
export function startHandTurnClock(opts: HandTurnClockOpts): HandTurnClockHandle {
  const limits = loadHandTurnLimits(opts.stateRoot);
  const clock = resolveClock(opts.clock, opts.now);
  const before = opts.ownFolder || opts.watchFiles ? readDirty(opts.cwd, limits.gitMs) : null;
  let seen = before;
  const startedAt = clock.now();
  const maxDeadline = startedAt + (opts.timeoutMs ?? limits.maxTotalMs);
  const openTools = new Map<string, { tracked: boolean; alone: boolean }>();
  let active = false;
  let lastActivityAt = startedAt;
  let endReason: HandTurnEndReason = 'completed';
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const summary = (): HandTurnSummary => ({ heldMs: Math.max(0, clock.now() - startedAt), endReason });
  const stop = (): void => {
    stopped = true;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };
  const deadline = (): number => openTools.size > 0 ? maxDeadline
    : Math.min(maxDeadline, active ? lastActivityAt + limits.noProgressMs : startedAt + limits.noSignalMs);
  const schedule = (): void => {
    if (stopped) return;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = clock.setTimeout(onCheck, Math.max(0, deadline() - clock.now()));
  };
  const signal = (at = clock.now()): void => { active = true; lastActivityAt = at; };
  /** When a file last changed since the last look; null = none did. The look itself comes later than the change. */
  const filesChanged = (sinceMs: number): number | null => {
    if (opts.checkFileActivity) return opts.checkFileActivity(sinceMs) ? clock.now() : null;
    if (!seen) return null;                                        // a turn that only asks a question has no files of its own
    const current = readDirty(opts.cwd, limits.gitMs);
    const files = current ? changed(seen.files, current.files) : [];
    if (!current || files.length === 0) return null;
    seen = current;
    // A file may carry an older time than its change (unpacked, moved in): then only this look is known. A clock may run ahead: never past now.
    const times = files.map((rel) => changedAt(current.root, rel) ?? 0).filter((at) => at > sinceMs);
    return times.length ? Math.min(clock.now(), Math.max(...times)) : clock.now();
  };

  function onCheck(): void {
    if (stopped) return;
    const now = clock.now();
    if (now < deadline()) { schedule(); return; }
    const wrote = now < maxDeadline ? filesChanged(lastActivityAt) : null;
    if (wrote !== null) { signal(wrote); if (now < deadline()) { schedule(); return; } }
    endReason = now >= maxDeadline ? 'max_timeout' : active ? 'no_progress' : 'no_signal';
    stop();
    opts.onTimeout(endReason, summary());
  }

  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const keepWork = (): KeptWork => {
    if (stopTimer !== undefined) clock.clearTimeout(stopTimer);
    const kept = endReason === 'completed' ? { kept: false as const, why: 'the turn was not cut' } : saveTurnWork(opts.cwd, opts.ownFolder, before, limits.gitMs);
    if (endReason !== 'completed') debug.log('acp.hand-turn-clock', 'keep-work', { cwd: opts.cwd, endReason, ...kept }, kept.kept || kept.why === 'nothing new' ? undefined : { level: 'warn' });
    return kept;
  };

  schedule();
  return {
    recordActivity: () => signal(),
    toolStarted: (id, tracked = false) => { 
      signal();
      const known = openTools.get(id);
      const alone = known?.alone ?? openTools.size === 0;
      if (!known) for (const other of openTools.values()) other.alone = false;
      openTools.set(id, { tracked: tracked || known?.tracked === true, alone });
    },
    toolEnded: (id) => { signal(); if (openTools.delete(id)) schedule(); },
    untrackedToolOver: () => {
      signal();
      for (const [id, tool] of openTools) if (!tool.tracked && tool.alone) { openTools.delete(id); schedule(); }
    },
    complete: () => { stop(); return summary(); },
    cancel: stop,
    summary,
    keepWork,
    keepWorkOf: async (agent) => {
      if (endReason === 'completed') return;
      await agent.gone?.(limits.stopMs);
      keepWork();
    },
    stopped: async (stopping) => {
      let limit: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([stopping, new Promise<void>((resolve) => { limit = clock.setTimeout(resolve, limits.stopMs); })]); }
      finally { if (limit !== undefined) clock.clearTimeout(limit); }
    },
    onceStopped: (fn) => { stopTimer = clock.setTimeout(fn, limits.stopMs); },
  };
}

/** One ACP session/update as the clock reads it. A tool is running from its call until it is completed or failed; an update without a
 *  status says nothing about that (a title that comes late must not open a finished call again). */
export function noteAcpUpdate(clock: HandTurnClockHandle | undefined, update: { sessionUpdate?: unknown; toolCallId?: unknown; status?: unknown }): void {
  if (!clock) return;
  const { sessionUpdate: kind, toolCallId, status } = update;
  if (kind === 'agent_message_chunk' || kind === 'agent_message') clock.untrackedToolOver();
  else if (typeof toolCallId === 'string' && (status === 'completed' || status === 'failed')) clock.toolEnded(toolCallId);
  else if (typeof toolCallId === 'string' && (kind === 'tool_call' || status === 'pending' || status === 'in_progress')) clock.toolStarted(toolCallId, typeof status === 'string');
  else clock.recordActivity();
}
