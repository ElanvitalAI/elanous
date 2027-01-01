import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CanaryPublication } from '../kit/pr-steward/fleet-canary.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { appendLedger, GH_DOOR_ENV, governGhRun, governGhRunAsync, governorWho, ledgerWho, liveGhGovernorDeps, type GovernorDeps, type RawGhRun } from '../kit/gh-governor/index.js';
import { landTrainStampDecision, landTrainStampLine } from '../kit/gh-governor/land-train-stamp.js';
import { injectPrCreateAttribution, resolveAuthorFingerprint } from '../kit/land-attribution/index.js';
import { planPrCreateSupersede, readCachedOpenPrs, type FingerprintPrInput } from '../kit/pr-aging/dup-supersede.js';
import { appendGateRow, gateRowOf, liveCreateGatePolicy, planPrCreateGate } from '../kit/pr-steward/create-gate.js';
import { injectPrCreateScreenProof, type CaptureDevice } from '../worker/pr-screen-proof.js';
import { writeCliStderr } from './cli-stderr.js';
import { localGhAnswer, snapshotFileOpenPrs } from '../kit/gh-proxy/local-answer.js';
import { snapshotViewPrs } from '../kit/gh-proxy/view-prs.js';
import { liveGhProxyPolicy } from '../kit/gh-proxy/policy.js';
import { liveJq, prRestAnswer, prRestPlan, prVerbsGoRest, type PrRestPlan, type RestRun } from '../kit/gh-proxy/pr-verbs-rest.js';

const LF = 0x0a;
const MAX_GH_RETRY_ATTEMPTS = 3;

function asBuffer(chunk: Buffer | string | null | undefined): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === 'string') return Buffer.from(chunk);
  return Buffer.alloc(0);
}

function commandLabel(args: string[]): string {
  const parts: string[] = [];
  for (const arg of args) {
    if (arg.startsWith('-')) break;
    parts.push(arg);
    if (parts.length === 2) break;
  }
  return parts.join(' ') || '(none)';
}

function optionValue(args: string[], names: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    for (const name of names) {
      if (arg === name) return args[index + 1];
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
  return undefined;
}

function requestMethod(args: string[]): string | undefined {
  const separated = optionValue(args, ['--method', '-X']);
  if (separated !== undefined) return separated.toUpperCase();
  const combined = args.find((arg) => /^-X.+/.test(arg));
  return combined?.slice(2).toUpperCase();
}

function hasImplicitPostField(args: string[]): boolean {
  return args.some((arg) => (
    arg === '-f'
    || arg === '-F'
    || arg.startsWith('-f')
    || arg.startsWith('-F')
    || arg === '--raw-field'
    || arg.startsWith('--raw-field=')
    || arg === '--field'
    || arg.startsWith('--field=')
    || arg === '--input'
    || arg.startsWith('--input=')
  ));
}

function isReadOnlyGhCall(args: string[]): boolean {
  const method = requestMethod(args);
  if (method !== undefined) return method === 'GET' || method === 'HEAD';
  if (hasImplicitPostField(args)) return false;
  return args[0] === 'api' || (args[0] === 'pr' && args[1] === 'list');
}

/** Transient = worth an immediate retry. ⛔ A rate limit is NOT (GH-BUDGET-GOVERNOR 11-28): three instant retries per caller on a
 *  secondary limit were the storm — the governor's global cooldown answers it instead (kit/gh-governor). */
function isTransientGhError(output: Buffer): boolean {
  const text = output.toString('utf8');
  if (/rate limit|abuse detection|too quickly|\b429\b/i.test(text)) return false;
  return /\b(?:408|500|502|503|504)\b|timeout|temporar(?:y|ily)|connection reset|network.*(?:error|unreachable)/i.test(text);
}

function itemCount(stdout: Buffer): number | undefined {
  const text = stdout.toString('utf8').trim();
  if (!text) return 0;
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.length;
  } catch {
    // Non-JSON output is counted as non-empty lines below.
  }
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
}

function limitValue(args: string[]): number | undefined {
  const separated = optionValue(args, ['--limit', '-L']);
  const raw = separated ?? args.find((arg) => /^-L\d+$/.test(arg))?.slice(2);
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

type AuxiliaryFailureSignature = {
  label: string;
  /** Local branch deletion is separate from the remote pull-request merge operation. */
  pattern: RegExp;
};

const AUXILIARY_FAILURE_SIGNATURES: readonly AuxiliaryFailureSignature[] = [
  {
    label: 'local-branch-delete',
    // Local branch deletion is separate from the remote pull-request merge operation.
    pattern: /failed to delete local branch\b/i,
  },
];

function auxiliaryFailureSignature(stderr: Buffer): AuxiliaryFailureSignature | undefined {
  return AUXILIARY_FAILURE_SIGNATURES.find(({ pattern }) => pattern.test(stderr.toString('utf8')));
}

function outcomeName(result: GhCliResult): 'ok OUTPUT' | 'ok EMPTY' | 'ok MAYBE_TRUNCATED' | 'FAILED' {
  if (!result.ok) return 'FAILED';
  if (result.maybeTruncated) return 'ok MAYBE_TRUNCATED';
  return (result.itemCount ?? (result.stdout.length === 0 ? 0 : 1)) === 0 ? 'ok EMPTY' : 'ok OUTPUT';
}

function statusLine(label: string, result: GhCliResult, auxiliaryFailure?: AuxiliaryFailureSignature): string {
  const outcome = outcomeName(result);
  if (outcome === 'FAILED' && auxiliaryFailure) return `[gh] ${label} PARTIAL_OUTCOME primary-outcome=UNCONFIRMED auxiliary-failure=${auxiliaryFailure.label} rc=${result.exitCode}`;
  if (outcome === 'FAILED') return `[gh] ${label} FAILED rc=${result.exitCode}`;
  if (outcome === 'ok MAYBE_TRUNCATED') return `[gh] ${label} ok MAYBE_TRUNCATED limit=${result.limit} count=${result.itemCount} rc=0`;
  return `[gh] ${label} ${outcome} rc=0`;
}

export type GhCliResult = {
  ok: boolean;
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  maybeTruncated: boolean;
  itemCount?: number;
  limit?: number;
  /** GH-BUDGET-GOVERNOR: the door refused without calling GitHub (global cooldown · seat budget). */
  refused?: 'cooldown' | 'budget';
};

function ghResult(args: string[], stdout: Buffer, stderr: Buffer, status: number | null, refused?: 'cooldown' | 'budget'): GhCliResult {
  const exitCode = status ?? 1;
  const count = itemCount(stdout);
  const limit = limitValue(args);
  return {
    ok: exitCode === 0,
    exitCode,
    stdout,
    stderr,
    maybeTruncated: exitCode === 0 && limit !== undefined && count !== undefined && count === limit,
    ...(count === undefined ? {} : { itemCount: count }),
    ...(limit === undefined ? {} : { limit }),
    ...(refused ? { refused } : {}),
  };
}

/** One retry decision for both the blocking and the async gateway. A governor refusal is never retried. */
function shouldRetry(args: string[], attempt: number, run: RawGhRun & { refused?: string }): boolean {
  const exitCode = run.status ?? 1;
  return !(run.refused || exitCode === 0 || !isReadOnlyGhCall(args) || attempt === MAX_GH_RETRY_ATTEMPTS || !isTransientGhError(Buffer.concat([run.stderr, run.stdout])));
}

const inGitRepo = (folder: string): boolean => {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, '.git')) || (existsSync(join(at, 'HEAD')) && existsSync(join(at, 'objects')))) return true;
    if (dirname(at) === at) return false;
  }
};
const REPO_READS: Record<string, readonly string[]> = { pr: ['view', 'list', 'diff', 'checks', 'status'], issue: ['view', 'list', 'status'], run: ['view', 'list'],
  release: ['view', 'list'], label: ['list'], workflow: ['view', 'list'], repo: ['view'] };
/**
 * GH-DOOR-READS-FROM-HQ — a tick of HQ stands in the install folder and the nexus in `/`: gh finds no repository there, and a question about a PR
 * failed without a word (12-24: the author of 99 of 100 PRs, whether a PR is still open, whether a review has come).
 * A read that names no repository is asked from the HQ repository. Never on a machine without one, never from inside another repository, and never
 * for a call that writes: that one fails as before.
 */
export function ghReadFolder(args: readonly string[], env: NodeJS.ProcessEnv = process.env, from = process.cwd(), hq?: string): string | undefined {
  if (env.GH_REPO || args.some(a => a === '-R' || a === '--repo' || a.startsWith('--repo=') || /^-R./.test(a))) return undefined;
  if (args[0] === 'api' ? !isReadOnlyGhCall([...args]) || !args.some(a => a.includes('{owner}') || a.includes('{repo}')) : !REPO_READS[args[0] ?? '']?.includes(args[1] ?? '')) return undefined;
  if (inGitRepo(from)) return undefined;
  const repo = hq ?? (require('../release-loop/green-triage.js') as typeof import('../release-loop/green-triage.js')).HQ_REPO_DIR;
  if (!existsSync(join(repo, 'HEAD')) && !existsSync(join(repo, '.git'))) return undefined;
  debug.log('gh-cli', 'folder-filled', { command: commandLabel([...args]), from });
  return repo;
}

/** Where one gh child runs: cwd / env (GH_REPO) / timeout / binary (the land graph's LAND_GRAPH_GH test shim). */
export interface GhRunOptions { singleAttemptActor?: string; caller?: string; canary?: CanaryPublication; screenProofDevice?: CaptureDevice; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; bin?: string }

/** The governor of this process (kit/gh-governor · graphs/policies/gh-governor.yaml) · null = policy unreadable → pass-through. */
export function liveGhGovernor(): GovernorDeps | null {
  return liveGhGovernorDeps();
}

/** GH-PROXY-LAYER: every gh child of this gateway carries the door marker, so a gh shim first on PATH (bin/gh-shim/gh) execs
 *  the real gh at once instead of governing the same call a second time. */
function doorEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  return { ...(env ?? process.env), [GH_DOOR_ENV]: '1' };
}

/** PR-STEWARD-ELAN create gate answer · null = pass (create as before). A refusal and a route both exit 1 with one stderr line and
 *  create nothing: a route names the open PR of the cell (`open #N`) and its ledger row binds this branch to it as a proposal — the
 *  caller never mistakes another PR for its own (no URL on stdout: fleet ship / pr-manager would queue work on a head that is not that PR's). */
function createGateAnswer(args: string[], author: { runtime: string | null; run: string | null; seat: string | null },
  stateRoot: string | null, openPrs: readonly FingerprintPrInput[], cwd: string, env: NodeJS.ProcessEnv, canary?: CanaryPublication): GhCliResult | null {
  // null = unreadable → planPrCreateGate refuses an agent's create (fail closed · review r2) · ELANOUS_PR_STEWARD_POLICY = another file (scenes)
  const policy = liveCreateGatePolicy(env.ELANOUS_PR_STEWARD_POLICY || undefined);
  // review r1: without `--head` gh opens the checkout's current branch — the gate judges (and records) that branch
  const hasHead = args.some(a => a === '--head' || a === '-H' || a.startsWith('--head='));
  const branch = hasHead ? null : (() => {
    const r = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5_000 }); // Source: one local ref read.
    const b = r.status === 0 ? String(r.stdout ?? '').trim() : '';
    return b && b !== 'HEAD' ? b : null;
  })();
  const d = planPrCreateGate({ args, openPrs, author, policy, env, canary, currentBranch: branch });
  const row = stateRoot ? gateRowOf(args, d, author, new Date(), branch) : null;
  if (row && stateRoot) appendGateRow(stateRoot, policy, row);
  if (d.kind === 'pass') return null;
  const line = d.kind === 'refuse'
    ? `[pr-steward] create refused: ${d.why}`
    : `[pr-steward] create routed to open #${d.pr}: ${d.why}`;
  return ghResult(args, Buffer.alloc(0), Buffer.from(`${line}\n`), 1);
}

/** Executes gh through the governed retry gateway and returns its raw stdout with outcome metadata. */
/** GH-PR-VERBS-REST: the REST form of one `gh pr …` for this gateway · null = plain gh. A named binary (a test's fake gh) keeps its argv.
 *  Not through the shim's read cache, as before: landing compares live heads here, and a 20 s old head would land the wrong commit. */
const restPlanOf = (args: readonly string[], opts: Pick<GhRunOptions, 'bin' | 'cwd'>, governor: GovernorDeps | null): PrRestPlan | null =>
  !opts.bin && prVerbsGoRest(liveGhProxyPolicy()?.shim.prVerbsOverRest, governor)
    ? prRestPlan(args, { jq: liveJq, read: f => readFileSync(resolve(opts.cwd ?? process.cwd(), f), 'utf8') }) : null;
type GovernedRun = RawGhRun & { refused?: 'cooldown' | 'budget' };
const restRun = (r: GovernedRun): RestRun => ({ status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr });

/** One gh call through the governed door as text: stdout (utf8) · throws (exit code ⊕ stderr head) when gh failed. */
export function ghDoorText(args: readonly string[], timeoutMs: number): string {
  const r = runGhCliWithResult([...args], { timeoutMs });
  if (!r.ok) throw new Error(`gh ${args.slice(0, 2).join(' ')} exit ${r.exitCode}: ${r.stderr.toString('utf8').slice(0, 200)}`);
  return r.stdout.toString('utf8');
}

export function runGhCliWithResult(args: string[], given: GhRunOptions = {}): GhCliResult {
  const filled = given.cwd ? undefined : ghReadFolder(args, given.env), opts = filled ? { ...given, cwd: filled } : given;
  const base = liveGhGovernor();
  // One reserved read = one accounted attempt, even on transient transport errors.
  if (opts.singleAttemptActor && !base) throw new Error('GitHub governor unavailable');
  const live = opts.singleAttemptActor && base ? { ...base, actor: opts.singleAttemptActor, requireLedger: true } : base;
  const governor = live && opts.caller ? { ...live, caller: opts.caller } : live;
  // GH-QUOTA-BURN-1204: a read git (or the shared open-PR snapshot) answers exactly never reaches GitHub (kit/gh-proxy/local-answer.ts).
  if (!opts.bin) {
    const local = localGhAnswer(args, opts.cwd ?? process.cwd(), governor
      ? { openPrs: snapshotFileOpenPrs(governor.stateRoot, governor.now(), governor.policy.snapshot.staleMaxSec * 1000),
          // Read an existing snapshot only: a single view must not block on a full snapshot refresh.
          viewPrs: snapshotViewPrs(governor, null) } : {});
    if (local) {
      if (governor) { try { appendLedger(governor, { ...ledgerWho(governor), k: 'rest', w: 0, l: local.label, o: 'cache' }); } catch { /* bookkeeping */ } }
      return ghResult(args, local.stdout, Buffer.alloc(0), local.status);
    }
  }
  // MAIN-PROTECT-LAND-STAMP: a train merge stamps its head first (main's required status) · a stamp write by anyone else is refused.
  const stamp = landTrainStampDecision(governor?.policy, governor ? governorWho(governor).actor : '', args);
  if (stamp.kind === 'refuse') return ghResult(args, Buffer.alloc(0), Buffer.from(`${stamp.message}\n`), 1);
  let stampNote = Buffer.alloc(0);
  if (stamp.kind === 'stamp') {
    const s = governGhRun(governor, stamp.args, () => {
      const r = spawnSync(opts.bin ?? 'gh', stamp.args, { maxBuffer: Infinity, ...(opts.cwd ? { cwd: opts.cwd } : {}), env: doorEnv(opts.env), timeout: 60_000 }); // Source: one REST write.
      return { stdout: asBuffer(r.stdout), stderr: Buffer.concat([asBuffer(r.stderr), r.error ? Buffer.from(String(r.error)) : Buffer.alloc(0)]), status: r.status };
    });
    const ok = (s.status ?? 1) === 0 && !s.refused;
    stampNote = Buffer.from(landTrainStampLine(stamp, ok, ok ? '' : (s.refused ?? s.stderr.toString('utf8'))));
  }
  const isPrCreate = args[0] === 'pr' && args[1] === 'create';
  const env = opts.env ?? process.env;
  const author = isPrCreate ? resolveAuthorFingerprint({ cwd: opts.cwd ?? process.cwd(), env }) : null;
  const createStateRoot = isPrCreate ? (env.ELANOUS_STATE_DIR ?? (!opts.bin ? effectiveInstanceRoot() : null)) : null;
  const cachedOpenPrs = createStateRoot
    ? readCachedOpenPrs(createStateRoot).map(p => ({
        pr: p.number, title: p.title, body: p.body, headRef: p.headRefName, labels: (p.labels ?? []).map(l => l.name),
      }))
    : [];
  // PR-STEWARD-ELAN create gate (12-19): no cell id → refused · an open PR of the same cell → that PR, no new one (snapshot only).
  //   A test's fake gh (opts.bin) is not gated unless it asks (ELANOUS_PR_CREATE_GATE=on).
  if (isPrCreate && author && (!opts.bin || env.ELANOUS_PR_CREATE_GATE === 'on')) {
    const gate = createGateAnswer(args, author, createStateRoot, cachedOpenPrs, opts.cwd ?? process.cwd(), env, opts.canary);
    if (gate) return gate;
  }
  const prAttribution = isPrCreate && author
    ? injectPrCreateAttribution(args, author)
    : { args, cleanup: () => {}, injected: false };
  const supersedeStateRoot = isPrCreate && env.ELANOUS_DISABLE_DUP_PR_SUPERSEDE !== '1' ? createStateRoot : null;
  const prSupersede = supersedeStateRoot
    ? planPrCreateSupersede(prAttribution.args, cachedOpenPrs)
    : { args: prAttribution.args, cleanup: () => {}, injected: false, supersedes: [] as number[], fingerprint: null };
  const timeoutMs = opts.timeoutMs ?? (args[0] === 'pr' && args[1] === 'view' && governor
    ? governor.policy.snapshot.waitForRefresherSec * 1000 : undefined);
  const once = (argv: string[]): GovernedRun => governGhRun(governor, argv, () => {
    const result = spawnSync(opts.bin ?? 'gh', argv, { maxBuffer: Infinity, ...(opts.cwd ? { cwd: opts.cwd } : {}), env: doorEnv(opts.env), ...(timeoutMs ? { timeout: timeoutMs } : {}) });
    return { stdout: asBuffer(result.stdout), stderr: Buffer.concat([asBuffer(result.stderr), result.error ? Buffer.from(String(result.error)) : Buffer.alloc(0)]), status: result.status };
  });
  const prScreenProof = isPrCreate
    ? injectPrCreateScreenProof(prSupersede.args, {
        cwd: opts.cwd ?? process.cwd(),
        env,
        ...(opts.screenProofDevice ? { device: opts.screenProofDevice } : {}),
        gh: argv => {
          const r = once(argv);
          return { ok: (r.status ?? 1) === 0 && !r.refused, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') };
        },
      })
    : { args: prSupersede.args, cleanup: () => {}, attached: false, proof: null, reason: 'not-pr-create' };
  let effectiveArgs = prScreenProof.args;
  if (prScreenProof.attached && prScreenProof.verifyBeforeCreate && !prScreenProof.verifyBeforeCreate().ok) {
    effectiveArgs = prSupersede.args;
  }
  let last: RawGhRun & { refused?: 'cooldown' | 'budget' } = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), status: null };
  try {
    for (let attempt = 1; attempt <= MAX_GH_RETRY_ATTEMPTS; attempt++) {
      const plan = restPlanOf(effectiveArgs, opts, governor);
      let answer: RestRun | null = null; let refused: GovernedRun['refused'];
      if (plan) {
        const done: RestRun[] = [];
        try {
          for (let argv = plan.next(done); argv; argv = plan.next(done)) {
            const r = once(argv); refused = r.refused; done.push(restRun(r));
            if (r.status !== 0) break;
          }
        } finally { plan.cleanup(); }
        answer = prRestAnswer(plan, done);
      }
      last = answer ? { ...answer, ...(refused ? { refused } : {}) } : once(effectiveArgs);
      if (opts.singleAttemptActor || !shouldRetry(effectiveArgs, attempt, last)) break;
    }
  } finally {
    prScreenProof.cleanup();
    prSupersede.cleanup();
    prAttribution.cleanup();
  }
  // TRIAGE-DUP-EVIDENCE (12-03): PR creation never closes an older same-cell PR — same cell is not duplicate work and the new
  // PR's files are not known here. The body note above names it; the PR triage closes only on duplicate evidence.
  return ghResult(effectiveArgs, last.stdout, stampNote.length ? Buffer.concat([stampNote, last.stderr]) : last.stderr, last.status, last.refused);
}

function spawnGh(args: string[], cwd?: string, timeout?: number): Promise<{ stdout: Buffer; stderr: Buffer; status: number | null }> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let child: ReturnType<typeof spawn>;
    try { child = spawn('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], env: doorEnv(undefined), ...(timeout ? { timeout, killSignal: 'SIGKILL' as const } : {}), ...(cwd ? { cwd } : {}) }); }
    catch (e) { resolve({ stdout: Buffer.alloc(0), stderr: Buffer.from(String(e)), status: null }); return; }
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
    child.once('error', (e) => resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat([...err, Buffer.from(String(e))]), status: null }));
    child.once('close', (code) => resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err), status: code }));
  });
}

/** Every issue-comment row of one PR, read through the governed door (all pages: `--paginate --slurp` flattened).
 *  The one place callers read a PR's comment history — heavy-reader modules (land-graph-cli) never spell `--paginate` themselves
 *  (ratchet: src/kit/gh-governor/gh-governor.test.ts «heavy readers go through the one door»). Throws on a failed or refused read. */
export function readIssueCommentRows(slug: string, pr: number, opts: GhRunOptions = {}): unknown[] {
  const res = runGhCliWithResult(['api', '--paginate', '--slurp', `repos/${slug}/issues/${pr}/comments?per_page=100`], opts);
  if (!res.ok) throw new Error(`gh comments #${pr}: exit ${res.exitCode}${res.refused ? ` (${res.refused})` : ''}`);
  const pages = JSON.parse(res.stdout.toString('utf8')) as unknown;
  return Array.isArray(pages) ? pages.flat() : [];
}

/** Same gateway without blocking the event loop — for daemon request handlers. */
/** `opts.cwd` = the repo gh resolves `{owner}/{repo}` in (TRAIN-SERVE-LOOP-STARVE: the serve reads LAND_TRAIN_REPO, not its own cwd). */
export async function runGhCliWithResultAsync(args: string[], given: Pick<GhRunOptions, 'cwd' | 'timeoutMs'> & { singleAttempt?: boolean } = {}): Promise<GhCliResult> {
  const filled = given.cwd ? undefined : ghReadFolder(args), opts = filled ? { ...given, cwd: filled } : given;
  const governor = liveGhGovernor();
  // MAIN-PROTECT-LAND-STAMP: the same decision as the blocking gateway (refuse a hand's stamp write · a train merge stamps first).
  const stamp = landTrainStampDecision(governor?.policy, governor ? governorWho(governor).actor : '', args);
  if (stamp.kind === 'refuse') return ghResult(args, Buffer.alloc(0), Buffer.from(`${stamp.message}\n`), 1);
  let stampNote = Buffer.alloc(0);
  if (stamp.kind === 'stamp') {
    const s = await governGhRunAsync(governor, stamp.args, () => spawnGh(stamp.args, opts.cwd));
    const ok = (s.status ?? 1) === 0 && !s.refused;
    stampNote = Buffer.from(landTrainStampLine(stamp, ok, ok ? '' : (s.refused ?? s.stderr.toString('utf8'))));
  }
  let last: RawGhRun & { refused?: 'cooldown' | 'budget' } = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), status: null };
  for (let attempt = 1; attempt <= MAX_GH_RETRY_ATTEMPTS; attempt++) {
    const once = (argv: string[]): Promise<GovernedRun> => governGhRunAsync(governor, argv, () => spawnGh(argv, opts.cwd, opts.timeoutMs));
    const plan = restPlanOf(args, opts, governor);
    let answer: RestRun | null = null; let refused: GovernedRun['refused'];
    if (plan) {
      const done: RestRun[] = [];
      try {
        for (let argv = plan.next(done); argv; argv = plan.next(done)) {
          const r = await once(argv); refused = r.refused; done.push(restRun(r));
          if (r.status !== 0) break;
        }
      } finally { plan.cleanup(); }
      answer = prRestAnswer(plan, done);
    }
    last = answer ? { ...answer, ...(refused ? { refused } : {}) } : await once(args);
    if (opts.singleAttempt || !shouldRetry(args, attempt, last)) break;
  }
  return ghResult(args, last.stdout, stampNote.length ? Buffer.concat([stampNote, last.stderr]) : last.stderr, last.status, last.refused);
}

/** Executes gh while preserving its byte streams and appending a pipe-visible outcome.
 *  ⛔⭐⭐ **재시도·절단 판정을 «다시 쓰지 않는다»** — `runGhCliWithResult` 를 그대로 탄다(2026-08-09).
 *    초판은 같은 spawn·재시도 루프를 «둘»로 복제해 뒀고, 그러면 한쪽만 고쳐질 때 조용히 갈린다. */
export function runGhCli(args: string[]): void {
  const startedAt = performance.now();
  const result = runGhCliWithResult(args);
  const { stdout, stderr, exitCode } = result;
  const label = commandLabel(args);
  const outcome = outcomeName(result);
  const auxiliaryFailure = exitCode === 0 ? undefined : auxiliaryFailureSignature(stderr);

  if (stdout.length) process.stdout.write(stdout);
  const stderrChunks: Buffer[] = [];
  if (stderr.length) stderrChunks.push(stderr);
  // ⛔⭐⭐⭐⭐⭐ **상태 줄은 `stderr` 로** — `git-cli.ts` 의 같은 주석이 canonical.
  //   `--json` 산출 뒤에 비-JSON 한 줄이 붙으면 ***모든 JSON 소비자가 죽는다***(`jq: parse error` 실측).
  //   stdout 은 ***원 바이트 그대로만*** 나간다.
  const endsWithoutLf = (buffer: Buffer): boolean => buffer.length > 0 && buffer[buffer.length - 1] !== LF;
  if (endsWithoutLf(stderr)) stderrChunks.push(Buffer.from('\n'));

  stderrChunks.push(Buffer.from(`${statusLine(label, result, auxiliaryFailure)}\n`));
  writeCliStderr({ source: 'gh', exitCode, raw: Buffer.concat(stderrChunks) });
  process.exitCode = exitCode;
  if (auxiliaryFailure) {
    debug.log('gh.cli', 'partial-outcome', {
      subcommand: label,
      exitCode,
      auxiliaryFailure: auxiliaryFailure.label,
    });
  }
  debug.log('gh.cli', 'completed', {
    subcommand: label,
    exitCode,
    ok: result.ok,
    durationMs: Math.round(performance.now() - startedAt),
    outcome,
  });
}
