// GOAL-TO-MAIN live doors. Each gate asks the door the hand uses: git merge-tree · the gate desk's cheap-check · the remote typecheck ·
// `eln land review-gate`. Nothing here merges. A shadow stops when every gate passed and starts no repair. A run gives the goal and its
// repairs to the fleet conductor's one placement door, which picks host and body, and waits for the landing the train or a person makes.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Database } from 'bun:sqlite';
import { parse } from 'yaml';
import { continueRefusal } from '../../agent-mission/mission-continue.js';
import { createMissionOutStore } from '../../agent-mission/mission-out.js';
import { hasGoalEvidence, type WrapPorts } from '../../worker/body-wrap.js';
import { runGraph } from '../../graph-runner/runner.js';
import type { GraphRunState } from '../../graph-runner/runner-types.js';
import { liveDeskStore, liveSubmitAsk, loadJobKinds } from '../../kit/gate-desk/live.js';
import { appendJsonl } from '../../kit/homeostasis/ledger.js';
import { spawnElanousBun } from '../../instance/spawn-elanous.js';
import type { Job } from '../../kit/gate-desk/index.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { elanGoalId } from '../../kit/fleet-conductor/external-goal.js';
import { endedRows, openEnded } from '../../kit/fleet-conductor/ended-batches.js';
import { readLedger, type BatchRow, type GoalStatus, type BatchState } from '../../kit/fleet-conductor/graph-nodes.js';
import type { FleetCollect } from '../../worker/fleet.js';
import { mainStatus } from '../train/main-status.js';
import { changeUrgent } from '../train/urgent.js';
import { completedFleetEventIds, readFleetTriggerEvents, type FleetGraphEvent } from './fleet-events.js';
import { policiesDir, withOpsValues } from '../../kit/ops-values/reader.js';
import { readOpenPrSnapshotFile, type SnapshotTarget } from '../../kit/gh-governor/open-pr-snapshot.js';
import { processBorn } from '../../kit/gate-desk/runner.js';
import { startWalks, takeRun, type StarterPorts } from './starter.js';
import { goalFlow, loadFlowPolicy, type CleanupReceipt, type CleanupResource, type FlowAnswer, type FlowPorts, type FlowRow, type FlowWork } from './index.js';
import { verifyContractProofs } from './proofs.js';
import { contractFromDocument } from '../../kit/goal-contract/index.js';
import { readLargeJson } from '../../kit/large-json.js';
import { defaultListLiveDirectories } from '../../disk-steward/steward.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

export const goalFlowLedger = (root: string): string => join(root, 'land-graph', 'goal-to-main.jsonl');
const rowsOf = (root: string): FlowRow[] => {
  const f = goalFlowLedger(root);
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as FlowRow]; } catch { return []; } }) : [];
};
export interface GoalFlowAsk {
  readonly pr?: number;
  /** The goal text for the fleet; its first line names the cell. */
  readonly goal?: string;
  /** Optional mission id of the body that implemented this PR, for same-session repair (#50473). */
  readonly missionId?: string;
  /** The part of the system that starts this walk; a typed command names nobody and is a person. */
  readonly startedBy?: string;
  /** Wait for the landing and for main, instead of stopping when every gate passed. */
  readonly wait?: boolean;
  /** Replay a past judgment: this head against this main. The desk and the review door serve only an open PR, so a replay takes the
   *  cheap-check's printed row from outside (`checks`) and does not judge review. */
  readonly replay?: { readonly head: string; readonly main: string; readonly checks: CheapRow };
}
export interface CheapRow { readonly head: string; readonly main: string; readonly failures: readonly string[] }
/** Did the system merge this PR? Its landings are counted under the merge lock, a fleet PR on the fleet's own count; every other landing is a hand's.
 *  GOAL-WALK-NAMES-WHO-LANDED: 12-25 #56575 and #56763 rode on the fleet's count and were written down as «landed by the hand line». */
function systemLanded(root: string, pr: number): boolean {
  return ['system-landings.json', 'fleet-landings.json'].some(name => { try { return (JSON.parse(readFileSync(join(root, 'land-graph', name), 'utf8')) as { prs?: unknown[] }).prs?.includes(pr) === true; } catch { return false; } });
}
const red = (code: string, why: string): FlowAnswer => ({ ok: false, code, why });

/** The code of a red cheap-check, from the names it printed. */
export function checkCode(failures: readonly string[]): string {
  if (failures.includes('merge conflict')) return 'conflict';
  return failures.length && failures.every(f => /ratchet|isolation/i.test(f)) ? 'ratchet' : 'new-failure';
}

const checksAnswer = (failures: readonly string[], from: string): FlowAnswer => failures.length ? red(checkCode(failures), failures.join(' · ').slice(0, 600)) : { ok: true, evidence: from };
/** The desk's answer for one job. A job the desk ended without a measurement is not asked again in silence: the reason comes out. */
export function deskAnswer(job: Pick<Job, 'key' | 'status' | 'host' | 'result' | 'cancellation'>): FlowAnswer {
  if (job.status === 'queued' || job.status === 'running') return red('pending', `${job.key} ${job.status}`);
  if (job.cancellation?.why?.startsWith('pr-closed')) return red('pr-closed', job.cancellation.why);
  if (job.status !== 'done') return red('no-host', `${job.key} ${job.status}: ${job.cancellation?.why ?? job.result?.outTail?.slice(-200) ?? ''}`);
  if (job.result?.rc === 0) return checksAnswer([], `${job.key} on ${job.host}`);
  const failures = (job.result?.outTail ?? '').split('\n').filter(Boolean);
  return failures.length ? checksAnswer(failures, '') : red('new-failure', `${job.key} is red without a name`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keepReceipt = (code: string, why: string): { code: string; why: string } =>
  ({ code, why: `Not removed: ${why}; recheck the conductor and resource ownership before cleanup.` });

type GoalCleanupContext =
  | { readonly ok: false; readonly cause: { readonly code: string; readonly why: string } }
  | { readonly ok: true; readonly goalId: string; readonly goal: Record<string, unknown> };

function readGoalCleanupContext(root: string, work: FlowWork): GoalCleanupContext {
  let data: unknown;
  try { data = readLargeJson<unknown>(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json')); }
  catch (error) {
    return { ok: false, cause: (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? keepReceipt('ownership-unavailable', 'the conductor ledger is absent')
      : keepReceipt('ledger-unavailable', 'the conductor ledger could not be read or parsed') };
  }
  if (!isRecord(data) || !isRecord(data.goals) || !isRecord(data.batches))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the conductor ledger has an invalid shape') };
  const matches = Object.entries(data.goals).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]) && entry[1].pr === work.pr);
  if (matches.length > 1) return { ok: false, cause: keepReceipt('ownership-ambiguous', 'multiple conductor goals name this PR') };
  const match = matches[0];
  if (!match) return { ok: false, cause: keepReceipt('ownership-unavailable', 'no conductor goal names this PR') };
  const [entryId, goal] = match;
  const goalId = typeof goal.id === 'string' && goal.id.trim() ? goal.id.trim() : entryId;
  const goalStatuses: readonly GoalStatus[] = ['routed', 'written', 'verified', 'placed', 'autopsy', 'ship', 'card', 'carded', 'done', 'failed'];
  const batchStates: readonly BatchState[] = ['placed', 'refused', 'harvested', 'unreadable', 'lost'];
  if (typeof goal.status !== 'string' || !goalStatuses.includes(goal.status as GoalStatus))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the goal status is missing or invalid') };
  if (typeof goal.batch !== 'string' || !goal.batch.trim())
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the goal batch reference is missing or invalid') };
  const batch = openEnded(join(root, 'loop-agents', 'fleet-conductor'), data.batches)[goal.batch];
  if (!isRecord(batch)) return { ok: false, cause: keepReceipt('ledger-unavailable', 'the referenced batch is missing or invalid') };
  if (typeof batch.state !== 'string' || !batchStates.includes(batch.state as BatchState))
    return { ok: false, cause: keepReceipt('ledger-unavailable', 'the batch state is missing or invalid') };
  const batchState = batch.state === 'lost' || batch.state === 'unreadable' ? batch.state : undefined;
  if (goal.status === 'placed' && batchState)
    return { ok: false, cause: keepReceipt('body-active+host-unavailable', `the conductor still reports a placed body and last marked the batch ${batchState}`) };
  if (goal.status === 'placed') return { ok: false, cause: keepReceipt('body-active', 'the conductor still reports a placed body') };
  if (batchState) return { ok: false, cause: keepReceipt('host-unavailable', `the conductor last marked the batch ${batchState}`) };
  return { ok: true, goalId, goal };
}

/** A conservative read of the conductor snapshot; it never grants authority to delete. */
export function cleanupCause(root: string, work: FlowWork): { code: string; why: string } {
  const ctx = readGoalCleanupContext(root, work);
  return ctx.ok ? keepReceipt('ownership-unavailable', 'the conductor does not provide verified ownership and safe cleanup evidence for each resource') : ctx.cause;
}

type FolderStatus =
  | { readonly ok: true; readonly dirty: readonly string[]; readonly ignored: readonly string[] }
  | { readonly ok: false; readonly cause: { readonly code: string; readonly why: string } };

const rebuildableIgnoredPathParts = (repo: string): readonly string[] => {
  const source = readFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), 'utf8');
  const data: unknown = parse(source);
  if (!isRecord(data) || !isRecord(data.cleanup)) throw new Error('rebuildable ignored path policy is unreadable');
  const parts: unknown = data.cleanup.rebuildable_ignored_path_parts;
  if (!Array.isArray(parts) || !parts.length || parts.some(part => typeof part !== 'string' || !part || part.split('/').some((p: string) => !p || p === '.' || p === '..') || part.includes('\\'))) throw new Error('rebuildable ignored path policy is unreadable');
  return parts as string[];
};

/** Every read and the removal end after two minutes and start no hook. An end by the clock throws, and what throws keeps the folder. */
const CLEAN_MS = 120_000; // not-policy: a safety end; more time never lets a folder go
const cleanGit = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
  { cwd, encoding: 'utf8', timeout: CLEAN_MS, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder + sep);

export interface CleanupDeps {
  /** Refs that hold main as it is on GitHub. */ readonly mains?: readonly string[];
  /** Folders where a process works now; undefined = this could not be read. */ readonly liveFolders?: () => readonly string[] | undefined;
  readonly clock?: () => number;
}

/** The folders of the processes that live now. Linux tells it in /proc; a Mac needs the reader of the disk steward. A process of another person
 *  cannot be read and does not count. */
function liveFolders(): readonly string[] | undefined {
  if (process.platform !== 'linux') { const seen = defaultListLiveDirectories(); return seen.ok ? seen.value : undefined; }
  try { return readdirSync('/proc').filter(x => /^\d+$/.test(x)).flatMap(pid => { try { return [readlinkSync(`/proc/${pid}/cwd`)]; } catch { return []; } }); }
  catch { return undefined; }
}

/** Landed or closed, by the conductor's own list or by the squash commit on main. A goal is «done» as soon as its PR opens, so its status alone says nothing. */
function prEnded(root: string, repo: string, pr: number, mains: readonly string[]): boolean {
  try {
    const row = readLargeJson<Record<string, { state?: string }>>(join(root, 'loop-agents', 'fleet-conductor', 'pr-terminal.json'))[String(pr)];
    if (row?.state === 'MERGED' || row?.state === 'CLOSED') return true;
  } catch { /* the list is optional; main answers below */ }
  return mains.some(ref => {
    try { return cleanGit(repo, ['log', '--first-parent', '-n', '400', '--format=%s', ref, '--']).split('\n').some(l => l.endsWith(`(#${pr})`)); } catch { return false; }
  });
}

/** The commit that would be lost with the folder, or undefined when GitHub or refs/op-keep/ holds it. */
function loneCommit(repo: string, folder: string, landed: string, mains: readonly string[]): string | undefined {
  const head = cleanGit(folder, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const holds = (ref: string): boolean => { try { cleanGit(repo, ['merge-base', '--is-ancestor', head, ref]); return true; } catch { return false; } };
  // The head of a pull request stays on GitHub as refs/pull/<n>/head, and with it every commit before it.
  if (head === landed || holds(landed) || mains.some(holds)) return undefined;
  const refs = cleanGit(repo, ['for-each-ref', '--contains', head, '--format=%(objectname) %(refname)', 'refs/op-keep/', 'refs/remotes/origin/']).split('\n').filter(Boolean);
  if (refs.some(r => r.includes(' refs/op-keep/'))) return undefined;
  // A branch that is only remembered here may be gone from GitHub: ask GitHub itself.
  const known = new Set(refs.map(r => r.slice(0, 40)));
  if (known.size && cleanGit(repo, ['ls-remote', '--heads', 'origin']).split('\n').some(l => known.has(l.slice(0, 40)))) return undefined;
  return head;
}

/** Key and login files below a rebuildable folder. The names are those that never leave a server in a copy (spot-checkpoint.yaml). A package under
 *  node_modules brings files with such names itself, so only its cache is looked through; a link is removed without what it points to. */
function secretFiles(folder: string, ignored: readonly string[], clock: () => number): string[] {
  const never = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(runtimeRoot())).capsule.neverCopy.map(g => new Bun.Glob(g.toLowerCase()));
  const until = clock() + CLEAN_MS, found: string[] = [];
  const look = (path: string): void => {
    if (clock() > until) throw new Error('looking for key files took too long');
    const name = relative(folder, path).split(sep).join('/');
    if (never.some(g => g.match(name.toLowerCase()) || g.match(name.toLowerCase() + '/x'))) { found.push(name); return; }
    if (!lstatSync(path).isDirectory()) return;
    const packages = name.split('/').at(-1) === 'node_modules';
    for (const child of readdirSync(path)) if (!packages || child === '.cache') look(join(path, child));
  };
  for (const path of ignored) look(join(folder, path));
  return found;
}

const folderStatus = (folder: string): FolderStatus => {
  try {
    const output = cleanGit(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']);
    const records = output.split('\0').filter(Boolean);
    const ignored: string[] = [];
    const dirty: string[] = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      const code = record.slice(0, 2), path = record.slice(3).replace(/\/$/, '');
      if (code === '!!') ignored.push(path);
      else {
        dirty.push(path);
        if (code.includes('R') || code.includes('C')) { const original = records[++i]; if (original) dirty.push(original); }
      }
    }
    return { ok: true, dirty, ignored };
  } catch {
    return { ok: false, cause: keepReceipt('git-status-unreadable', 'the ended work folder status could not be read') };
  }
};

const worktreeFolder = (repo: string, recorded: unknown): string | undefined => {
  if (typeof recorded !== 'string' || !recorded.trim()) return undefined;
  const recordedPath = resolve(repo, recorded);
  let folder: string;
  try {
    if (!lstatSync(recordedPath).isDirectory()) return undefined;
    folder = realpathSync(recordedPath);
    if (folder === realpathSync(repo)) return undefined;
  } catch { return undefined; }
  const output = cleanGit(repo, ['worktree', 'list', '--porcelain', '-z']);
  const paths = output.split('\0').filter(record => record.startsWith('worktree ')).map(record => resolve(record.slice(9)));
  return paths.includes(folder) ? folder : undefined;
};

const pathParts = (path: string): string[] => String(path).replace(/\\/g, '/').split('/').filter(Boolean);
const pathMatchesPolicy = (path: string, policyPart: string): boolean => {
  const actual = pathParts(path), expected = pathParts(policyPart);
  if (!expected.length || expected.length > actual.length) return false;
  return actual.some((_, index) => expected.every((part, offset) => actual[index + offset] === part));
};

const folderReceipt = (paths: readonly string[]): { code: string; why: string; paths: readonly string[]; count?: number } => ({
  code: 'folder-holds-files',
  why: 'files that are not safely rebuildable remain in the ended work folder',
  paths: paths.slice(0, 20),
  ...(paths.length > 20 ? { count: paths.length } : {}),
});

const inspectAndRemoveFolder = (repo: string, folder: string, policy: readonly string[], landed: string, deps: Required<CleanupDeps>): CleanupReceipt => {
  let hasIgnored = false;
  const inspect = (): CleanupReceipt | undefined => {
    const live = deps.liveFolders();
    if (!live) return { outcome: 'retained', ...keepReceipt('process-unknown', 'the folders of the living processes could not be read') };
    if (live.some(path => within(path, folder))) return { outcome: 'retained', ...keepReceipt('process-inside', 'a living process works inside the ended work folder') };
    const status = folderStatus(folder);
    if (!status.ok) return { outcome: 'retained', ...status.cause };
    hasIgnored = status.ok && status.ignored.length > 0;
    if (status.dirty.length) return { outcome: 'retained', ...folderReceipt(status.dirty) };
    const unsafe = status.ignored.filter(path => !policy.some(part => pathMatchesPolicy(path, part)));
    if (unsafe.length) return { outcome: 'retained', ...folderReceipt(unsafe) };
    let secret: string[];
    try { secret = secretFiles(folder, status.ignored, deps.clock); }
    catch { return { outcome: 'retained', ...keepReceipt('folder-unreadable', 'the ignored files could not be looked through for keys') }; }
    if (secret.length) return { outcome: 'retained', ...folderReceipt(secret) };
    let lone: string | undefined;
    try { lone = loneCommit(repo, folder, landed, deps.mains); }
    catch { return { outcome: 'retained', ...keepReceipt('commit-unreadable', 'it could not be read whether its last commit is kept elsewhere') }; }
    if (lone) return { outcome: 'retained', ...keepReceipt('commit-only-here', `commit ${lone} exists only in the ended work folder`) };
    return undefined;
  };
  const first = inspect();
  if (first) return first;
  const second = inspect();
  if (second) return second;
  try {
    cleanGit(repo, ['worktree', 'remove', ...(hasIgnored ? ['--force'] : []), folder]);
    if (existsSync(folder)) return { outcome: 'retained', ...keepReceipt('worktree-remove-failed', 'the ended work folder is still there after its removal') };
    return { outcome: 'cleaned', code: 'folder-removed', why: 'the ended work folder contained only rebuildable ignored files' };
  } catch {
    return { outcome: 'retained', ...keepReceipt('worktree-remove-failed', 'git refused to remove the ended work folder') };
  }
};

/** A folder is removed only when its goal and PR ended, no process works in it, its last commit is kept elsewhere, and two reads found only
 *  files that a build makes again and no key among them. Whatever cannot be read, or takes too long, keeps the folder. */
export function cleanupResource(root: string, repo: string, work: FlowWork, resource: CleanupResource, deps: CleanupDeps = {}): CleanupReceipt {
  if (resource !== 'folder') return { outcome: 'retained', ...cleanupCause(root, work) };
  const context = readGoalCleanupContext(root, work);
  if (!context.ok) return { outcome: 'retained', ...context.cause };
  // Only an ended goal gives its folder back: its body is finished and its PR landed or was closed. Any other state keeps the folder.
  const mains = deps.mains ?? ['refs/remotes/origin/main'], status = String(context.goal.status);
  if (status !== 'done' && status !== 'failed') return { outcome: 'retained', ...keepReceipt('goal-not-ended', `the conductor still calls the goal «${status}»`) };
  if (!prEnded(root, repo, work.pr, mains)) return { outcome: 'retained', ...keepReceipt('pr-not-ended', `#${work.pr} neither landed nor was closed`) };
  let folder: string | undefined, policy: readonly string[];
  try {
    folder = worktreeFolder(repo, context.goal.worktree);
    policy = rebuildableIgnoredPathParts(repo);
  } catch {
    return { outcome: 'retained', ...keepReceipt('worktree-unavailable', 'the ended work folder or cleaner policy could not be read') };
  }
  if (!folder || resolve(folder) === resolve(repo)) return { outcome: 'retained', ...keepReceipt('folder-not-owned', 'the ended work folder is not uniquely known') };
  try { lstatSync(folder); } catch { return { outcome: 'retained', ...keepReceipt('worktree-unavailable', 'the ended work folder is absent') }; }
  return inspectAndRemoveFolder(repo, folder, policy, work.head, { mains, liveFolders: deps.liveFolders ?? liveFolders, clock: deps.clock ?? Date.now });
}

export interface LiveFlowDeps {
  readonly spawnElanous?: typeof spawnElanousBun;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** External command transport; defaults to spawning the real process. */
  readonly exec?: (argv: string[], cwd: string) => Promise<{ rc: number; out: string; err: string }>;
  readonly proofs?: FlowPorts['proofs'];
  readonly replanDraft?: FlowPorts['replanDraft'];
  readonly secondLook?: FlowPorts['secondLook'];
  readonly writeContract?: FlowPorts['writeContract'];
  /** Fleet boundary for an isolated execution universe. */
  readonly fleet?: Pick<ReturnType<typeof liveRepairConductorFleet>, 'spawn' | 'collect' | 'stop'>
    & Partial<Pick<ReturnType<typeof liveRepairConductorFleet>, 'goalIdFor'>>;
}

export function liveFlowPorts(root: string, repo: string, ask: GoalFlowAsk, run: string, deps: LiveFlowDeps = {}): FlowPorts {
  const runElanous = deps.spawnElanous ?? spawnElanousBun;
  const now = deps.now ?? Date.now, sleep = deps.sleep ?? Bun.sleep;
  const read = async (p: { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number> }) => {
    const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { rc, out: out.trim(), err: err.trim() };
  };
  const exec = async (argv: string[]): Promise<{ rc: number; out: string; err: string }> => {
    if (deps.exec) return deps.exec(argv, repo);
    return read(Bun.spawn(argv, { cwd: repo, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' }));
  };
  const must = async (argv: string[]) => { const r = await exec(argv); if (r.rc) throw new Error(`${argv.slice(0, 3).join(' ')}: ${(r.err || r.out).slice(-300)}`); return r.out; };
  const ref = `refs/elanous/goal-flow/${run}`, fleet = deps.fleet ?? liveRepairConductorFleet(root);
  let worker: string | undefined, currentMissionId = ask.missionId, wrappedPr: number | undefined, wrappedAlready: { readonly code: string; readonly why: string; readonly already: true } | undefined, lastWorkResult: FleetCollect['result'] = null;
  const mainNow = async () => { if (ask.replay) return ask.replay.main; await must(['git', 'fetch', '-q', '--refmap=', 'origin', `+refs/heads/main:${ref}/main`]); return must(['git', 'rev-parse', `${ref}/main`]); };
  let receiptAsked: string | undefined;   // the head whose boarding receipt was asked for; the desk answers from one that is there
  const askReceipt = (pr: number, head: string, why: string) => {
    if (receiptAsked === head) return;
    liveSubmitAsk(liveDeskStore(root), loadJobKinds(), root, { kind: 'pregate-light', by: 'goal-to-main', params: { pr: String(pr), head, why } }, Date.now());
    receiptAsked = head;
  };
  /** The one refusal of the landing door that only a changed PR ends. Unread = none: the door asks again itself before it lands. */
  const landingRefuses = async (pr: number, head: string): Promise<string | undefined> => {
    try { const { livePaths, systemTakes } = await import('../train/live.js'), why = systemTakes({ ...livePaths(), stateRoot: root, repo }, pr, head); return why.startsWith('proof only:') ? why : undefined; } catch { return undefined; }
  };
  /** The squash commit of this PR on main. */
  const landing = async (pr: number) => (await must(['git', 'log', '--first-parent', '-n', '400', '--format=%H %s', await mainNow()])).split('\n').find(l => l.endsWith(`(#${pr})`))?.slice(0, 40);
  let desk: string | undefined;   // the job this walk waits for
  let repairWorker: string | undefined, repairAsked: number | undefined;   // the fleet's goal of the repair this walk asked for, and since when
  let toSystem: string | undefined;   // the head given to the system's own landing
  const gates: Record<string, (w: FlowWork) => Promise<FlowAnswer>> = {
    'merge-state': async ({ pr, head }) => {
      const main = await mainNow();
      await must(['git', 'fetch', '-q', '--refmap=', 'origin', `+${ask.replay ? head : `refs/pull/${pr}/head`}:${ref}/head`]);
      if (!ask.replay && mainStatus(root, new Date(), main).checkStatus === 'red') return red('main-red', `main ${main.slice(0, 12)} is red`);
      const merged = await exec(['git', 'merge-tree', '--write-tree', '--name-only', main, head]);
      if (merged.rc > 1) throw new Error(merged.err.slice(-300));
      return merged.rc ? red('conflict', merged.out.split('\n\n')[0]!.split('\n').slice(1).join(', ')) : { ok: true, evidence: `merges with ${main.slice(0, 12)}` };
    },
    // One job per head and main: the train asking later gets the same receipt.
    checks: async ({ pr, head }) => {
      if (ask.replay) return checksAnswer(ask.replay.checks.failures, 'the given cheap-check row');
      const store = liveDeskStore(root), asked = desk && store.read(desk);
      if (asked && asked.params.head === head) {
        const a = deskAnswer(asked);
        if (a.ok || a.code !== 'pending') desk = undefined;   // a job that ended unmeasured is asked again on the next read
        return a;
      }
      const params = { pr: String(pr), head, main: await mainNow(), protocol: 'preland-importers-v1' };
      const { answered, submitted } = liveSubmitAsk(store, loadJobKinds(), root, { kind: 'cheap-check', by: 'goal-to-main', params }, Date.now());
      const job = answered?.job ?? submitted!.job;
      desk = job.key;
      return deskAnswer(job);
    },
    types: async ({ pr, head }) => {
      const main = await mainNow(), r = await exec(['bun', join(runtimeRoot(), 'src/land-graph/land-checks-remote.ts'), 'tsc', String(pr), head, main, '--repo', repo, '--json']);
      if (/^TSC_PREFLIGHT result=passed/m.test(r.out)) return { ok: true, evidence: r.out.split('\n').at(-1)! };
      const row = JSON.parse(r.out.split('\n').at(-1) || 'null') as { status: string; host: string; errors: string[]; tried: { host: string; why?: string }[] } | null;
      if (row?.status === 'passed') return { ok: true, evidence: `types pass on ${row.host}` };
      if (row?.status === 'failed' || row?.status === 'conflict') return red(row.status === 'failed' ? 'type-error' : 'conflict', row.errors.slice(0, 5).join(' · '));
      return red('no-host', row?.tried.map(t => `${t.host}: ${t.why ?? ''}`).join(' · ') || r.err.slice(-300));
    },
    review: async ({ pr, head }) => {
      if (ask.replay) return { ok: true, evidence: 'not judged in a replay' };
      const r = await read(runElanous(['land', 'review-gate', String(pr), '--json'], { cwd: repo, stateDir: root, stdin: 'ignore' } as never));
      const row = JSON.parse(r.out.split('\n').at(-1) || 'null') as { head: string; admit: boolean; cls?: string; via?: string; why: string } | null;
      if (!row || row.head !== head) return red('pending', row ? 'the review door reads another head' : r.err.slice(-300));
      if (row.admit) {
        // GOAL-WALK-HEARS-THE-LANDING: #56806 passed every gate, the train took it off its line («proof only»), and the walk waited for a landing that could not come.
        // #56738 got a new head from a repair, and nobody asked for the receipt that the train boards on.
        const refusal = await landingRefuses(pr, head);
        if (refusal) return red('proof-only', refusal);
        askReceipt(pr, head, 'the walk passed its gates');
        return { ok: true, evidence: `${row.via}: ${row.why}` };
      }
      if (row.cls === 'held') askReceipt(pr, head, 'held: whoever reads it needs the result'); // HELD-PR-IS-CHECKED-TOO: the hold stops the landing only
      return red(row.cls === 'held' ? 'paused' : row.cls === 'review-required' ? 'pending' : 'review-fail', row.why);
    },
  };
  const spawnRequest = { target: 'child-harness' as const, owner: 'goal-to-main', goal: ask.goal, params: { elan: 'goal-to-main' } };
  const requestedGoalId = ask.goal
    ? fleet.goalIdFor?.(spawnRequest) ?? elanGoalId(String(spawnRequest.params.elan), (spawnRequest.goal ?? '').split('\n')[0]!.slice(0, 40))
    : (ask.pr ? `pr-${ask.pr}` : '');
  let activeGoalId = [...rowsOf(root)].reverse().find(r => r.node === 'worker-spawn' && r.requestGoal === requestedGoalId && r.goal)?.goal ?? requestedGoalId;
  const seenFleetEvents = completedFleetEventIds(rowsOf(root), activeGoalId);
  const resolveWorker = (goal = activeGoalId, restartSettled = false): string | undefined => {
    if (worker) return worker;
    const row = goal ? readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).goals[goal] : undefined;
    // A new request must let the conductor decide how to restart a settled goal; event cleanup still needs the old worker.
    if (restartSettled && row && ['done', 'failed', 'card', 'carded'].includes(row.status)) return undefined;
    const rows = rowsOf(root);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if (goal && r.goal !== goal) continue;
      if ((r.node === 'pick-body' || r.node === 'harvest-cleanup') && r.outcome === 'ok') break;
      if (r.worker) { worker = r.worker; return worker; }
    }
    if (goal) {
      if (row) {
        const attempt = (row as { previousRepairs?: unknown[] }).previousRepairs?.length;
        worker = `conductor:${goal}${attempt ? `@${attempt}` : ''}`;
        return worker;
      }
    }
    return undefined;
  };
  const ports: FlowPorts = {
    get goalId() { return activeGoalId; },
    ...(!ask.pr && ask.goal ? {
      wrap: {
        acts: ['retry'],
        now: Date.now,
        record: () => {},
        repair: async () => null,
        step: async name => {
          const eventWaiting = () => {
            if (!activeGoalId) return false;
            const pending = readFleetTriggerEvents(root, activeGoalId, seenFleetEvents);
            return pending.events.length > 0 || pending.errors.length > 0;
          };
          if (eventWaiting()) return 'fleet event awaiting goal graph';
          if (name === 'pick') return hasGoalEvidence({ id: 'goal', goal: ask.goal! }) ? null : 'evidence missing for goal';
          if (name === 'place') {
            if (resolveWorker(activeGoalId, true)) return null;
            const r = await fleet.spawn(spawnRequest);
            if (!r.ok) return r.refused;
            worker = r.workerId;
            activeGoalId = /^conductor:([^@#]+)/.exec(worker)?.[1] ?? activeGoalId;
            appendJsonl(goalFlowLedger(root), { run, node: 'worker-spawn', outcome: 'ok', at: new Date().toISOString(), sec: 0, requestGoal: requestedGoalId, goal: activeGoalId, worker });
            return null;
          }
          if (name === 'prepare') {
            if (!worker) return 'prepare: no worker placed';
            const g = goalRow(root, worker);
            if (g?.status === 'failed') return g.why || 'prepare: goal failed';
            const wt = await exec(['git', 'rev-parse', '--is-inside-work-tree']);
            return wt.rc === 0 && wt.out === 'true' ? null : `must be run in a work tree: ${wt.err || wt.out}`;
          }
          if (name === 'author') return null;
          if (name === 'start') {
            if (!worker) return 'start: no worker placed';
            const c = await fleet.collect(worker);
            if ('refused' in c) return c.refused;
            if (c.final && !c.result?.ok) return c.result?.summary || 'start: worker failed';
            return null;
          }
          if (name === 'work') {
            if (wrappedPr || wrappedAlready) return null;
            const started = now(), wallMs = loadFlowPolicy().wallMs.implement;
            while (true) {
              if (eventWaiting()) return 'fleet event awaiting goal graph';
              const c = await fleet.collect(worker!);
              if ('refused' in c) return c.refused;
              if (c.final) {
                lastWorkResult = c.result;
                currentMissionId ??= goalMissionId(root, worker!);
                const out = implementOutcome(c.result!, goalClass(root, worker!));
                if (typeof out === 'number') { wrappedPr = out; return null; }
                if (out.already) { wrappedAlready = { ...out, already: true }; return null; }
                return `${out.code}: ${out.why}`;
              }
              if (now() - started + 30_000 > wallMs) return 'turn timeout: the goal has no PR yet';
              // Poll fleet.collect on the 30s cadence until the worker finishes implementing or wallMs expires.
              await sleep(30_000);
            }
          }
          if (wrappedAlready) return null;
          if (name === 'check') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'check: no PR produced by work';
            return lastWorkResult && !lastWorkResult.ok ? lastWorkResult.summary || 'check: work result was not ok' : null;
          }
          if (name === 'commit') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'no new commit: no PR produced';
            const ls = await exec(['git', 'ls-remote', 'origin', `refs/pull/${wrappedPr}/head`]);
            const head = ls.rc === 0 ? ls.out.split('\t')[0]?.trim() ?? '' : '';
            if (!/^[a-f0-9]{40}$/i.test(head)) return `no new commit: PR #${wrappedPr} head missing on origin`;
            const main = await mainNow().catch(() => '');
            return main && head === main ? `no new commit: PR #${wrappedPr} head matches main` : null;
          }
          if (name === 'push') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'push failed: no PR produced';
            const fetched = await exec(['git', 'fetch', '-q', '--refmap=', 'origin', `+refs/pull/${wrappedPr}/head:${ref}/wrap-head`]);
            if (fetched.rc !== 0) return `push failed: ${(fetched.err || fetched.out || 'could not fetch PR head').slice(-200)}`;
            const main = await mainNow().catch(() => '');
            if (main) {
              const ahead = await exec(['git', 'rev-list', '--count', `${ref}/main..${ref}/wrap-head`]);
              if (ahead.rc !== 0 || Number(ahead.out) < 1) return 'no new commit: PR branch has 0 commits ahead of main';
            }
            return null;
          }
          if (name === 'pr') {
            if (!wrappedPr || !(wrappedPr > 0)) return 'pr-missing: no PR produced';
            const ls = await exec(['git', 'ls-remote', 'origin', `refs/pull/${wrappedPr}/head`]);
            const head = ls.rc === 0 ? ls.out.split('\t')[0]?.trim() ?? '' : '';
            return /^[a-f0-9]{40}$/i.test(head) ? null : `pr-missing: PR #${wrappedPr} not found on origin`;
          }
          return `unknown wrap step: ${name}`;
        },
      } satisfies WrapPorts,
    } : {}),
    implemented: async () => {
      if (ask.pr) return ask.pr;
      if (wrappedAlready) return wrappedAlready;
      if (wrappedPr) return wrappedPr;
      let w = resolveWorker(activeGoalId, true);
      if (!w) {
        const r = await fleet.spawn(spawnRequest);
        if (!r.ok) { if (r.refused.startsWith('busy')) return undefined; return { code: 'no-host', why: r.refused }; }
        worker = w = r.workerId;
        const spawnedGoal = /^conductor:([^@#]+)/.exec(w)?.[1];
        if (spawnedGoal) activeGoalId = spawnedGoal;
        appendJsonl(goalFlowLedger(root), { run, node: 'worker-spawn', outcome: 'ok', at: new Date().toISOString(), sec: 0, requestGoal: requestedGoalId, goal: activeGoalId, worker: w });
      }
      const ans = implementedAnswer(root, w, await fleet.collect(w));
      if (typeof ans === 'number') currentMissionId ??= goalMissionId(root, w);
      return ans;
    },
    headOf: async pr => ask.replay?.head ?? (await must(['git', 'ls-remote', 'origin', `refs/pull/${pr}/head`])).split('\t')[0]!,
    // GOAL-WALK-SEES-ITS-PR-LAND: #56768 landed while its walk still waited for a check. The check was cancelled as «pr-closed», and a finished goal went to a person.
    gate: async (name, work) => {
      const answer = await gates[name]!(work), at = !answer.ok && answer.code === 'pr-closed' ? await landing(work.pr) : undefined;
      return at ? { ok: true, landed: true, evidence: at, ...(systemLanded(root, work.pr) ? {} : { hand: 'landed by the hand line' }) } : answer;
    },
    repairSameSession: async ({ pr, head }, r) => {
      if (!currentMissionId && worker) currentMissionId = goalMissionId(root, worker);
      if (!currentMissionId) return { ok: false, refused: 'continue-not-found: no missionId for this goal' };
      const store = createMissionOutStore(root), refused = continueRefusal(id => store.read(id), currentMissionId);
      if (refused) return { ok: false, refused };
      const { landRepairAsk } = await import('../../kit/elan-organ/form-source.js');
      const promptFile = join(root, 'land-graph', `repair-${pr}-${Date.now()}.md`);
      mkdirSync(dirname(promptFile), { recursive: true });
      writeFileSync(promptFile, landRepairAsk(pr, head, r.code, r.why));
      const res = await read(runElanous(['mission', 'continue', currentMissionId, '--prompt-file', promptFile, '--output-format', 'json'], { cwd: repo, stateDir: root, stdin: 'ignore' } as never));
      try {
        const parsed = JSON.parse(res.out.split('\n').at(-1) || '{}') as { missionId?: string; reason?: string };
        if (res.rc === 0 && parsed.missionId) { currentMissionId = parsed.missionId; return { ok: true, via: 'same-session', id: parsed.missionId }; }
        return { ok: false, refused: parsed.reason ?? (res.err || res.out || 'continue-refused') };
      } catch { return { ok: false, refused: res.err || res.out || 'continue-refused' }; }
    },
    // The conductor owns one repair per PR and head; `busy` = another repair still holds this PR.
    repair: async ({ pr, head }, r) => {
      const { landRepairAsk } = await import('../../kit/elan-organ/form-source.js');
      const s = await fleet.spawn({ target: 'child-harness', owner: 'goal-to-main', goal: landRepairAsk(pr, head, r.code, r.why), params: { elan: 'goal-to-main' } });
      if (s.ok) { repairWorker = s.workerId; repairAsked ??= now(); }
      return s.ok ? null : s.refused;
    },
    repairBegan: async () => (repairWorker ? repairWaits(root, repairWorker, repairAsked ?? 0) : null),
    seats: async () => { /* the limit is in the ledger row: the guardian reads demand from the desk's own queue */ },
    landed: async ({ pr, head }) => {
      if (!ask.wait) return { ok: true, landed: false, evidence: 'every gate passed; nothing was merged' };
      const at = await landing(pr);
      // GOAL-WALK-LANDS-BY-THE-SYSTEM: #56595 passed every gate, but its number was outside the share, so it stood 109 minutes in the
      // hand line. A head that a walk brought this far is the system's. Holds, protected paths and the merge guard are asked as for any other.
      if (!at && toSystem !== head) { changeUrgent(root, { pr, head, by: 'goal-to-main', why: 'every gate of its walk passed', at: now() }); toSystem = head; }
      if (at && !systemLanded(root, pr)) await sleep(10_000); // not-policy: main shows the merge a second before the count is written
      return at ? { ok: true, landed: true, evidence: at, ...(systemLanded(root, pr) ? {} : { hand: 'landed by the hand line' }) } : red('pending', 'every gate passed; waiting for the landing');
    },
    // Green counts only when main was measured at this landing or after it.
    confirm: async ({ pr }) => {
      const at = await landing(pr), { row, checkStatus: status } = mainStatus(root, new Date(), await mainNow());
      if (!at || !row?.head) return red('pending', 'main is not measured yet');
      const covers = (await exec(['git', 'merge-base', '--is-ancestor', at, row.head])).rc === 0;
      if (covers && status === 'red') return red('main-red', `main is red at ${row.head.slice(0, 12)}: ${(row.failingChecks ?? []).join(', ')}`);
      return covers && row.status === 'green' ? { ok: true, evidence: `${at.slice(0, 12)} is in main, green at ${row.head.slice(0, 12)}` } : red('pending', `main measured at ${row.head.slice(0, 12)}, not yet past ${at.slice(0, 12)}`);
    },
    fleetEvents: async () => {
      if (!activeGoalId) return [];
      const { events, errors } = readFleetTriggerEvents(root, activeGoalId, seenFleetEvents);
      if (errors.length) return [{ type: 'unknown' as FleetGraphEvent['type'], goal: activeGoalId, why: errors[0]!, at: new Date().toISOString() }];
      for (const ev of events) if (ev.eventId) seenFleetEvents.add(ev.eventId);
      return events;
    },
    pickBody: async () => { worker = undefined; },
    oldBodyStopped: async (ev) => {
      if (!ev.batch || !ev.host) return false;
      const file = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
      const ledger = JSON.parse(readFileSync(file, 'utf8')) as { batches?: Record<string, { id?: string; host?: string; goals?: string[]; state?: string; oldBodyStoppedAt?: string }> };
      const body = ledger.batches?.[ev.batch];
      return body?.id === ev.batch && body.host === ev.host && body.goals?.includes(ev.goal) === true && (body.state === 'harvested' || (body.state === 'lost' && typeof body.oldBodyStoppedAt === 'string' && !Number.isNaN(Date.parse(body.oldBodyStoppedAt))));
    },
    keepBody: async () => { /* running body stays as-is on the version it started with */ },
    harvestCleanup: async (ev) => {
      const w = resolveWorker(ev.goal || activeGoalId);
      if (!w) throw new Error('worker identity unavailable for cleanup');
      const file = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
      const workerGoal = /^conductor:([^@#]+)/.exec(w)?.[1];
      if (!workerGoal || workerGoal !== ev.goal) throw new Error('worker does not identify this goal');
      const before = JSON.parse(readFileSync(file, 'utf8')) as { goals?: Record<string, { status?: string; batch?: string; host?: string }> };
      const row = before.goals?.[workerGoal];
      if (!row || (row.status === 'placed' && (!row.batch || !row.host))) throw new Error('worker body identity unavailable for cleanup');
      const stopped = await fleet.stop(w, ev.why);
      if (!stopped.ok) throw new Error(`stop failed: ${stopped.refused}`);
      const policy = loadFlowPolicy();
      const deadline = ports.now() + policy.fleetEvents.oldBodyWaitMs;
      for (; ;) {
        const c = await fleet.collect(w);
        if ('refused' in c) throw new Error(`collect failed: ${c.refused}`);
        if (c.final) {
          const after = JSON.parse(readFileSync(file, 'utf8')) as { goals?: Record<string, { status?: string }>; batches?: Record<string, { id?: string; host?: string; goals?: string[]; state?: string; oldBodyStoppedAt?: string }> };
          const finalRow = after.goals?.[workerGoal];
          if (!finalRow || !['done', 'failed', 'card', 'carded'].includes(finalRow.status ?? '')) throw new Error('worker termination unconfirmed');
          if (row.batch) {
            const body = after.batches?.[row.batch];
            if (!body || body.id !== row.batch || body.host !== row.host || !body.goals?.includes(workerGoal) || !(body.state === 'harvested' || (body.state === 'lost' && body.oldBodyStoppedAt && !Number.isNaN(Date.parse(body.oldBodyStoppedAt))))) throw new Error('worker body termination unconfirmed');
          }
          if (row.batch && !c.cleanup) throw new Error('worker cleanup receipt unavailable');
          if (c.cleanup && c.cleanup.left.length > 0) {
            throw new Error(`cleanup left worktrees: ${c.cleanup.left.map(l => `${l.path}: ${l.reason}`).join('; ')}`);
          }
          worker = undefined;
          return;
        }
        if (ports.now() + policy.pollMs > deadline) {
          throw new Error(`worker ${w} did not stop within ${policy.fleetEvents.oldBodyWaitMs}ms`);
        }
        await ports.sleep(policy.pollMs); // the old body answers only when it is asked again
      }
    },
    cleanupCause: work => cleanupCause(root, work),
    cleanup: (work, resource) => cleanupResource(root, repo, work, resource, { mains: [`${ref}/main`, 'refs/remotes/origin/main'] }),
    rows: () => rowsOf(root),
    proofOnlyLimit: loadFlowPolicy(root).proofOnlyRefusalsMax,
    repairResolved: async ({ head }) => {
      if (!repairWorker) return false;
      try {
        const g = goalRow(root, repairWorker);
        return g?.status === 'done' && g.repairHead === head && g.why === 'cell asks for a scene only';
      } catch { return false; }
    },
    proofOnlyOwner: why => {
      const id = /proof only: ([^\s]+) asks/u.exec(why)?.[1];
      if (!id) return null;
      try {
        const { cellOwners } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
        return cellOwners([id], root)[0]?.owner ?? null;
      } catch { return null; }
    },
    proofs: deps.proofs ?? (async work => {
      if (ask.replay) return { ok: true, evidence: 'not judged in a replay' };
      const parsed = ask.goal ? contractFromDocument(ask.goal) : undefined;
      if (!parsed || !('value' in parsed)) return { ok: true, evidence: 'no contract attached' };
      const store = liveDeskStore(root), kinds = loadJobKinds();
      const checkDeskKind = async (kind: string, ref: string, head: string) => {
        const { answered, submitted } = liveSubmitAsk(store, kinds, root, { kind, by: 'goal-to-main', params: { pr: String(work.pr), head, ref } }, Date.now());
        const job = answered?.job ?? submitted!.job;
        const a = deskAnswer(job);
        if (a.ok) return { status: 'pass' as const, evidence: a.evidence };
        return a.code === 'pending' ? { status: 'pending' as const, why: a.why } : { status: 'fail' as const, why: a.why };
      };
      return verifyContractProofs(parsed.value, work.head, {
        checkSimScene: (ref, head) => checkDeskKind('sim-scene', ref, head),
        checkTestFile: (ref, head) => checkDeskKind('pregate-light', ref, head),
      });
    }),
    ...(deps.replanDraft ? { replanDraft: deps.replanDraft } : {}),
    ...(deps.secondLook ? { secondLook: deps.secondLook } : {}),
    ...(deps.writeContract ? { writeContract: deps.writeContract } : {}),
    record: row => appendJsonl(goalFlowLedger(root), { run, mode: ask.replay ? 'replay' : ask.wait ? 'run' : 'shadow', ...(worker ? { worker } : {}), ...(activeGoalId ? { goal: activeGoalId } : {}), ...row }),
    now, sleep,
  };
  return ports;
}

const goalRow = (root: string, worker: string) => readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).goals[/^conductor:([^@#]+)/.exec(worker)?.[1] ?? ''];
const goalMissionId = (root: string, worker: string): string | undefined => {
  const ledger = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') });
  const g = ledger.goals[/^conductor:([^@#]+)/.exec(worker)?.[1] ?? ''];
  return g?.batch ? ledger.batches[g.batch]?.missionId : undefined;
};
/** What the fleet says a repair waits for while no body has begun it · null = a body took it since it was asked, or it is over. */
export function repairWaits(root: string, worker: string, askedAt: number): { code: string; why: string } | null {
  const ledger = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }), g = ledger.goals[/^conductor:([^@#]+)/.exec(worker)?.[1] ?? ''];
  if (!g) return { code: 'not-taken-in', why: 'the fleet has not taken the repair into its line' };
  if (!['routed', 'written', 'verified'].includes(g.status)) return null;
  const batch = g.batch ? ledger.batches[g.batch] : undefined;
  if (batch && Date.parse(batch.at) >= askedAt) return null;   // a body had it and gave it back: that was a try
  return g.wait ? { code: g.wait.code, why: `${g.wait.why}${g.wait.hosts?.length ? ` (${g.wait.hosts.length} servers)` : ''}, since ${g.wait.since}` } : { code: 'waiting', why: `the repair is ${g.status} and no server has taken it` };
}
/** The conductor's class for a goal without a PR (execution-yield.ts GoalOutcome), newest first. */
function goalClass(root: string, worker: string): { class: string; reason: string } | undefined {
  const goal = /^conductor:([^@#]+)/.exec(worker)?.[1];
  if (!goal) return undefined;
  const dir = join(root, 'loop-agents', 'fleet-conductor'), newest = (rows: BatchRow[]) => rows.sort((a, b) => b.at.localeCompare(a.at)).flatMap(b => b.outcomes ?? []).find(o => o.goal === goal);
  return newest(Object.values(readLedger({ dir }).batches)) ?? newest(endedRows(dir, { goals: new Set([goal]) }));
}
/** What the walk is told about the goal it waits for. */
export function implementedAnswer(root: string, worker: string, c: FleetCollect | { readonly refused: string }): Awaited<ReturnType<FlowPorts['implemented']>> {
  const wait = goalRow(root, worker)?.wait;
  if (wait?.code === 'already-on-main') return { code: wait.code, why: wait.why, already: true };
  if (wait?.code === 'closed-elsewhere') return { code: wait.code, why: `${wait.why}; its work was not seen on main` };   // a person's question, not a success
  if ('refused' in c || !c.final) return wait ? { code: wait.code, why: `${wait.why}${wait.hosts ? ` on ${wait.hosts.join(', ')}` : ''}, since ${wait.since}`, waiting: true } : undefined;
  return implementOutcome(c.result!, goalClass(root, worker));
}
export function implementOutcome(result: { ok: boolean; summary: string; outputPr?: string }, outcome?: { class: string; reason: string }): Exclude<Awaited<ReturnType<FlowPorts['implemented']>>, undefined> {
  if (result.outputPr) return Number(result.outputPr);
  const why = outcome?.reason || result.summary;
  // Only main itself says a goal is done (`wait` above). This class also covers a goal that was only closed on its board.
  return outcome?.class === 'verified-elsewhere' ? { code: 'closed-elsewhere', why: `${why}; its work was not seen on main` } : { code: outcome?.class ?? 'unknown', why };
}

/** The graph contents, not just its declared version, identify the executed graph. */
export function goalFlowGraphVersion(): string {
  return createHash('sha256').update(readFileSync(join(runtimeRoot(), 'graphs/goal-flow/goal-to-main.yaml'))).digest('hex');
}

/** Walk one PR through every gate. `green` = the graph would land this head; otherwise the last refusal says why not. */
export async function runGoalFlow(ports: FlowPorts, repairs = false, signal?: AbortSignal, startedBy?: string): Promise<{ green: boolean; run: GraphRunState; refusal?: { code: string; why: string } }> {
  const flow = goalFlow(ports, loadFlowPolicy(), repairs, goalFlowGraphVersion());
  const run = await runGraph(join(runtimeRoot(), 'graphs/goal-flow/goal-to-main.yaml'), { input: {}, quiet: true, deps: { ...(startedBy ? { startedBy } : {}), inProcessHandlers: flow.handlers, dispatchGraphSubscription: flow.subscribe }, ...(signal ? { signal } : {}) });
  const { refusal } = flow.last();
  return { green: run.path.at(-1) === 'shadow' || run.path.at(-1) === 'done', run, ...(refusal ? { refusal } : {}) };
}

const starterPolicy = (root: string) => {
  const p = withOpsValues('goal-to-main.yaml', parse(readFileSync(join(policiesDir(), 'goal-to-main.yaml'), 'utf8')), { stateRoot: root }) as { runs_at_once?: unknown; runs?: { branches?: unknown } };
  if (!Array.isArray(p.runs?.branches) || !p.runs.branches.every(b => typeof b === 'string' && b)) throw new Error('Invalid goal-to-main runs.branches');
  return { run: Number(p.runs_at_once) || 0, branches: p.runs.branches as string[] };
};
/** One pass reads the shared open-PR copy and starts fleet runs with available capacity. */
export function startGoalWalks(root: string, repo: string, target: SnapshotTarget, argv: readonly string[], ports: Partial<StarterPorts> = {}): ReturnType<typeof startWalks> {
  const policy = starterPolicy(root);
  return startWalks({ root, prs: () => readOpenPrSnapshotFile(root, target)?.prs ?? [], rows: () => rowsOf(root), record: row => appendJsonl(goalFlowLedger(root), { mode: 'run', ...row }), born: processBorn, now: Date.now,
    start: pr => {
      // What a run says when it dies at once is kept: on 12-25 all of them died for six hours and no row, log or letter said why.
      const said = openSync(join(root, 'land-graph', 'goal-runs', `${pr}.err`), 'w');
      const child = spawn(argv[0]!, [...argv.slice(1), 'land', 'goal-run', '--pr', String(pr), '--repair', '--started-by', 'goal-walks'], { cwd: repo, detached: true, stdio: ['ignore', 'ignore', said] });
      closeSync(said);
      child.on('error', () => console.error(`goal-walks: #${pr} did not start`)).unref(); return child.pid; },
    ...ports }, policy.run, policy.branches);
}

export interface ShadowResult { pr: number; head: string; green: boolean; code: string; why: string; run: string; steps: FlowRow[] }
/** One goal (or one PR) to main. The landing itself is not made here. */
export async function runGoal(root: string, repo: string, ask: { goal?: string; pr?: number; missionId?: string; startedBy?: string }, repairs: boolean, deps: LiveFlowDeps = {}): Promise<ShadowResult> {
  if (!!ask.goal?.trim() === !!ask.pr) throw new Error('Give one of --goal and --pr');
  return walkOnce(root, repo, { ...ask, wait: true }, repairs, deps);
}
export async function shadowGoal(root: string, repo: string, pr: number, checks?: CheapRow, startedBy?: string): Promise<ShadowResult> {
  if (!(pr > 0) || (checks && (![checks.head, checks.main].every(s => /^[a-f0-9]{40}$/.test(s)) || !Array.isArray(checks.failures)))) throw new Error('A replay needs one cheap-check row: {head, main, failures}');
  return walkOnce(root, repo, { pr, ...(startedBy ? { startedBy } : {}), ...(checks ? { replay: { head: checks.head, main: checks.main, checks } } : {}) }, false);
}
/** The PR of a run, once this run has it. Two runs of one PR would both send repair bodies to it. */
export async function takenOnce(root: string, ports: Pick<FlowPorts, 'implemented' | 'headOf'>, born = processBorn, me = process.pid): ReturnType<FlowPorts['implemented']> {
  const pr = await ports.implemented();
  if (typeof pr !== 'number') return pr;
  const other = takeRun(root, pr, await ports.headOf(pr), born, me);
  return other === null ? pr : { code: 'running', why: `another run (process ${other}) already takes #${pr} to main` };
}
/** The database's write lock is held for the walk; the OS releases it on a crash. */
export function claimGoalWalk(root: string, goal: string): () => void {
  const dir = join(root, 'land-graph', 'goal-locks');
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, `${createHash('sha256').update(goal).digest('hex')}.sqlite`), { create: true });
  try { db.run('BEGIN IMMEDIATE'); } catch (error) { db.close(); throw error; }
  return () => { try { db.run('ROLLBACK'); } finally { db.close(); } };
}
async function walkOnce(root: string, repo: string, ask: GoalFlowAsk, repairs: boolean, deps: LiveFlowDeps = {}): Promise<ShadowResult> {
  const id = crypto.randomUUID(), steps: FlowRow[] = [], ports = liveFlowPorts(root, repo, ask, id, deps);
  const lockKey = ask.goal ? liveRepairConductorFleet(root).goalIdFor({ target: 'child-harness', owner: 'goal-to-main', goal: ask.goal, params: { elan: 'goal-to-main' } }) : `pr-${ask.pr}`;
  const release = claimGoalWalk(root, lockKey);
  try {
    const r = await runGoalFlow({ ...ports, ...(repairs ? { implemented: () => takenOnce(root, ports) } : {}), record: row => { steps.push(row); ports.record(row); } }, repairs, undefined, ask.startedBy ?? 'person');
    return { pr: [...steps].reverse().find(s => s.pr)?.pr ?? ask.pr ?? 0, head: [...steps].reverse().find(s => s.head)?.head ?? '', green: r.green, code: r.green ? '' : r.refusal?.code ?? 'error', why: r.green ? steps.at(-1)?.why ?? '' : r.refusal?.why ?? r.run.reason ?? '', run: r.run.runId, steps };
  } finally { release(); }
}
