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
import { withOpsValues, clampOpsNumber } from '../kit/ops-values/reader.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveHostRef, type HostLayout } from './host-layout.js';

export interface SpotCheckpointPolicy {
  readonly capsule: {
    readonly refPrefix: string;
    readonly everyMin: number;
    readonly interruption: { readonly tokenUrl: string; readonly tokenTtlS: number; readonly actionUrl: string; readonly pollS: number; readonly timeoutMs: number };
  };
  readonly hq: {
    /** `~/…` (host layout) — the bare checkpoint store on HQ */
    readonly store: string;
    readonly objectsFrom: string;
    readonly fetchRefPrefix: string;
    readonly everyMin: number;
    readonly noticeEveryMin: number;
    readonly gitSsh: string;
    readonly timeoutSec: number;
    readonly budgetSec: number;
    readonly afterLostMin: number;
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
  const policy: SpotCheckpointPolicy = {
    capsule: {
      refPrefix: prefix(c, 'ref_prefix', 'capsule'), everyMin: num(c, 'every_min', 'capsule', 1),
      interruption: { tokenUrl: str(i, 'token_url', 'capsule.interruption'), tokenTtlS: num(i, 'token_ttl_s', 'capsule.interruption', 1),
        actionUrl: str(i, 'action_url', 'capsule.interruption'), pollS: clampOpsNumber('spot-checkpoint.yaml#capsule.interruption.poll_s', num(i, 'poll_s', 'capsule.interruption', 1)), timeoutMs: num(i, 'timeout_ms', 'capsule.interruption', 100) },
    },
    hq: {
      store, objectsFrom: str(h, 'objects_from', 'hq'), fetchRefPrefix: prefix(h, 'fetch_ref_prefix', 'hq'), everyMin: num(h, 'every_min', 'hq'),
      noticeEveryMin: num(h, 'notice_every_min', 'hq'), gitSsh: str(h, 'git_ssh', 'hq'), timeoutSec: num(h, 'timeout_sec', 'hq', 1),
      budgetSec: num(h, 'budget_sec', 'hq', 1), afterLostMin: num(h, 'after_lost_min', 'hq'), resumeWaitMin: num(h, 'resume_wait_min', 'hq'), resumeRefPrefix: prefix(h, 'resume_ref_prefix', 'hq'), resumePreface: str(h, 'resume_preface', 'hq'),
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
const IDENT = { GIT_AUTHOR_NAME: 'elanous-capsule', GIT_AUTHOR_EMAIL: 'capsule@elanous.invalid', GIT_COMMITTER_NAME: 'elanous-capsule', GIT_COMMITTER_EMAIL: 'capsule@elanous.invalid' };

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
  readonly git: CheckpointGit; readonly tmpIndex: string; readonly force?: boolean;
}): SnapshotResult {
  const { git } = input;
  if (!SAFE_ID.test(input.goalId)) return { ref: null, head: null, line: `checkpoint refused: goal id «${input.goalId}»` };
  const ref = `${input.refPrefix}${input.goalId}`;
  try {
    const head = git(['rev-parse', 'HEAD']).trim();
    const env = { GIT_INDEX_FILE: input.tmpIndex };
    git(['read-tree', 'HEAD'], env);
    git(['add', '-A'], env);
    const tree = git(['write-tree'], env).trim();
    const headTree = git(['rev-parse', 'HEAD^{tree}']).trim();
    const ahead = Number(git(['rev-list', '--count', `${input.baseSha}..HEAD`]).trim() || '0');
    let prevTree = ''; let prevParent = '';
    try { prevTree = git(['rev-parse', '--verify', '-q', `${ref}^{tree}`]).trim(); prevParent = git(['rev-parse', '--verify', '-q', `${ref}^1`]).trim(); } catch { /* first snapshot */ }
    if (!input.force && ahead === 0 && tree === headTree) {
      // the work went back to the base: an older checkpoint would bring back what the capsule undid — drop it
      if (prevTree) { git(['update-ref', '-d', ref]); return { ref: null, head: null, line: `CHECKPOINT ${input.goalId} ref=${ref} dropped (back at base)` }; }
      return { ref: null, head: null, line: 'nothing to checkpoint' };
    }
    // unchanged = the same tree on the same HEAD (a new commit or an amend with the same content is a new checkpoint)
    if (!input.force && prevTree === tree && prevParent === head) return { ref, head: null, line: 'checkpoint unchanged' };
    // always one checkpoint commit on top of HEAD (an empty diff when the work is all committed) — it carries reason ⊕ base to HQ
    const named = git(['commit-tree', tree, '-p', head, '-m', checkpointMessage(input.goalId, input.reason, input.baseSha)], IDENT).trim();
    git(['update-ref', ref, named]);
    if (input.force) git(['update-ref', `refs/heads/park/${input.goalId}/${named.slice(0, 12)}`, named]);
    return { ref, head: named, line: `CHECKPOINT ${input.goalId} ref=${ref} head=${named.slice(0, 12)} reason=${input.reason}` };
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

type FetchLike = (url: string, init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
/** One IMDSv2 read (token PUT → instance-action GET) · not on EC2 / no notice / any failure = null (never throws). */
export async function pollInterruption(p: SpotCheckpointPolicy['capsule']['interruption'], fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<InterruptionNotice | null> {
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
}): { stop(): void; noticed(): InterruptionNotice | null } {
  const timers = input.timers ?? realTimers;
  let notice: InterruptionNotice | null = null;
  let polling = false;
  let stopped = false;
  const take = (reason: string, force: boolean) => {
    if (stopped) return;   // a poll answer that lands after the capsule ended never touches its (removed) checkout
    const r = input.snapshot(reason, force);
    if (force && !r.head) notice = null; // retry until the private ref is durable
    if (r.head || r.line.includes(' dropped ') || r.line.startsWith('checkpoint failed') || r.line.startsWith('checkpoint refused')) input.emit(r.line);
  };
  const stopSnap = timers.every(input.policy.everyMin * 60_000, () => take('interval', false));
  const stopPoll = timers.every(input.policy.interruption.pollS * 1000, () => {
    if (notice || polling) return;
    polling = true;
    void input.poll().then((n) => {
      polling = false;
      if (!n || notice || stopped) return;
      notice = n;
      input.emit(`INTERRUPTION-NOTICE action=${n.action} time=${n.time}`);
      take(`interruption-notice action=${n.action} time=${n.time}`, true);
    }, () => { polling = false; });
  });
  return { stop: () => { stopped = true; stopSnap(); stopPoll(); }, noticed: () => notice };
}

/** Live wiring for a capsule: git in `checkout()` (re-picked each snapshot — the graph engine commits in its nested checkout) with a
 *  private index file under the OS temp dir. */
export function liveCapsuleSnapshot(input: { readonly goalId: string; readonly baseSha: string; readonly refPrefix: string; readonly checkout: () => string }):
  { snapshot(reason: string, force: boolean): SnapshotResult; dispose(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-ckpt-'));
  return {
    snapshot: (reason, force) => {
      const cwd = input.checkout();
      const git: CheckpointGit = (args, env = {}) => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, env: { ...process.env, ...env } });
      rmSync(join(dir, 'index'), { force: true });
      return snapshotCheckpoint({ goalId: input.goalId, baseSha: input.baseSha, reason, refPrefix: input.refPrefix, git, tmpIndex: join(dir, 'index'), force });
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}
