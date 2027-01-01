import { selectCommitFiles } from './commit-file-selector.js';
// SPOT-WORK-CHECKPOINT-TO-HQ (0.4.12 P0 · owner GUARDIAN · 12-11: 11 spot workers vanished mid-work — AWS
// Server.SpotInstanceTermination, some unreachable over ssh — and the goals and branches running on them were lost) — the SPOT half.
//
// S: a ship-mode (preemptible) capsule leaves its work on a local branch only at its end (SPOT-SHIP-VIA-HQ); until then the work
//    lives in an uncommitted worktree / an unnamed detached HEAD that dies with the machine.
// C: a spot holds no credential (HQ-ACP-RELAY · WORKER-UNIFY §20), so it cannot push its work anywhere while it runs.
// Q: what can a spot do alone that lets HQ keep its work?
// A: name it. The capsule supervisor snapshots the capsule's work into a commit object (a private index — the agent's own index and
//    worktree are never touched) and points `capsule.ref_prefix<goal>` at it: every `capsule.every_min`, and at once when the cloud's
//    interruption notice appears (EC2 IMDSv2 spot/instance-action · ~2 min before the reclaim). HQ pulls those refs over its own ssh
//    (src/kit/fleet-conductor/spot-checkpoint-hq.ts). Policy: graphs/policies/spot-checkpoint.yaml.
// 세 얼굴: 관측 = «child harness CHECKPOINT <goal> …» output lines ⊕ the ref (its commit message carries reason ⊕ base) /
//          판단 근거 = the work moved since the last snapshot (tree compare) ⊕ the notice body / 수복과 인계 = a snapshot that fails is
//          named on one line and tried again on the next interval · the end of the capsule keeps the SPOT-SHIP-VIA-HQ ship as before.
import { LEFTOVER_AWK } from './leftover-processes.js';
import { withOpsValues, clampOpsNumber } from '../kit/ops-values/reader.js';
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveHostRef, type HostLayout } from './host-layout.js';
import { downloadPaths } from './spot-downloads.js';
import { NOTE_SUFFIX } from './handover-note.js';

export interface SpotCheckpointPolicy {
  readonly capsule: {
    /** files that never leave a server in a copy */
    readonly neverCopy: readonly string[];
    readonly refPrefix: string;
    readonly everyMin: number;
    /** the cadence on a server that a cloud can take back */
    readonly everyMinSpot: number;
    /** left-work.ts · how long the end of a body may take to name what earlier ones left */
    readonly leftWork: { readonly budgetSec: number };
    readonly interruption: { readonly noticeFile: string; readonly staleMin: number; readonly quietSec: number; readonly tokenUrl: string; readonly tokenTtlS: number; readonly actionUrl: string; readonly pollS: number; readonly timeoutMs: number };
  };
  readonly hq: {
    /** `~/…` (host layout) — the bare checkpoint store on HQ */
    readonly store: string;
    readonly objectsFrom: string;
    readonly fetchRefPrefix: string;
    readonly everyMin: number;
    /** the copies of missions (src/kit/fleet-conductor/mission-copy.ts) · everyMin 0 = off · hosts = the steps, 0 = all */
    readonly missionCopy: {
      readonly everyMin: number; readonly restart: number; readonly hosts: readonly number[]; readonly copyMb: number; readonly fileMb: number;
      /** left out first when a copy is over copyMb */
      readonly buildOutput: readonly string[];
      readonly stopCopySec: number; readonly waitSec: number; readonly stopFailures: number; readonly stopHourMb: number; readonly stopHqSec: number; readonly stopWords: string;
      readonly widenCopies: number; readonly widen: { readonly copySec: number; readonly copyMb: number; readonly hqSec: number };
    };
    readonly noticeEveryMin: number;
    readonly gitSsh: string;
    readonly timeoutSec: number;
    readonly budgetSec: number;
    readonly afterLostMin: number;
    /** failed pulls in a row on one server before the guardian and the page of runs are told */
    readonly tellAfterFailures: number;
    /** a server that only holds the last commit of a finished body and does not answer is still asked once in so many minutes */
    readonly slowMaxMin: number;
    /** from so many names with a file of their own the roll-up of the store puts them into one · 0 = never */ readonly packNamesFrom: number;
    /** minutes without saved work from any server, while bodies run, before the guardian is told */
    readonly tellNoIntakeMin: number;
    readonly resumeWaitMin: number;
    readonly resumeRefPrefix: string;
    readonly resumePreface: string;
  };
}

const REF_PREFIX = /^refs\/[A-Za-z0-9._-]+\/$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse graphs/policies/spot-checkpoint.yaml — every missing or bad key is listed (no guessed value). */
export function parseSpotCheckpointPolicy(doc: unknown, layout?: HostLayout): { policy: SpotCheckpointPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const sec = (o: unknown, at: string): Record<string, unknown> => { if (isObj(o)) return o; errors.push(`${at}: a mapping is required`); return {}; };
  const root = sec(doc, 'spot-checkpoint');
  const c = sec(root.capsule, 'capsule'); const i = sec(c.interruption, 'capsule.interruption'); const h = sec(root.hq, 'hq');
  const str = (o: Record<string, unknown>, k: string, at: string): string => {
    const v = o[k]; if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`${at}.${k}: a non-empty string is required`); return '';
  };
  const num = (o: Record<string, unknown>, k: string, at: string, min = 0): number => {
    const v = o[k]; if (typeof v === 'number' && Number.isFinite(v) && v >= min) return v;
    errors.push(`${at}.${k}: a number ≥ ${min} is required`); return 0;
  };
  const prefix = (o: Record<string, unknown>, k: string, at: string): string => {
    const v = str(o, k, at); if (v && !REF_PREFIX.test(v)) errors.push(`${at}.${k}: refs/<name>/ (one segment · trailing /)`); return v;
  };
  let store = '';
  try { store = resolveHostRef(h.store, 'hq.store', layout); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  const globs = (v: unknown, at: string): string[] => {
    if (Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && /^[A-Za-z0-9._*/-]+$/.test(x))) return v as string[];
    errors.push(`${at}: a list of file patterns is required`); return [];
  };
  const policy: SpotCheckpointPolicy = {
    capsule: {
      neverCopy: globs(c.never_copy, 'capsule.never_copy'),
      refPrefix: prefix(c, 'ref_prefix', 'capsule'), everyMin: num(c, 'every_min', 'capsule', 1), everyMinSpot: num(c, 'every_min_spot', 'capsule', 1),
      leftWork: { budgetSec: num(sec(c.left_work, 'capsule.left_work'), 'budget_sec', 'capsule.left_work', 1) },
      interruption: { noticeFile: str(i, 'notice_file', 'capsule.interruption').replace(/^~(?=\/)/, homedir()), staleMin: num(i, 'stale_min', 'capsule.interruption', 1), quietSec: num(i, 'quiet_sec', 'capsule.interruption', 1), tokenUrl: str(i, 'token_url', 'capsule.interruption'), tokenTtlS: num(i, 'token_ttl_s', 'capsule.interruption', 1),
        actionUrl: str(i, 'action_url', 'capsule.interruption'), pollS: clampOpsNumber('spot-checkpoint.yaml#capsule.interruption.poll_s', num(i, 'poll_s', 'capsule.interruption', 1)), timeoutMs: num(i, 'timeout_ms', 'capsule.interruption', 100) },
    },
    hq: {
      store, objectsFrom: str(h, 'objects_from', 'hq'), fetchRefPrefix: prefix(h, 'fetch_ref_prefix', 'hq'), everyMin: num(h, 'every_min', 'hq'),
      missionCopy: (m => {
        const at = 'hq.mission_copy', stop = sec(m.stop, `${at}.stop`), widen = sec(m.widen, `${at}.widen`), words = str(stop, 'words', `${at}.stop`);
        const steps = Array.isArray(m.hosts) && m.hosts.length > 0 && m.hosts.every(n => Number.isInteger(n) && n >= 0);
        if (!steps) errors.push(`${at}.hosts: whole numbers are required`);
        try { new RegExp(words); } catch { errors.push(`${at}.stop.words: not a regular expression`); }
        return { everyMin: clampOpsNumber('spot-checkpoint.yaml#hq.mission_copy.every_min', num(m, 'every_min', at)), restart: num(m, 'restart', at), hosts: steps ? m.hosts as number[] : [], copyMb: num(m, 'copy_mb', at, 1), fileMb: num(m, 'file_mb', at, 1), buildOutput: globs(m.build_output, `${at}.build_output`),
          stopCopySec: num(stop, 'copy_sec', `${at}.stop`, 1), waitSec: num(stop, 'wait_sec', `${at}.stop`, num(stop, 'copy_sec', `${at}.stop`, 1) + 1), stopFailures: num(stop, 'failures', `${at}.stop`, 1), stopHourMb: num(stop, 'hour_mb', `${at}.stop`, 1), stopHqSec: num(stop, 'hour_hq_sec', `${at}.stop`, 1), stopWords: words,
          widenCopies: num(widen, 'copies', `${at}.widen`, 1), widen: { copySec: num(widen, 'copy_sec', `${at}.widen`, 1), copyMb: num(widen, 'copy_mb', `${at}.widen`, 1), hqSec: num(widen, 'hq_sec', `${at}.widen`, 1) } };
      })(sec(h.mission_copy, 'hq.mission_copy')),
      noticeEveryMin: num(h, 'notice_every_min', 'hq'), gitSsh: str(h, 'git_ssh', 'hq'), timeoutSec: num(h, 'timeout_sec', 'hq', 1),
      budgetSec: num(h, 'budget_sec', 'hq', 1), afterLostMin: num(h, 'after_lost_min', 'hq'), tellAfterFailures: num(h, 'tell_after_failures', 'hq', 1), slowMaxMin: num(h, 'slow_max_min', 'hq', 1), packNamesFrom: h.pack_names_from === undefined ? 0 : num(h, 'pack_names_from', 'hq'), tellNoIntakeMin: num(h, 'tell_no_intake_min', 'hq', 1), resumeWaitMin: num(h, 'resume_wait_min', 'hq'), resumeRefPrefix: prefix(h, 'resume_ref_prefix', 'hq'), resumePreface: str(h, 'resume_preface', 'hq'),
    },
  };
  if (policy.capsule.refPrefix && policy.capsule.refPrefix === policy.hq.resumeRefPrefix) errors.push('capsule.ref_prefix and hq.resume_ref_prefix must differ');
  return errors.length ? { policy: null, errors } : { policy, errors };
}

export const spotCheckpointPolicyPath = (repo: string): string => join(repo, 'graphs', 'policies', 'spot-checkpoint.yaml');
export function loadSpotCheckpointPolicy(path: string, layout?: HostLayout): SpotCheckpointPolicy {
  if (!existsSync(path)) throw new Error(`spot-checkpoint policy missing: ${path}`);
  const r = parseSpotCheckpointPolicy(withOpsValues('spot-checkpoint.yaml', parseYaml(readFileSync(path, 'utf8'))), layout);
  if (!r.policy) throw new Error(`spot-checkpoint.yaml: ${r.errors.join('; ')}`);
  return r.policy;
}

// ── the snapshot ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** git in one checkout · `env` = extra variables (the private index) */
export type CheckpointGit = (args: readonly string[], env?: Readonly<Record<string, string>>) => string;
export interface SnapshotResult { readonly ref: string | null; readonly head: string | null; readonly line: string }
const SAFE_ID = /^[A-Za-z0-9._-]+$/;
export const CHECKPOINT_IDENT = { GIT_AUTHOR_NAME: 'elanous-capsule', GIT_AUTHOR_EMAIL: 'capsule@elanous.invalid', GIT_COMMITTER_NAME: 'elanous-capsule', GIT_COMMITTER_EMAIL: 'capsule@elanous.invalid' };

/** What a key looks like inside a file (grep -E) — the list the golden image is checked with, scripts/dr/golden-secret-scan.sh. An empty list throws: a copy
 *  that was not checked does not leave. */
export function checkpointTokenPatterns(file = join(import.meta.dir, '..', '..', 'scripts', 'dr', 'golden-secret-scan.sh')): string[] {
  const block = /^pats=\(\n([\s\S]*?)^\)/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  const out = [...block.matchAll(/^\s*'[a-z-]+:(.+)'$/gm)].map(m => m[1]!);
  if (!out.length) throw new Error(`no key patterns in ${file}`);
  return out;
}

/** One expression for `git log -G`. */
export const tokenPattern = (): string => checkpointTokenPatterns().map(x => `(${x})`).join('|');
/** The files the commits of a range changed, side branches too; of a merge only what neither side had. */
export const OWN_COMMITS = 'log --cc --full-history --format= --name-only';

/** Where the key search looks: the files that differ from main, in groups that fit one command. An empty group means the whole tree: git handed over a name that is
 *  not UTF-8, and a path made from it would find nothing. 12-31: a search of every file for each copy took more than half of the processors the bodies used. */
const PATHS_PER_SEARCH = 500; // not-policy: how many paths one command line takes
export function keySearchPaths(changed: Iterable<string>): string[][] {
  const files = [...changed].filter(Boolean), groups: string[][] = [];
  if (files.some(f => f.includes('\uFFFD'))) return [[]];
  for (let i = 0; i < files.length; i += PATHS_PER_SEARCH) groups.push(files.slice(i, i + PATHS_PER_SEARCH).map(f => `:(literal)${f}`));
  return groups;
}

/** Do these matching lines of one file (`git grep -h`) hold one the repository does not hold in that file already? A line it holds is no news, so it keeps no
 *  file on the server (12-29: a made-up key in a test kept changed files of ended bodies out of the store). The first line of a key block is always news:
 *  the key itself stands below it. No line at all means that it was not read, and that keeps the file as well. */
export function newKeyLine(now: string, known: readonly string[]): boolean {
  const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean), there = new Set(known.flatMap(lines));
  return !lines(now).length || lines(now).some(l => !there.has(l) || /PRIVATE KEY|private_key/.test(l));
}

/** The commit message HQ reads back: `checkpoint <goal>` ⊕ `reason=` ⊕ `base=`. */
export const checkpointMessage = (goalId: string, reason: string, baseSha: string): string =>
  `checkpoint ${goalId}\n\nreason=${reason.replace(/\s+/g, ' ').slice(0, 200)}\nbase=${baseSha}\n\nSPOT-WORK-CHECKPOINT-TO-HQ: the capsule supervisor's snapshot of in-flight work on a preemptible host (HQ pulls it).`;
export function parseCheckpointMessage(body: string): { goal: string | null; reason: string | null; base: string | null } {
  return { goal: /^checkpoint (\S+)/m.exec(body)?.[1] ?? null, reason: /^reason=(.*)$/m.exec(body)?.[1]?.trim() ?? null, base: /^base=([0-9a-f]{7,40})$/m.exec(body)?.[1] ?? null };
}

/**
 * Snapshot the work of one checkout into `refPrefix<goal>`: HEAD's commits ⊕ the uncommitted tree (tracked and untracked, through a
 * private index — the agent's index and worktree stay as they are). No push, no network. Unchanged since the last snapshot = no new
 * commit, unless `force` (the interruption notice: the reason must reach HQ).
 */
export function snapshotCheckpoint(input: {
  readonly goalId: string; readonly baseSha: string; readonly reason: string; readonly refPrefix: string;
  readonly git: CheckpointGit; readonly tmpIndex: string; readonly force?: boolean; readonly neverCopy?: readonly string[];
  readonly downloads?: () => string[];
  /** what the body knows (handover-note.ts) · null = nothing to tell */
  readonly note?: () => string | null;
}): SnapshotResult {
  const { git } = input;
  if (!SAFE_ID.test(input.goalId)) return { ref: null, head: null, line: `checkpoint refused: goal id «${input.goalId}»` };
  const ref = `${input.refPrefix}${input.goalId}`, noteRef = `${ref}${NOTE_SUFFIX}`;
  /** One commit on top of the saved work. Its parent names the save it belongs to, so a note of another save is no note. */
  const leaveNote = (saved: string): string => {
    try {
      const text = input.note?.() ?? null;
      if (!text || new RegExp(tokenPattern().replaceAll('[[:space:]]', '\\s')).test(text)) return '';
      let had = '';
      try { had = git(['log', '-1', '--format=%P %B', noteRef]).trim(); } catch { /* the first note */ }
      if (had !== `${saved} ${text}`) git(['update-ref', noteRef, git(['commit-tree', `${saved}^{tree}`, '-p', saved, '-m', text], CHECKPOINT_IDENT).trim()]);
      return ' noted';
    } catch { return ''; }   // the saved work goes without it
  };
  try {
    const head = git(['rev-parse', 'HEAD']).trim();
    const env = { GIT_INDEX_FILE: input.tmpIndex };
    // From a copy of the checkout's own index git reads only the changed files (12-23: 2–4 s in a full checkout, 33–56 s from HEAD).
    // The copy keeps the index's time: git reads again a file as new as its index, and one changed in that same second to the same length looks unchanged to it otherwise.
    try {
      const own = git(['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim(), at = statSync(own).mtime;
      copyFileSync(own, input.tmpIndex); utimesSync(input.tmpIndex, at, at);
    }
    catch { git(['read-tree', 'HEAD'], env); }
    let downloads: string[] = [];
    try { downloads = (input.downloads ?? downloadPaths)(); } catch { /* without the list everything is saved */ }
    // Exclude leftovers before staging or any content scan.
    const selected = selectCommitFiles(args => git(args, env));
    git(['add', '-A', '--', '.', ...downloads.map(p => p.replace('top,', 'top,exclude,')), ...selected.pathspecs], env);
    if (downloads.length) {
      git(['add', '-u', '--', '.', ...selected.pathspecs], env);
      const added = git(['diff', '--cached', '--no-renames', '--name-only', '-z', '--diff-filter=A', 'HEAD', '--', ...downloads], env).split('\0').filter(Boolean);
      while (added.length) git(['update-index', '--force-remove', '--', ...added.splice(0, 100)], env);
    }
    const post = selectCommitFiles(args => git(args, env));
    if (post.resetPaths.length) git(['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...post.resetPaths], env);
    const exclusionNote = post.excluded.length ? ` · excluded ${post.excluded.join('; ')}` : '';
    const never = (input.neverCopy ?? []).map(x => `:(glob)${x}`);
    // Hang the copy on the base and not on the capsule's commits when one of them holds what never leaves a server: the rest of the work still goes.
    let parent = head;
    if (never.length) {
      const token = checkpointTokenPatterns().flatMap(x => ['-e', x]);
      // What main has itself is not this capsule's work: a made-up key in one of its tests stays as main has it.
      let from = input.baseSha, main = '';
      try { main = git(['merge-base', 'HEAD', 'refs/remotes/origin/main']).trim(); git(['merge-base', '--is-ancestor', from, main]); from = main; } catch { /* main was not merged in */ }
      const found = (args: readonly string[]): string[] => { try { return git(args, env).split('\0').filter(Boolean); } catch (e) { if ((e as { status?: number }).status === 1) return []; throw e; } };
      const mine = new Set(git(['diff', '--cached', '--name-only', '-z', '--diff-filter=d', from], env).split('\0'));
      const said = (rev: string | null, f: string): string => { try { return git(['grep', ...(rev ? [] : ['--cached']), '-hE', ...token, ...(rev ? [rev] : []), '--', `:(literal)${f}`], env); } catch { return ''; } };
      const hits = keySearchPaths(mine).flatMap(p => found(['grep', '--cached', '-lzE', ...token, '--', ...p])).filter(f => mine.has(f) && newKeyLine(said(null, f), [said(from, f), said('refs/remotes/origin/main', f)])).map(f => `:(literal)${f}`);
      // A body that goes on from another's commit has no base on main. After a merge of main the range held main's hundreds of commits too: GitHub has those already.
      const own = [...OWN_COMMITS.split(' '), `${from}..HEAD`, ...(main ? [`^${main}`] : [])];
      if (git([...own, '--', ...never]).trim() || git([...own, '-G', tokenPattern()]).trim() || (hits.length && found(['grep', '-lzE', ...token, 'HEAD', '--', ...hits]).length)) parent = from;
      git(['reset', '-q', parent, '--', ...never, ...hits], env);
    }
    const tree = git(['write-tree'], env).trim();
    const headTree = git(['rev-parse', `${parent}^{tree}`]).trim();
    const ahead = parent === head ? Number(git(['rev-list', '--count', `${input.baseSha}..HEAD`]).trim() || '0') : 0;
    let prevTree = ''; let prevParent = '';
    try { prevTree = git(['rev-parse', '--verify', '-q', `${ref}^{tree}`]).trim(); prevParent = git(['rev-parse', '--verify', '-q', `${ref}^1`]).trim(); } catch { /* first snapshot */ }
    if (!input.force && ahead === 0 && tree === headTree) {
      // the work went back to the base: an older checkpoint would bring back what the capsule undid — drop it
      if (prevTree) { git(['update-ref', '-d', ref]); git(['update-ref', '-d', noteRef]); return { ref: null, head: null, line: `CHECKPOINT ${input.goalId} ref=${ref} dropped (back at base)` }; }
      return { ref: null, head: null, line: `nothing to checkpoint${exclusionNote}` };
    }
    // unchanged = the same tree on the same HEAD (a new commit or an amend with the same content is a new checkpoint)
    if (!input.force && prevTree === tree && prevParent === parent) { leaveNote(git(['rev-parse', ref]).trim()); return { ref, head: null, line: `checkpoint unchanged${exclusionNote}` }; }
    // always one checkpoint commit on top of its parent (an empty diff when the work is all committed) — it carries reason ⊕ base to HQ
    const named = git(['commit-tree', tree, '-p', parent, '-m', checkpointMessage(input.goalId, input.reason, input.baseSha)], CHECKPOINT_IDENT).trim();
    git(['update-ref', ref, named]);
    if (input.force) git(['update-ref', `refs/heads/park/${input.goalId}/${named.slice(0, 12)}`, named]);
    const noted = leaveNote(named);
    return { ref, head: named, line: `CHECKPOINT ${input.goalId} ref=${ref} head=${named.slice(0, 12)}${noted} reason=${input.reason}${exclusionNote}` };
  } catch (error) {
    return { ref: null, head: null, line: `checkpoint failed: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200)}` };
  }
}

// ── the interruption notice ──────────────────────────────────────────────────────────────────────────────────────────
export interface InterruptionNotice { readonly action: string; readonly time: string }
/** EC2 spot/instance-action body → the notice · anything else (404 page · empty · bad JSON) = none. */
export function parseInstanceAction(text: string): InterruptionNotice | null {
  try {
    const v = JSON.parse(text) as { action?: unknown; time?: unknown };
    if (typeof v.action !== 'string' || !/^(terminate|stop|hibernate)$/.test(v.action)) return null;
    if (typeof v.time !== 'string' || !Number.isFinite(Date.parse(v.time))) return null;
    return { action: v.action, time: v.time };
  } catch { return null; }
}

/** The notice the server's own watch wrote (every cloud, and a simulated one) · none, unreadable or long past = null. */
export function readNoticeFile(p: Pick<SpotCheckpointPolicy['capsule']['interruption'], 'noticeFile' | 'staleMin'>, now = Date.now()): InterruptionNotice | null {
  try {
    const time = (JSON.parse(readFileSync(p.noticeFile, 'utf8')) as { goneBy?: unknown }).goneBy;
    return typeof time === 'string' && now - Date.parse(time) < p.staleMin * 60_000 ? { action: 'terminate', time } : null;
  } catch { return null; }
}
/** Only a server with the watch's folder can be taken back. */
export const onSpot = (p: Pick<SpotCheckpointPolicy['capsule']['interruption'], 'noticeFile'>): boolean => existsSync(dirname(p.noticeFile));

let heardHere: InterruptionNotice | null = null;
/** What a body heard from its cloud itself: a server whose watch wrote no file is leaving all the same. */
export const hearHere = (n: InterruptionNotice | null): void => { heardHere = n; };
/** Is the machine this runs on being taken back? No policy, no notice = no. */
export function serverLeaves(): boolean {
  if (heardHere) return true;   // the machine goes with this process
  try { return readNoticeFile(loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '..', '..'))).capsule.interruption) !== null; } catch { return false; }
}

/** The reason of the last copy of a body that is no longer there. Only with this word may its goal start elsewhere while the server still runs. */
export const STOPPED = 'interruption-notice stopped';
/** A notice stopped the body but the workspace cannot yet be proved free of processes. */
export const QUIESCENCE_UNCONFIRMED = 'ended unfinished: workspace quiescence unconfirmed; wait for host loss';
/** The batch heard the notice before this goal had a body: there is nothing to save, and nothing to wait for. */
export const NOT_STARTED = 'infra_interrupted: this server is being taken back, the goal did not start';
/** Shell: true once no process has its working folder below `$1`, asked for `$2` seconds. A tool can outlive the body that started it, also with
 *  another parent, so the folder is asked and not the body. A list that was not read is never «quiet»: the asking shell must be in it with its own
 *  folder, and on Linux so must every live process of this user (a login's own sshd, systemd, (sd-pam), ssh-agent and the sftp-server of a file copy never show theirs: on 12-23 one copy from HQ kept a stopped body «at work» for its whole minute, nor does one with another user's or group's
 *  rights, as sudo or the server's own notice watch: a body does no work as those). */
export const QUIET = `quiet() { d=$(cd "$1" 2>/dev/null && pwd -P) || return 1; n=$2
  while :; do
    if [ -d /proc/self ]; then
      ours=$(grep -sE '^(Name|State|Uid|Gid):' /proc/[0-9]*/status | awk -v u="$(id -u)" -v g="$(id -g)" '{ split($1, a, "/"); p = a[3] } $1 ~ /Name:$/ { name[p] = $2 } $1 ~ /State:$/ { state[p] = $2 } $1 ~ /Uid:$/ && $2 == u && $3 == u { own[p] = 1 } $1 ~ /Gid:$/ && $2 != g { delete own[p] } END { for (p in own) if (state[p] != "Z" && name[p] !~ /^(sshd.*|systemd|[(]sd-pam[)]|sftp-server|ssh-agent)$/) print p }')
      seen=$(ls -l /proc/[0-9]*/cwd 2>/dev/null); me="/proc/$$/cwd -> /"
      case " $(echo $ours) " in *" $$ "*) ;; *) me=unread;; esac
      if [ -n "\${LEFT:-}" ]; then seen=$(printf '%s\\n' "$seen" | grep -vE "/proc/($LEFT)/cwd "); ours=$(printf '%s\\n' $ours | grep -vxE "$LEFT"); fi   # see quietCheckouts
      for p in $ours; do case "$seen" in *"/proc/$p/cwd -> "*) continue;; esac   # one that is just ending shows no folder: it is asked again by itself
        if l=$(readlink "/proc/$p/cwd"); then case "$l" in "$d"*) me=busy;; esac
        else case "$(grep -s '^State:' "/proc/$p/status")" in ''|*Z*|*X*) ;; *) me=unread;; esac; fi; done
    else seen=$(lsof -a -d cwd -Fpn 2>/dev/null); me="p$$
fcwd
n/"; fi
    case "$seen" in *"$d"*) ;; *"$me"*) return 0;; esac
    [ "$n" -gt 0 ] || return 1; n=$((n-1)); sleep 1
  done; }`;
/** Shell: true when nothing works in any checkout of the repository at `repo` (a batch's bodies each have one). What a cut-off test left there
 *  `leftoverSec` ago or longer is not work (leftover-processes.ts); 0 = everything is. */
export const quietCheckouts = (repo: string, leftoverSec = 0): string => `(${QUIET}
  LEFT=$(ps -eo pid=,ppid=,etimes=,comm= 2>/dev/null | awk -v old=${Math.round(leftoverSec)} '${LEFTOVER_AWK}' | paste -sd '|' -)
  all=$(git -C ${repo} worktree list --porcelain) && [ -n "$all" ] || exit 1
  printf '%s\\n' "$all" | sed -n 's/^worktree //p' | while IFS= read -r w; do [ ! -d "$w" ] || quiet "$w" 2 || exit 1; done)`;
export const folderQuiet = (folder: string, sec: number): Promise<boolean> =>
  new Promise(done => execFile('bash', ['-c', `${QUIET}; quiet "$0" ${sec}`, folder], { cwd: '/', timeout: (sec + 20) * 1000 }, // 출처: quiet_sec plus one slow look at a loaded server; no answer = not quiet
    error => done(!error)));
export const bodyStopped = (reason: string | null | undefined): boolean => !!reason?.startsWith(STOPPED);

type FetchLike = (url: string, init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
/** The watch's file, then one IMDSv2 read (token PUT → instance-action GET) · not on EC2 / no notice / any failure = null (never throws). */
export async function pollInterruption(p: SpotCheckpointPolicy['capsule']['interruption'], fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<InterruptionNotice | null> {
  const told = readNoticeFile(p);
  if (told) return told;
  const signal = AbortSignal.timeout(p.timeoutMs);
  try {
    const t = await fetchImpl(p.tokenUrl, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': String(p.tokenTtlS) }, signal });
    if (t.status !== 200) return null;
    const token = (await t.text()).trim();
    const r = await fetchImpl(p.actionUrl, { headers: { 'X-aws-ec2-metadata-token': token }, signal });
    return r.status === 200 ? parseInstanceAction(await r.text()) : null;
  } catch { return null; }
}

// ── the capsule supervisor loop ──────────────────────────────────────────────────────────────────────────────────────
export interface CheckpointerTimers {
  every(ms: number, fn: () => void): () => void;
}
const realTimers: CheckpointerTimers = { every: (ms, fn) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t); } };

/**
 * Run while a ship-mode capsule works: snapshot every `every_min` · poll the interruption notice every `poll_s` and snapshot at once
 * (forced, reason `interruption-notice action=… time=…`) the first time it appears. Returns the stop function.
 */
export function startCapsuleCheckpointer(input: {
  readonly policy: SpotCheckpointPolicy['capsule'];
  readonly snapshot: (reason: string, force: boolean) => SnapshotResult;
  readonly poll: () => Promise<InterruptionNotice | null>;
  readonly emit: (line: string) => void;
  readonly timers?: CheckpointerTimers;
  /** the notice is here, whether or not its copy was made */
  readonly onNotice?: () => void;
}): { stop(): void; noticed(): InterruptionNotice | null } {
  const timers = input.timers ?? realTimers;
  let notice: InterruptionNotice | null = null, heard: InterruptionNotice | null = null;
  let polling = false;
  let stopped = false;
  const take = (reason: string, force: boolean) => {
    if (stopped) return;   // a poll answer that lands after the capsule ended never touches its (removed) checkout
    const r = input.snapshot(reason, force);
    if (force && !r.head) notice = null; // retry until the private ref is durable
    if (r.head || r.line.includes(' dropped ') || r.line.startsWith('checkpoint failed') || r.line.startsWith('checkpoint refused')) input.emit(r.line);
  };
  const stopSnap = timers.every((onSpot(input.policy.interruption) ? input.policy.everyMinSpot : input.policy.everyMin) * 60_000, () => take('interval', false));
  const stopPoll = timers.every(input.policy.interruption.pollS * 1000, () => {
    if (notice || polling) return;
    polling = true;
    void input.poll().then((n) => {
      polling = false;
      if (!n || notice || stopped) return;
      const first = !heard;
      notice = heard = n;
      if (first) {
        input.emit(`INTERRUPTION-NOTICE action=${n.action} time=${n.time}`);
        input.onNotice?.();
      }
      try { take(`interruption-notice action=${n.action} time=${n.time}`, true); }
      catch (error) { notice = null; input.emit(`checkpoint failed: ${String(error).slice(0, 200)}`); }
    }, () => { polling = false; });
  });
  return { stop: () => { stopped = true; stopSnap(); stopPoll(); }, noticed: () => heard };
}

/** Live wiring for a capsule: git in `checkout()` (re-picked each snapshot — the graph engine commits in its nested checkout) with a
 *  private index file under the OS temp dir. */
export function liveCapsuleSnapshot(input: { readonly goalId: string; readonly baseSha: string; readonly refPrefix: string; readonly neverCopy?: readonly string[]; readonly checkout: () => string; readonly note?: () => string | null }):
  { snapshot(reason: string, force: boolean): SnapshotResult; dispose(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-ckpt-'));
  return {
    snapshot: (reason, force) => {
      const cwd = input.checkout();
      const git: CheckpointGit = (args, env = {}) => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, env: { ...process.env, ...env } });
      rmSync(join(dir, 'index'), { force: true });
      return snapshotCheckpoint({ goalId: input.goalId, baseSha: input.baseSha, reason, refPrefix: input.refPrefix, git, tmpIndex: join(dir, 'index'), force, neverCopy: input.neverCopy, note: input.note });
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
