import { PAID_FALLBACK_ENV } from '../kit/resource-facts/paid-fallback-env.js';
import { goalHeading } from '../worker/goal-heading.js';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { atLeast, logWorkLimits, workLimits, WORK_LIMITS_ENV, type WorkLimits } from '../worker/work-limits.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { closeHqRelaySession, makeHqRelayProvider, type RelayClientDeps } from '../llm/brain-relay/client.js';
import { relayTryLoop } from '../llm/brain-relay/cli.js';
import { liveRelayPolicy, parseHqRelayRef } from '../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH } from '../llm/brain-relay/server.js';
import { missionClaimTimes } from '../llm/brain-relay/mission-claim.js';
import { relayUrlHere } from '../llm/brain-relay/serve-facts.js';
import { keyFromCacheOrEnv } from '../config.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { parseLastAnswerPolicy, withLastAnswer } from '../worker/last-answer.js';
import { loadShipToHqPolicy, NOTHING_TO_SHIP, shipLocal } from '../worker/capsule-ship-to-hq.js';
import { missionBlockedJudge, missionRowsJudge } from './mission-blocked.js';
import { ownCommits } from '../worker/capsule-salvage-push.js';
import { renewClaim } from './claim-renewal.js';
import { missionNeedsCommit } from './mission-deliverable.js';
import { acquireRunLock, releaseRunLock, runLockKey, type RunLockOpts } from '../autopilot/mission-run-lock.js';
import type { MissionAgentRunner, MissionOutRecord } from './mission-out.js';
import { contractFromDocument } from '../kit/goal-contract/index.js';

/**
 * Takes the claim of this goal and branch at HQ, for every mission body whatever its brain, and keeps it while the worker lives.
 * Returns what gives it back. Throws only when another living worker has it: an HQ that cannot answer never stops a mission.
 */
export async function holdMissionClaim(record: MissionOutRecord, branch: string, deps: RelayClientDeps = {}, env: MissionEnv = process.env, renewMs?: number): Promise<() => Promise<void>> {
  const contract = contractFromDocument(record.prompt), goal = 'value' in contract ? contract.value.goal : undefined;
  const say = (event: string, detail?: string): void => {
    const row = { missionId: record.missionId, goal: goal ?? null, branch: branch || null, ...(detail ? { detail: detail.slice(0, 240) } : {}) };
    if (deps.log) deps.log(event, row, 'warn'); else debug.log('agent-mission', event, row, { level: 'warn' });
  };
  if (!goal || !branch) { say('mission-claim-none', 'goal or branch unknown'); return async () => {}; }
  // Without its times a claim could not be kept: the mission goes on without one.
  try { renewMs ??= missionClaimTimes().renewMs; } catch (error) { say('mission-claim-none', String(error)); return async () => {}; }
  // The same mission started again is the same owner, and never in its own way.
  const claim = { goal, branch, owner: createHash('sha256').update(record.missionId).digest('hex').slice(0, 36) };
  /** false = another living worker has it. Throws when HQ gave no such answer. */
  const ask = async (action: 'acquire' | 'release', renew = false): Promise<boolean> => {
    const url = (deps.url ?? (() => relayUrlHere(env)))(), token = (deps.token ?? (() => keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN')))();
    if (!url || !token) throw new Error('no relay URL or lease');
    const response = await (deps.fetch ?? fetch)(new URL(`${BRAIN_RELAY_PATH}/mission-claim`, url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...claim, action, ...(renew ? { renew } : {}), capsule: deps.capsuleBase?.() ?? claim.owner }),
    });
    const result = await response.json().catch(() => null) as { ok?: unknown; error?: { code?: unknown } } | null;
    if (response.status === 409 && result?.error?.code === 'mission-claim-conflict') return false;
    if (!response.ok || result?.ok !== true) throw new Error(`HTTP ${response.status}${response.ok ? ', invalid answer' : ''}`);
    return true;
  };
  let held = false, lost = false;
  const acquire = async (renew: boolean): Promise<boolean> => { const got = await ask('acquire', renew); held ||= got; return got; };
  try { if (!await acquire(false)) throw new MissionClaimedError(); }
  catch (error) {
    if (error instanceof MissionClaimedError) throw error;
    say('mission-claim-unheard', `the mission goes on: ${String(error)}`);
  }
  const renewal = renewClaim(() => acquire(true), () => { lost = true; say('mission-claim-lost', 'another worker has it now; this one goes on'); }, renewMs);
  return async () => {
    await renewal.stop();
    if (lost) return;
    // A claim HQ never confirmed is given back too (its answer may have been lost), without a second line.
    try { await ask('release'); } catch (error) { if (held) say('mission-claim-release-failed', String(error)); }
  };
}

/** Another living worker has this goal and branch. */
export class MissionClaimedError extends Error {
  constructor() { super('Another worker is running this goal and branch (HQ mission claim, HTTP 409)'); }
}

const safeHost = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function relayTerminationDetails(result: Awaited<ReturnType<typeof relayTryLoop>>): string {
  const diagnostic = result.termination;
  if (!diagnostic) return '';
  const recent = diagnostic.recentTools.map(tool => `${tool.type}:${tool.exit === null ? 'unknown' : tool.exit}`).join(',') || 'none';
  const label = { 'tool-exhaustion': 'tool-call exhaustion', 'no-work-text': 'no-work text termination', 'no-progress': 'repeated the same calls' }[diagnostic.kind];
  return ` (${label}; turns=${diagnostic.turns}; tool-calls=${diagnostic.toolCalls}; recent-tools=${recent})`;
}
const policyFile = (name: string) => join(import.meta.dir, '../../graphs/policies', name);

export function loadHqRelayMissionPolicy(limits: WorkLimits = workLimits()) {
  const p = parse(readFileSync(policyFile('mission-hq-relay.yaml'), 'utf8'));
  const positive = (key: string): number => {
    const v = p?.[key];
    if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`mission-hq-relay: invalid ${key}`);
    return v;
  };
  const turns = p?.max_turns === null ? Infinity : positive('max_turns');
  if (typeof p?.relay_url_env !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(p.relay_url_env)) {
    throw new Error('mission-hq-relay: invalid relay_url_env');
  }
  if (!Array.isArray(p?.response_diagnostic_words) || !p.response_diagnostic_words.every((word: unknown) => typeof word === 'string' && /^[a-z]+$/.test(word))) {
    throw new Error('mission-hq-relay: invalid response_diagnostic_words');
  }
  return {
    diagnosticWords: new Set<string>(p.response_diagnostic_words),
    diagnosticMaxWords: positive('response_diagnostic_max_words'),
    urlEnv: p.relay_url_env as string,
    slots: positive('max_concurrent_per_spot'),
    turns,
    nudges: Math.min(positive('max_no_commit_nudges'), turns - 1),
    backendAttempts: positive('backend_attempts'),
    toolMs: atLeast(positive('tool_timeout_sec'), 'command_default_sec', limits) * 1000,
    toolMaxMs: Math.max(atLeast(positive('tool_timeout_sec'), 'command_default_sec', limits), limits.command_max_sec ?? 0) * 1000,
    shipMs: positive('ship_timeout_sec') * 1000,
    shipAttempts: positive('ship_attempts'),
    shipRetryMs: positive('ship_retry_sec') * 1000,
    shipWaitMaxMs: positive('ship_wait_max_sec') * 1000,
    shipWaitRetryMs: positive('ship_wait_retry_sec') * 1000,
    hqSlots: positive('max_concurrent_shipments'),
    lastAnswer: parseLastAnswerPolicy(p.last_answer),
  };
}

/** RELAY-SHIP-STAGE-FAIL: the mission's git repository on the spot — an absolute or home path, never `..`. The mission checkout is a
 *  worktree of whatever clone the launcher used (12-21: ~/source/elanous-agent), not the placement's ~/fleet-repo HQ fetched from. */
export const SHIP_REPO = /^(?:~\/|\/)[A-Za-z0-9._/-]+$/;
export const safeShipRepo = (repo: unknown): repo is string => typeof repo === 'string' && SHIP_REPO.test(repo) && !repo.split('/').includes('..');

/** RELAY-MISSION-NO-COMMIT-NUDGE: what a relay brain hears when it answered in prose with nothing in the checkout. */
export const RELAY_NO_COMMIT_NUDGE = 'The checkout has no change and no commit. Your reply text is not applied to any file. Make the change with the WriteFile / EditFile / RunShell tools, run the tests, commit, then answer.';
/** RELAY-EMPTY-END-GOES-ON: HQ's session closed its turn while a command still ran here, so the turn carries neither text nor a call. */
const EMPTY_END = 'Your last turn ended without text. A command you started may have finished here after that, and its output did not reach you.';
export const RELAY_EMPTY_END_NUDGE = `${EMPTY_END} Look at git status, run again what you still need in shorter commands, finish the work, commit, then answer.`;
/** The same for a mission whose answer is the result: it was told that nothing is committed. */
export const RELAY_EMPTY_ANSWER_NUDGE = `${EMPTY_END} Run again what you still need in shorter commands, then answer. Your answer is the result; nothing is committed.`;

type MissionEnv = Record<string, string | undefined>;

function pickEnv(base: MissionEnv, keys: string[]): MissionEnv {
  return Object.fromEntries(keys.filter(key => base[key] !== undefined).map(key => [key, base[key]]));
}

export function relayMissionToolEnv(base: MissionEnv): MissionEnv {
  return pickEnv(base, ['PATH', 'HOME', 'LOGNAME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR',
    'ELANOUS_MISSION_CONTEXT', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_TRACK', 'GIT_COMMITTER_NAME']);
}

export function relayMissionWorkerEnv(base: MissionEnv): MissionEnv {
  return {
    ...relayMissionToolEnv(base),
    ...pickEnv(base, [loadHqRelayMissionPolicy().urlEnv, 'ELANOUS_BRAIN_RELAY_TOKEN', 'ELANOUS_LLM_MODEL', 'ELANOUS_MISSION_RELAY_HOST', WORK_LIMITS_ENV]),
    [PAID_FALLBACK_ENV]: '0',   // it thinks with HQ's subscription through the relay: it never starts to pay by itself
  };
}

interface Shipment {
  host: string;
  branch: string;
  goalId: string;
  expectedHead: string;
  title: string;
  body: string;
  /** the spot's git repository holding `branch` (its common git dir) · absent = an older spot · the placement's repo */
  repo?: string;
}

interface Receipt { head: string; url: string }

/** RELAY-SHIP-STAGE-FAIL: HQ answered and refused — the outcome is KNOWN (no PR was opened by this call). `retryable` = the
 *  refusal can clear by itself (busy · the HQ worker's step failed · 5xx); a 4xx shape/peer refusal never will. */
export class HqShipmentRefused extends Error {
  constructor(readonly code: string, readonly status: number, readonly detail: string | undefined) {
    super(`${code}${detail ? ` (${detail})` : ''}`);
  }
  get retryable(): boolean { return this.status === 429 || this.status >= 500; }
  /** The branch holds nothing that main lacks: no later try ships it. */
  get empty(): boolean { return !!this.detail?.startsWith(NOTHING_TO_SHIP); }
  get hostUnconfirmed(): boolean { return this.status === 403 && this.code === 'shipment-peer-mismatch'; }
}

export interface PendingShipment {
  missionId: string;
  storeRoot?: string;
  host: string;
  branch: string;
  expectedHead: string;
  repo: string;
  title: string;
  body: string;
  outputPath: string;
  targetOutputPath: string;
  enqueuedAt: string;
  expiresAt: string;
  attempts: number;
  state: 'waiting' | 'sending' | 'shipped' | 'failed';
  lastAttemptAt?: string;
  lastError?: string;
  receipt?: Receipt;
  /** an ask that got no answer: HQ may hold the PR. The same ask again returns it, so this is never read as a failure. */
  unanswered?: true;
  /** the relay this mission was given · a sender started again by a status read has no such variable of its own */
  relayUrl?: string;
}

export function defaultShipQueueDir(storeRoot?: string, outputPath?: string): string {
  if (storeRoot) return join(storeRoot, 'agent-missions', 'ship-queue');
  if (outputPath) return join(dirname(outputPath), 'ship-queue');
  return join(tmpdir(), `elanous-mission-ship-queue-${process.getuid?.() ?? 'current'}`);
}

function writeAtomicJson(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  renameSync(tmp, path);
}

function writeReceiptFile(outputPath: string, receipt: Receipt, answer: string): void {
  const tmp = `${outputPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${receipt.url} · ${receipt.head}\n\n${answer}`, { mode: 0o600 });
  renameSync(tmp, outputPath);
}

export function spawnShipmentSender(queueDir: string, env: MissionEnv): void {
  if (!process.argv[1]) return;
  const child = spawn(process.execPath, [process.argv[1], 'mission', '__ship-wait', queueDir], {
    detached: true, stdio: 'ignore', env: relayMissionWorkerEnv(env) as NodeJS.ProcessEnv,
  });
  child.unref();
}

async function sendToHq(input: Shipment, timeout: number, relay: RelayClientDeps): Promise<Receipt> {
  const url = relay.url?.();
  const token = relay.token?.();
  if (!url || !token) throw new Error('HQ relay shipment requires the relay URL and lease');
  const response = await (relay.fetch ?? fetch)(new URL(`${BRAIN_RELAY_PATH}/ship-mission`, url), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, capsule: relay.capsuleBase?.() }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string; detail?: unknown } } | null;
    const detail = typeof body?.error?.detail === 'string' ? body.error.detail.slice(0, 240) : undefined;
    throw new HqShipmentRefused(body?.error?.code ?? `HTTP ${response.status}`, response.status, detail);
  }
  return await response.json() as Receipt;
}

// Shipments targeting the same branch contend even when they have different goals.
// This guard is on shipping only; it is not mission-run admission.
export function acquireHqMissionRunClaim(goalId: string, branch: string, opts?: RunLockOpts): boolean {
  const legacyKey = runLockKey(goalId, branch);
  if (!acquireRunLock(legacyKey, opts)) return false;
  if (acquireRunLock(`hq-shipping-branch:${branch}`, opts)) return true;
  releaseRunLock(legacyKey, opts);
  return false;
}

export function releaseHqMissionRunClaim(goalId: string, branch: string, opts?: RunLockOpts): void {
  releaseRunLock(`hq-shipping-branch:${branch}`, opts);
  releaseRunLock(runLockKey(goalId, branch), opts);
}

export async function shipRelayMissionOnHq(test?: { input: unknown; policy: ReturnType<typeof import('../kit/fleet-conductor/graph-nodes.js').loadFleetConductorPolicy>; cwd: string; gh: typeof import('../git-fs/gh-cli.js').runGhCliWithResult }): Promise<Receipt> {
  if (existsSync(join(getElanousConfigDir(), 'hq', 'WRITE-FREEZE'))) throw new Error('HQ write freeze');
  const input = (test ? test.input : JSON.parse(await Bun.stdin.text())) as Shipment | null;
  if (!input || !safeHost.test(input.host ?? '') || !safeHost.test(input.goalId ?? '') || typeof input.branch !== 'string' || !input.branch ||
      !/^[0-9a-f]{40}$/.test(input.expectedHead ?? '') || typeof input.title !== 'string' || typeof input.body !== 'string' ||
      (input.repo !== undefined && !safeShipRepo(input.repo))) {
    throw new Error('HQ shipping: malformed mission shipment');
  }
  const { liveShipToHq, loadFleetConductorPolicy } = await import('../kit/fleet-conductor/graph-nodes.js');
  const policy = test?.policy ?? loadFleetConductorPolicy();
  if (!acquireHqMissionRunClaim(input.goalId, input.branch)) throw new Error('HQ shipping: mission run already active for this goal and branch');
  try {
    // HQ owns this decision; never accept a sender's claim that its commit needs no check.
    const result = liveShipToHq({ ...input, missionCheck: true }, policy, test?.cwd ?? policy.ship.cwd.replace('{seatState}', seatStateRoot()), test?.gh);
    if (!result.ok) throw new Error(result.detail);
    if (!result.url) throw new Error('HQ shipping: PR URL missing');
    return { head: result.head, url: result.url };
  } finally {
    releaseHqMissionRunClaim(input.goalId, input.branch);
  }
}

/** `ps` pid → ppid for every process (the relay shell's own descendants are found by walking it). */
function processTable(): Map<number, number> {
  const table = new Map<number, number>();
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  for (const line of (ps.stdout ?? '').split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid !== undefined && !Number.isNaN(ppid)) table.set(pid, ppid);
  }
  return table;
}

/** One relay shell tool call. The shell leads its own process group, and its descendants are tracked while it runs (a child
 *  that leaves the group — setsid · setpgid — stays recorded even after the shell exits and it is re-parented). At the deadline
 *  and again when the shell exits, the group and every tracked descendant (with its own group) are killed, so no background
 *  child outlives the tool timeout or the call. Limit: a double fork that completes inside one tracking interval is not seen. */
export function runRelayMissionShell(command: string, opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; trackMs?: number }): Promise<{ exit: number | null; out: string }> {
  const outputCap = 1024 * 1024; // the same 1 MiB the tool output carried before (maxBuffer)
  const trackMs = opts.trackMs ?? 200;
  return new Promise(resolve => {
    let out = '';
    let size = 0;
    let timedOut = false;
    let settled = false;
    const tracked = new Set<number>();
    const child = spawn('sh', ['-c', command], { cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const track = (): void => {
      if (!child.pid) return;
      const table = processTable();
      for (const pid of [...tracked]) if (!table.has(pid)) tracked.delete(pid);
      const tree = new Set<number>([child.pid, ...tracked]);
      for (let grew = true; grew;) {
        grew = false;
        for (const [pid, ppid] of table) if (!tree.has(pid) && tree.has(ppid)) { tree.add(pid); grew = true; }
      }
      tree.delete(child.pid);
      for (const pid of tree) tracked.add(pid);
    };
    const killTree = (): void => {
      track();
      const groups = [child.pid, ...tracked].filter((pid): pid is number => typeof pid === 'number');
      for (const pid of groups) {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* not a group leader, or already gone */ }
        try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
      }
    };
    let poll: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => { poll = setTimeout(() => { track(); if (!settled) schedule(); }, trackMs); };
    const finish = (result: { exit: number | null; out: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(poll);
      killTree();
      resolve(result);
    };
    const take = (chunk: Buffer): void => {
      if (size < outputCap) out += chunk.subarray(0, outputCap - size).toString();
      size += chunk.length;
    };
    child.stdout!.on('data', take);
    child.stderr!.on('data', take);
    const timer = setTimeout(() => { timedOut = true; killTree(); }, opts.timeoutMs);
    schedule();
    // Background children may keep the pipes open after the shell exits — end them so 'close' can follow.
    child.on('exit', () => killTree());
    child.on('error', error => finish({ exit: null, out: `${out}\nShell failed (${String(error)})` }));
    child.on('close', code => finish(code === 0 && !timedOut
      ? { exit: 0, out }
      : { exit: timedOut ? null : code, out: `${out}\nShell failed (${timedOut ? 'timeout' : code ?? 'signal'})` }));
  });
}

/** RELAY-MISSION-BACKEND-FAILOVER (pure): the backends a relay mission tries — the first one, then the relay order AFTER its place
 *  (wrapping), enabled only, never the first again — at most `attempts`. A first backend outside the order = the enabled order. */
export function relayFailoverOrder(relay: { order: readonly string[]; backends: Readonly<Record<string, { enabled: boolean } | undefined>> }, first: string, attempts: number): string[] {
  const at = relay.order.indexOf(first);
  const after = at < 0 ? relay.order : [...relay.order.slice(at + 1), ...relay.order.slice(0, at)];
  return [first, ...after.filter(id => id !== first && relay.backends[id]?.enabled)].slice(0, Math.max(1, attempts));
}

export async function prepareHqRelayMission(record: MissionOutRecord, deps: {
  localBranch?: (branch: string) => void;
  /** Told the model that answered, once it is known. */ answered?: (model: string) => Promise<unknown>;
  /** Told before the same session is asked again: a final answer it already sent is withdrawn. */ goesOn?: () => Promise<void>;
  relay?: RelayClientDeps;
  env?: MissionEnv;
  slotsDir?: string;
  shipQueueDir?: string;
  storeRoot?: string;
  now?: () => number;
  spawnSender?: (queueDir: string) => void;
  /** the hq_relay policy (default: the live LLM pack's) — sims pin order and enabled backends */
  relayPolicy?: ReturnType<typeof liveRelayPolicy>['policy'];
  /** a turn limit instead of the policy's (which has none) */
  turns?: number;
  /** the wait between shipment attempts (sims: no real wait) */
  sleep?: (ms: number) => Promise<void>;
} = {}): Promise<{ readonly blocked: boolean; run: MissionAgentRunner; publish: () => Promise<{ waiting: boolean }>;
  /** the mission's end is written: its shipment entry is done */ settled: () => void;
  /** Did HQ take this mission's work, or may it have? Then its entry stays and a sender finishes it · false = nothing was shipped. */ handOver: () => boolean; release: () => Promise<void> }> {
  const env = deps.env ?? process.env;
  const asShipped = loadHqRelayMissionPolicy(logWorkLimits('mission', env));
  const policy = deps.turns === undefined ? asShipped : { ...asShipped, turns: deps.turns, nudges: Math.min(asShipped.nudges, deps.turns - 1) };
  const model = parseHqRelayRef(env.ELANOUS_LLM_MODEL);
  const relayPolicy = deps.relayPolicy ?? liveRelayPolicy().policy;
  const backend = model?.backend ?? relayPolicy.order.find(id => relayPolicy.backends[id]?.enabled);
  if (!backend) throw new Error('HQ relay mission: no relay backend configured');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(record.missionId)) throw new Error('invalid mission id');

  const host = env.ELANOUS_MISSION_RELAY_HOST ?? hostname().split('.')[0]!;
  if (!safeHost.test(host)) throw new Error('HQ relay mission: invalid worker host');
  const relayOptions: RelayClientDeps = {
    url: () => relayUrlHere({ ELANOUS_BRAIN_RELAY_URL: env[policy.urlEnv] }),
    token: () => keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN'),
    capsuleBase: () => `${host.slice(0, 23)}-${record.missionId}`,
    // Each terminal turn is a host-tagged latency sample. A failed turn is also surfaced in mission status.
    log: (event, data, level) => debug.log('brain.relay', event, {
      ...data, host, missionId: record.missionId, ...(event === 'fallback' ? { outcome: 'failed' } : {}),
    }, { level }),
    ...deps.relay,
    fallback: async () => null,
  };
  // RELAY-MISSION-BACKEND-FAILOVER (12-12 02:2x KST: 25 of 25 relay missions whose first backend was agy ended on turn 1 with no
  // tool call — «no tool ran on this host» — and were carded). A backend that ran nothing on this host left the checkout as it
  // was, so the same mission goes to the next enabled backend of the relay order (≤ backend_attempts) instead of failing.
  // The caller that takes the work also chose whose subscription thinks: it hears that this one did not work, and picks the next itself.
  const kept = record.keepsWork === true;
  const backends = kept ? [backend] : relayFailoverOrder(relayPolicy, backend, policy.backendAttempts);
  const toolEnv = relayMissionToolEnv(env);
  const shellOptions = { cwd: record.cwd, env: toolEnv, timeout: policy.toolMs };
  const git = (args: readonly string[]): string => {
    const result = Bun.spawnSync(['git', ...args], { ...shellOptions, stderr: 'pipe' });
    if (!result.success) throw new Error(`git ${args[0]}: ${result.stderr.toString().trim()}`);
    return result.stdout.toString().trim();
  };
  const baseSha = git(['rev-parse', 'HEAD']);
  // A body that goes on from parked work starts on park/<goal>/<head>, and its goal text sends it to a new branch from the newest main.
  const branch = git(['branch', '--show-current']);
  const parked = branch.startsWith('park/');
  // MISSION-DELIVERABLE-KIND: a mission that says it makes no code ends on its answer — no commit nudge, nothing to ship.
  // A kept mission also ends on its answer: its work stays in the folder, and the caller judges and delivers it.
  const answerOnly = kept || await missionNeedsCommit(record) === false;
  // The no-change receipt path opens when the mission text itself asks for that receipt (the fleet's goal texts do), or when it plainly
  // lets a green named test end without a change.
  const permitsGreenNoChange = record.prompt.includes('pr=none test-green') || record.prompt.replace(/\s+/g, ' ').split(/(?<=\.)\s+(?=[A-Z])/).some(sentence =>
    /\bif\b/i.test(sentence) && /\btests?\b/i.test(sentence) && /\b(?:green|pass(?:es|ing|ed)?|succeed(?:s|ed)?|successful)\b/i.test(sentence)
    && !/\b(?:not|never|fail(?:s|ed)?\s+to)\s+(?:already\s+)?(?:green|pass|passing|succeed)/i.test(sentence)
    && /(?:\bno (?:code |source |file )?changes?\b(?:(?:\s+(?:to|in)\s+(?:the\s+)?(?:code|source|files?|repository|repo)\b)|(?!\s+(?:to|in|for)\b))|(?<!not )(?<!never )(?<!don't )\b(?:leave|keep)\s+(?:the\s+)?(?:code|files?|source|repository|repo)\s+unchanged\b|\b(?:do not|don't|never)\s+(?:change|modify|edit)\s+(?:the\s+)?(?:code|files?|source|repository|repo|anything)\b|\b(?:stop|finish|end|exit|report)\b[^.;]*\bwithout\s+(?:any\s+)?(?:editing|changing|modifying|edits?|changes?)\b(?!\s+(?:to\s+)?(?:the\s+)?(?:doc|test)))/i.test(sentence));
  const greenInstructions = 'If the explicitly permitted named test is already green and no change is needed, report exactly: CHILD_RESULT <goal> pr=none test-green <40-character lowercase commit SHA> <positive pass count> pass 0 fail. HQ verifies the claim.';
  const shipPolicy = loadShipToHqPolicy(policyFile('worker-fleet.yaml'));
  const slots = deps.slotsDir ?? join(tmpdir(), `elanous-mission-hq-relay-${process.getuid?.() ?? 'current'}`);
  mkdirSync(slots, { recursive: true, mode: 0o700 });
  for (let i = 0; i < policy.slots; i++) {
    const slot = await acquireLockAsync(join(slots, `${i}.lock`), { maxTries: 2, breakDeadHolder: true }).catch(error => {
      if (String(error).includes('timed out at')) return undefined;
      throw error;
    });
    if (!slot) continue;
    let releaseClaim: () => Promise<void>;
    try { releaseClaim = await holdMissionClaim(record, branch, relayOptions, env); }
    catch (error) { slot.release(); throw error; }
    let answer = '', unmeasured = '';
    let turns = 0, nudges = 0;
    let blocked = false, greenClaim = false;
    const claims = missionBlockedJudge(record), rows = missionRowsJudge(record, toolEnv);
    let reason = 'provider-error';
    // SHIP-ENTRY-FIRST: the entry is on disk before HQ is asked. HQ answers a second ask for the same head with the PR it has, so whatever
    // dies or fails after that moment, a sender finds the entry and asks again.
    const queueDir = deps.shipQueueDir ?? defaultShipQueueDir(deps.storeRoot, record.outputPath);
    const entryPath = join(queueDir, `${record.missionId}.json`);
    let entry: PendingShipment | undefined, entryLock: Awaited<ReturnType<typeof acquireLockAsync>> | undefined;
    const keepEntry = (next: Partial<PendingShipment>): void => {
      entry = { ...entry!, ...next };
      try { writeAtomicJson(entryPath, entry); }
      catch (error) { relayOptions.log?.('mission-ship', { missionId: record.missionId, outcome: 'entry-not-written', detail: String(error).slice(0, 240) }, 'warn'); }
    };
    const dropEntry = (): void => { entry = undefined; rmSync(entryPath, { force: true }); entryLock?.release(); entryLock = undefined; };
    const handOver = (): boolean => {
      if (!entry) return false;
      entryLock?.release(); entryLock = undefined;
      (deps.spawnSender ?? (dir => spawnShipmentSender(dir, env)))(queueDir);
      return true;
    };
    return {
      settled: () => { if (entry) dropEntry(); },
      handOver,
      get blocked() { return blocked || answerOnly || greenClaim; },
      async release() {
        entryLock?.release();
        slot.release();
        claims.release();
        await releaseClaim();
        relayOptions.log?.('mission-final', { missionId: record.missionId, turns, nudges, reason }, 'info');
      },
      async run(_record, prompt) {
        blocked = false;
        const failures: { backend: string; why: string; termination?: 'tool-exhaustion' | 'no-work-text' | 'no-progress' }[] = [];
        let lastAnswer = '';
        for (const [i, id] of backends.entries()) {
          reason = 'provider-error';
          lastAnswer = '';
          let backendTurns = 0;
          let recoveryAsked = false;
          const sessionId = crypto.randomUUID();
          let result: Awaited<ReturnType<typeof relayTryLoop>>;
          try {
            result = await relayTryLoop(makeHqRelayProvider(id, relayOptions), `This is an HQ-relay mission. Run work and verification locally. ${kept ? 'Edit files with the WriteFile / EditFile tools (or RunShell) and commit locally; text in your reply is never applied to a file. Your caller takes the commit from this folder. Never open a pull request.' : answerOnly ? 'Your final response is the result; nothing is committed or shipped.' : permitsGreenNoChange ? 'If changes are needed, edit files with WriteFile / EditFile / RunShell and commit locally; text in your reply is never applied to a file. The mission worker ships commits to HQ. Reply with what you changed and how you verified it.' : 'Edit files with the WriteFile / EditFile tools (or RunShell) and commit locally; text in your reply is never applied to a file. The mission worker ships your commits to HQ and writes your final response. Reply with what you changed and how you verified it.'}${!kept && !answerOnly && permitsGreenNoChange ? ` ${greenInstructions}` : ''}\n\n${prompt}`, record.cwd, async (command, _cwd, timeoutSec) => {
              return runRelayMissionShell(command, { cwd: record.cwd, env: toolEnv, timeoutMs: Math.min(timeoutSec ? timeoutSec * 1000 : policy.toolMs, policy.toolMaxMs) });
            }, policy.turns, sessionId, id === 'agy', {
              fileTools: true, maxCommandSec: policy.toolMaxMs / 1000,
              onTurn() { turns++; backendTurns++; },
              async onText(text, canContinue) {
                if (text) lastAnswer = text;
                // MISSION-BLOCKED-IS-A-CLAIM: only a proven block ends the mission; any other goes back as the next turn of this session
                const claim = claims.judge(text);
                blocked = claim?.kind === 'accepted';
                if (blocked) return { blocked };
                if (claim?.kind === 'go-on' && canContinue) await deps.goesOn?.();
                if (claim) return claim.kind === 'go-on' && canContinue ? { prompt: claim.next } : { error: claim.kind === 'unproven' ? claim.reason : 'blocked-unproven at max turns' };
                const row = await rows(text);
                if (row.kind === 'stop') return { error: row.reason };
                if (row.kind === 'continue' && canContinue) await deps.goesOn?.();
                if (row.kind === 'continue') return canContinue ? { prompt: row.next } : { error: `gave up with work left: ${row.next}` };
                unmeasured = row.unmeasured ?? '';
                // main's own commits are not this mission's work: a goal starts from the newest main, and counted as work a body that stopped on
                // a progress report went to HQ and was refused there with «nothing to ship» (12-23, 5 missions)
                const work = !answerOnly && Boolean(ownCommits(git, baseSha) !== '0' || git(['status', '--porcelain']));
                if (!text && (work || answerOnly) && canContinue && nudges < policy.nudges) {
                  nudges++;
                  return { prompt: answerOnly ? RELAY_EMPTY_ANSWER_NUDGE : RELAY_EMPTY_END_NUDGE };
                }
                if (answerOnly) return {};
                // shipLocal commits a dirty tree itself — «nothing to ship» = no commit past the base AND a clean tree
                if (work) return {};
                // A claim is forwarded intact, never treated as measured evidence here.
                if (permitsGreenNoChange && /^CHILD_RESULT \S+ pr=none test-green [a-f0-9]{40} [1-9]\d* pass 0 fail$/mu.test(text)) { greenClaim = true; return { blocked: true }; }
                // A proof-only repair may hand HQ a claim without a commit. It is still a failed
                // delivery here; HQ alone reads the board and decides whether the claim can count.
                const proofAnswer = prompt.includes('proof only:') ? /^PROOF_ONLY_ANSWER: tests only — "[^"\r\n]{1,400}"\s*$/mu.exec(text)?.[0] : undefined;
                if (proofAnswer) return { error: `proof-only-answer\n${proofAnswer}` };
                if (nudges >= policy.nudges) {
                  // First give this same session one bounded chance to finish a useful slice, even when it ran no tool.
                  if (!recoveryAsked && !permitsGreenNoChange && canContinue) {
                    recoveryAsked = true;
                    await deps.goesOn?.();
                    return { prompt: 'Continue in this same folder. If the whole goal cannot be finished now, finish and commit one useful piece, then name what remains. Do not report success without a commit.' };
                  }
                  return { error: `no-commit-after-${nudges}-nudges` };
                }
                if (!canContinue) return { error: 'max turns' };
                nudges++;
                return { prompt: permitsGreenNoChange ? `No work was found. If the named test is already green, provide the required receipt rather than prose. ${greenInstructions} Otherwise continue the required work.` : RELAY_NO_COMMIT_NUDGE };
              },
            });
          } catch (error) {
            result = { ok: false, turns: backendTurns, toolRuns: [], answer: lastAnswer, provider: null, ms: 0, error: String((error as Error)?.message ?? error) };
          } finally {
            await closeHqRelaySession(relayOptions, sessionId);
          }
          const model = result.provider?.replace(/^acp:hq /, '');
          if (model && model !== result.provider) await deps.answered?.(model);
          if (result.ok && result.answer) {
            answer = result.answer + (unmeasured ? `\n${unmeasured}\n` : '');
            reason = 'cancelled'; // A successful run still has to win the shipment lock.
            if (blocked || answerOnly || greenClaim) {
              reason = 'output-failed';
              writeFileSync(record.outputPath, answer, { mode: 0o600, flag: 'wx' });
              reason = blocked ? 'blocked' : 'answered';
            }
            return { code: 0 };
          }
          const failure = result.error ?? 'HQ relay returned no final answer';
          // Keep the fleet's no-tool retry classification for an untouched checkout.
          const why = !result.toolRuns.length && failure.startsWith('no-commit-after-')
            ? `${failure} (no tool ran on this host)` : failure;
          const diagnosticWhy = `${why}${relayTerminationDetails(result)}`;
          reason = failure;
          failures.push({ backend: id, why: diagnosticWhy, ...(result.termination ? { termination: result.termination.kind } : {}) });
          // a tool already ran here = the checkout carries this brain's work — another brain never restarts on top of it
          // · and a claim that stayed unproven through its turns is the mission's end: another brain would begin the same count again
          const dirty = !answerOnly && Boolean(ownCommits(git, baseSha) !== '0' || git(['status', '--porcelain']));
          const next = result.toolRuns.length === 0 && !dirty && !failure.startsWith('blocked-unproven') && !failure.startsWith('proof-only-answer') ? backends[i + 1] : undefined;
          const responseDiagnostic = result.toolRuns.length === 0
            ? result.answer.split(/\s+/).slice(0, policy.diagnosticMaxWords).map(token => {
              const word = token.match(/^([a-z]+)[.,!?]?$/i)?.[1]?.toLowerCase();
              return word && policy.diagnosticWords.has(word) ? word : '<redacted>';
            }).join(' ')
            : undefined;
          debug.log('brain.relay', 'mission-backend-failover', { host, missionId: record.missionId, backend: id, why, toolRuns: result.toolRuns.length, next: next ?? null, ...(responseDiagnostic !== undefined ? { responseDiagnostic } : {}) },
            { level: next ? 'warn' : 'info' });
          if (!next) break;
        }
        // the reason = the LAST backend's failure (the autopsy classifies this string) · the tried list names backends only, so an
        // earlier backend's reason never decides the class
        const last = failures.at(-1);
        const failed = !last ? 'HQ relay returned no final answer' : failures.length > 1 ? `${last.why} (backends tried: ${failures.map(f => f.backend).join(' → ')})` : last.why;
        // RELAY-LAST-ANSWER-IN-REASON: a brain that ended in prose said why — keep it (the logs above still carry no answer text)
        return {
          code: 1,
          stderr: last && (last.termination === 'no-work-text' || /^(?:no-commit-after-|blocked-unproven )/.test(last.why))
            ? withLastAnswer(failed, lastAnswer, policy.lastAnswer, [relayOptions.token?.()])
            : failed,
        };
      },
      async publish() {
        reason = 'shipment-failed';
        if (!slot.stillHeld()) throw new Error('HQ relay mission lost its worker slot');
        // MISSION-LEFT-THE-PARKED-WORK (12-25: five finished commits were thrown away, each with its server held as broken): such a body's
        // work is what it has on top of main. Any other body has to be on top of the commit it started from.
        const from = git(['merge-base', parked ? 'refs/remotes/origin/main' : baseSha, 'HEAD']);
        if (!parked && from !== baseSha) throw new Error(`HQ relay mission: the work is not on top of ${baseSha.slice(0, 12)}, the commit it started from`);
        const shipped = shipLocal({ id: record.missionId, goalId: record.missionId, goal: record.prompt, baseSha: from, policy: shipPolicy,
          end: { state: 'done', turns, sessionId: null, reply: answer, reason: '' }, git });
        if (!shipped.branch || !shipped.head) throw new Error(`HQ relay mission: ${shipped.line}`);
        if (deps.localBranch) { deps.localBranch(shipped.branch); reason = 'local-branch'; return { waiting: false }; }
        // RELAY-SHIP-STAGE-FAIL (12-21 02:xx: 5 missions «shipment-worker-failed»): HQ fetched the branch from the placement's
        // ~/fleet-repo while the mission's checkout is a worktree of another clone — the shipment names the repo the branch is in.
        const repo = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
        if (!safeShipRepo(repo)) throw new Error(`HQ relay mission: the mission repository path is not shippable (${String(repo).slice(0, 120)})`);
        if (record.prompt.split('\n').includes('FLEET_COMMIT_ONLY_DELIVERY=1')) {
          writeFileSync(record.outputPath, `${answer}\nCOMMIT_ONLY_BRANCH head=${shipped.head} branch=${shipped.branch} repo=${repo}\n`, { mode: 0o600 });
          reason = 'local-branch';
          return { waiting: false };
        }
        // A missing heading must not strand finished work; use the shipped commit's subject instead.
        const title = goalHeading(record.prompt) || git(['log', '-1', '--format=%s', shipped.head]).trim() || record.missionId;
        const tries: string[] = [];
        const at = (deps.now ?? Date.now)();
        mkdirSync(queueDir, { recursive: true, mode: 0o700 });
        entryLock = await acquireLockAsync(join(queueDir, `${record.missionId}.lock`), { maxTries: 2, breakDeadHolder: true });
        const first: PendingShipment = {
          missionId: record.missionId, ...(deps.storeRoot ? { storeRoot: deps.storeRoot } : {}),
          host, branch: shipped.branch, expectedHead: shipped.head, repo, title, body: answer,
          outputPath: record.outputPath, targetOutputPath: record.targetOutputPath,
          enqueuedAt: new Date(at).toISOString(), expiresAt: new Date(at + policy.shipWaitMaxMs).toISOString(),
          attempts: 0, state: 'sending', lastAttemptAt: new Date(at).toISOString(),
          ...(relayOptions.url?.() ? { relayUrl: relayOptions.url()! } : {}),
        };
        writeAtomicJson(entryPath, first); // it throws here = HQ was not asked, and the branch stays
        entry = first;
        for (let attempt = 1; ; attempt++) {
          if (!slot.stillHeld()) { dropEntry(); throw new Error('HQ relay mission lost its worker slot'); }
          let receipt: Receipt;
          try {
            receipt = await sendToHq({
              host, branch: shipped.branch, goalId: record.missionId, expectedHead: shipped.head, repo,
              title, body: answer,
            }, policy.shipMs, relayOptions);
            if (!/^https?:\/\/\S+\/pull\/\d+$/.test(receipt.url) || receipt.head !== shipped.head) {
              throw new Error('HQ shipping: invalid PR receipt');
            }
          } catch (error) {
            const refused = error instanceof HqShipmentRefused ? error : null;
            tries.push(refused ? refused.message : String(error));
            const again = refused?.retryable === true && !refused.empty && attempt < policy.shipAttempts;
            // SHIP-WAITS-NOT-LOST: HQ could not ship now (GitHub's limit, a busy desk) and may later; on 12-23 ten finished missions failed
            // here after a minute. No answer (timeout · reset · bad receipt) waits too: HQ may have the PR, and the next ask tells.
            if (!refused || refused.hostUnconfirmed || (refused.retryable && !refused.empty && !again)) {
              keepEntry({ state: 'waiting', attempts: attempt, lastAttemptAt: new Date((deps.now ?? Date.now)()).toISOString(), lastError: tries.join(' · '),
                ...(refused ? {} : { unanswered: true as const }) });
              reason = 'ship-wait';
              relayOptions.log?.('mission-ship', { missionId: record.missionId, attempt, outcome: refused ? 'waiting' : 'unknown', code: refused?.code ?? null, detail: tries.at(-1)!.slice(0, 240) }, refused ? 'info' : 'warn');
              handOver();
              return { waiting: true };
            }
            relayOptions.log?.('mission-ship', { missionId: record.missionId, attempt, outcome: 'refused',
              code: refused.code, detail: refused.detail ?? String(error).slice(0, 240), retry: again }, 'warn');
            if (again) { await (deps.sleep ?? Bun.sleep)(policy.shipRetryMs * attempt); continue; }
            // HQ answered «no» = nothing was opened by these calls: a known, re-shippable outcome (the branch stays on this host).
            dropEntry();
            throw new Error(`HQ shipment refused for mission ${record.missionId} after ${attempt} attempt(s); branch ${shipped.branch} kept on ${host} in ${repo}: ${tries.join(' · ')} head=${shipped.head}`);
          }
          keepEntry({ state: 'shipped', receipt, attempts: attempt });
          relayOptions.log?.('mission-ship', { missionId: record.missionId, attempt, outcome: 'shipped', url: receipt.url }, 'info');
          try { writeReceiptFile(record.outputPath, receipt, answer); }
          catch (error) {
            keepEntry({ lastError: `the PR is open and this host could not record it: ${String(error).slice(0, 200)}` });
            reason = 'ship-wait';
            handOver();
            return { waiting: true };
          }
          reason = 'shipped';
          return { waiting: false };
        }
      },
    };
  }
  throw new Error(`HQ relay mission: all ${policy.slots} worker slots are occupied`);
}

async function applyShippedToMissionStore(item: PendingShipment, receipt: Receipt): Promise<void> {
  writeReceiptFile(item.outputPath, receipt, item.body);
  if (!item.storeRoot) return;
  const { createMissionOutStore, MissionReplyStateError } = await import('./mission-out.js');
  const store = createMissionOutStore(item.storeRoot);
  if (!store.read(item.missionId)?.doneReceived) {
    try { await store.reply(item.missionId, `${receipt.url} · ${receipt.head}\n\n${item.body}`, true, { source: 'mission-worker' }); }
    catch (error) { if (!(error instanceof MissionReplyStateError && error.status === 409)) throw error; }
  }
  await store.complete(item.missionId);
}

/** Write a confirmed shipment into its mission and drop the entry · false = that failed here, and the entry keeps the receipt. */
async function recordShipped(item: PendingShipment, path: string): Promise<boolean> {
  try { await applyShippedToMissionStore(item, item.receipt!); }
  catch (error) {
    try { writeAtomicJson(path, { ...item, lastError: `the PR is open and this host could not record it: ${String(error).slice(0, 200)}` } satisfies PendingShipment); } catch { /* the entry stands as it was */ }
    return false;
  }
  unlinkSync(path);
  return true;
}

const expiredShipment = (item: PendingShipment, why: string): string =>
  `HQ shipment timed out waiting for HQ for mission ${item.missionId} after ${item.attempts} attempt(s); branch ${item.branch} kept on ${item.host}: ${why}`;
/** An ask went out and its answer is not on disk: HQ may hold the PR. Only HQ can say, so this never ends as a failure of its own. */
const mayBeShipped = (item: PendingShipment): boolean => item.state === 'sending' || item.unanswered === true;

/** Does this entry keep a sender awake? A PR that HQ has or may have, still not on this host's record when the entry expired, is taken up
 *  once at each status read of its mission instead. */
const senderOwes = (item: PendingShipment, nowMs: number): boolean => nowMs < Date.parse(item.expiresAt) || item.state !== 'shipped' && !mayBeShipped(item);
const queueOwes = (queueDir: string, nowMs: number): boolean => existsSync(queueDir) && readdirSync(queueDir).some(file => {
  if (!file.endsWith('.json')) return false;
  try { return senderOwes(JSON.parse(readFileSync(join(queueDir, file), 'utf8')) as PendingShipment, nowMs); } catch { return false; }
});

// Two tries: the first one only clears the lock of a holder that died.
const takeSender = (queueDir: string) => acquireLockAsync(join(queueDir, 'sender.lock'), { maxTries: 2, breakDeadHolder: true }).catch(error => {
  if (String(error).includes('timed out at')) return undefined;
  throw error;
});

/** A mission that waits for HQ has a sender, or gets one: the sender may have died, or never started. `gone` = no entry holds this mission. */
export async function keepShipmentMoving(queueDir: string, missionId: string, start: (queueDir: string) => void): Promise<'moving' | 'started' | 'gone'> {
  if (!existsSync(join(queueDir, `${missionId}.json`))) return 'gone';
  const lock = await takeSender(queueDir);
  if (!lock) return 'moving';
  lock.release(); // the new sender takes it; one that found it held for this moment is replaced by it
  start(queueDir);
  return 'started';
}

async function applyFailedToMissionStore(item: PendingShipment, error: string): Promise<void> {
  if (!item.storeRoot) return;
  const { createMissionOutStore } = await import('./mission-out.js');
  await createMissionOutStore(item.storeRoot).finish(item.missionId, { status: 'failed', error });
}

export interface ShipmentSenderDeps {
  queueDir: string;
  relay?: RelayClientDeps;
  env?: MissionEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxPasses?: number;
  /** test seam: the moment between the last look at the queue and the release of the sender's lock */
  beforeRelease?: () => void;
}

export async function drainWaitingShipments(deps: ShipmentSenderDeps): Promise<{ shipped: number; waiting: number; failed: number }> {
  if (!existsSync(deps.queueDir)) return { shipped: 0, waiting: 0, failed: 0 };
  const policy = loadHqRelayMissionPolicy();
  const env = deps.env ?? process.env;
  const nowFn = deps.now ?? Date.now;
  let shipped = 0, waiting = 0, failed = 0;
  const stays = (item: PendingShipment): void => { if (senderOwes(item, nowFn())) waiting++; };
  const files = readdirSync(deps.queueDir).filter(f => f.endsWith('.json') && !f.endsWith('.tmp'));
  for (const file of files) {
    const path = join(deps.queueDir, file);
    const id = file.slice(0, -5);
    const lock = await acquireLockAsync(join(deps.queueDir, `${id}.lock`), { maxTries: 2, breakDeadHolder: true }).catch(error => {
      if (String(error).includes('timed out at')) return undefined;
      throw error;
    });
    if (!lock) { waiting++; continue; }
    try {
      if (!existsSync(path)) continue;
      const item = JSON.parse(readFileSync(path, 'utf8')) as PendingShipment;
      if (item.state === 'shipped' && item.receipt) {
        if (await recordShipped(item, path)) shipped++;
        else stays(item);
        continue;
      }
      if (item.state === 'failed') {
        await applyFailedToMissionStore(item, item.lastError ?? `HQ shipment failed for mission ${item.missionId}`);
        unlinkSync(path);
        failed++;
        continue;
      }
      const nowMs = nowFn();
      if (nowMs >= Date.parse(item.expiresAt) && !mayBeShipped(item)) {
        const error = expiredShipment(item, item.lastError ?? 'host unconfirmed');
        writeAtomicJson(path, { ...item, state: 'failed', lastError: error } satisfies PendingShipment);
        await applyFailedToMissionStore(item, error);
        unlinkSync(path);
        failed++;
        continue;
      }
      const relayOptions: RelayClientDeps = {
        url: () => env[policy.urlEnv]?.trim() || item.relayUrl,
        token: () => keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN'),
        capsuleBase: () => `${item.host.slice(0, 23)}-${item.missionId}`,
        ...deps.relay,
        fallback: async () => null,
      };
      // Nothing was asked of HQ: the work waits for the lease until it expires.
      if (!relayOptions.url?.() || !relayOptions.token?.()) {
        writeAtomicJson(path, { ...item, lastError: 'this host holds no relay lease now' } satisfies PendingShipment);
        stays(item);
        continue;
      }
      const sending: PendingShipment = { ...item, state: 'sending', attempts: item.attempts + 1, lastAttemptAt: new Date(nowMs).toISOString() };
      writeAtomicJson(path, sending);
      let receipt: Receipt;
      try {
        receipt = await sendToHq({
          host: item.host, branch: item.branch, goalId: item.missionId, expectedHead: item.expectedHead,
          repo: item.repo, title: item.title, body: item.body,
        }, policy.shipMs, relayOptions);
        if (!/^https?:\/\/\S+\/pull\/\d+$/.test(receipt.url) || receipt.head !== item.expectedHead) {
          throw new Error('HQ shipping: invalid PR receipt');
        }
      } catch (error) {
        const refused = error instanceof HqShipmentRefused ? error : null;
        if (refused && (refused.hostUnconfirmed || (refused.retryable && !refused.empty))) {
          if (nowFn() >= Date.parse(item.expiresAt) && !mayBeShipped(item)) {
            const msg = expiredShipment(sending, refused.message);
            writeAtomicJson(path, { ...sending, state: 'failed', lastError: msg } satisfies PendingShipment);
            await applyFailedToMissionStore(sending, msg);
            unlinkSync(path);
            failed++;
          } else {
            const next: PendingShipment = { ...sending, state: 'waiting', ...(mayBeShipped(item) ? { unanswered: true as const } : {}), lastError: refused.message };
            writeAtomicJson(path, next);
            stays(next);
          }
        } else if (!refused || (!refused.empty && mayBeShipped(item))) {
          // A refusal answers this ask only: an earlier one that got no answer may have opened the PR. «Nothing to ship» is said after HQ looked.
          writeAtomicJson(path, { ...sending, state: 'waiting', unanswered: true, lastError: String(error).slice(0, 240) } satisfies PendingShipment);
          stays({ ...sending, unanswered: true });
        } else {
          const msg = `HQ shipment refused for mission ${item.missionId} after ${sending.attempts} attempt(s); branch ${item.branch} kept on ${item.host}: ${refused.message}`;
          writeAtomicJson(path, { ...sending, state: 'failed', lastError: msg } satisfies PendingShipment);
          await applyFailedToMissionStore(sending, msg);
          unlinkSync(path);
          failed++;
        }
        continue;
      }
      // The PR is open. Whatever fails from here is this host's, and never turns the shipment into a failure. A receipt that could not be
      // written leaves the entry at `sending`, and the next ask gets the same PR.
      const done: PendingShipment = { ...sending, state: 'shipped', receipt };
      try { writeAtomicJson(path, done); } catch { stays(sending); continue; }
      if (await recordShipped(done, path)) shipped++; else stays(done);
    } finally { lock.release(); }
  }
  return { shipped, waiting, failed };
}

export async function runShipmentSender(deps: ShipmentSenderDeps): Promise<{ shipped: number; waiting: number; failed: number }> {
  mkdirSync(deps.queueDir, { recursive: true, mode: 0o700 });
  const policy = loadHqRelayMissionPolicy();
  let shipped = 0, failed = 0, waiting = 0, pass = 0;
  // An entry that came in after the last look and before the lock was let go found the lock held, so its own sender left. The look after
  // the release finds it: either this sender takes the lock again, or another one has it.
  do {
    const senderLock = await takeSender(deps.queueDir);
    if (!senderLock) break;
    try {
      for (;;) {
        pass++;
        const r = await drainWaitingShipments(deps);
        shipped += r.shipped;
        failed += r.failed;
        waiting = r.waiting;
        if (waiting === 0 || (deps.maxPasses !== undefined && pass >= deps.maxPasses)) break;
        await (deps.sleep ?? Bun.sleep)(policy.shipWaitRetryMs);
      }
      deps.beforeRelease?.();
    } finally { senderLock.release(); }
  } while ((deps.maxPasses === undefined || pass < deps.maxPasses) && queueOwes(deps.queueDir, (deps.now ?? Date.now)()));
  return { shipped, waiting, failed };
}
