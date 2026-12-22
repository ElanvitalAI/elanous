import { spawn, spawnSync } from 'node:child_process';
import { atLeast, logWorkLimits, workLimits, WORK_LIMITS_ENV, type WorkLimits } from '../worker/work-limits.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { closeHqRelaySession, makeHqRelayProvider, type RelayClientDeps } from '../llm/brain-relay/client.js';
import { relayTryLoop } from '../llm/brain-relay/cli.js';
import { liveRelayPolicy, parseHqRelayRef } from '../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH } from '../llm/brain-relay/server.js';
import { keyFromCacheOrEnv } from '../config.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { parseLastAnswerPolicy, withLastAnswer } from '../worker/last-answer.js';
import { loadShipToHqPolicy, shipLocal } from '../worker/capsule-ship-to-hq.js';
import { missionNeedsCommit } from './mission-deliverable.js';
import type { MissionAgentRunner, MissionOutRecord } from './mission-out.js';

const safeHost = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const policyFile = (name: string) => join(import.meta.dir, '../../graphs/policies', name);

export function loadHqRelayMissionPolicy(limits: WorkLimits = workLimits()) {
  const p = parse(readFileSync(policyFile('mission-hq-relay.yaml'), 'utf8'));
  const positive = (key: string): number => {
    const v = p?.[key];
    if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`mission-hq-relay: invalid ${key}`);
    return v;
  };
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
    turns: positive('max_turns'),
    nudges: Math.min(positive('max_no_commit_nudges'), positive('max_turns') - 1),
    backendAttempts: positive('backend_attempts'),
    toolMs: atLeast(positive('tool_timeout_sec'), 'command_default_sec', limits) * 1000,
    toolMaxMs: Math.max(atLeast(positive('tool_timeout_sec'), 'command_default_sec', limits), limits.command_max_sec ?? 0) * 1000,
    shipMs: positive('ship_timeout_sec') * 1000,
    shipAttempts: positive('ship_attempts'),
    shipRetryMs: positive('ship_retry_sec') * 1000,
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

type MissionEnv = Record<string, string | undefined>;

function pickEnv(base: MissionEnv, keys: string[]): MissionEnv {
  return Object.fromEntries(keys.filter(key => base[key] !== undefined).map(key => [key, base[key]]));
}

export function relayMissionToolEnv(base: MissionEnv): MissionEnv {
  return pickEnv(base, ['PATH', 'HOME', 'LOGNAME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR',
    'ELANOUS_MISSION_CONTEXT', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_TRACK']);
}

export function relayMissionWorkerEnv(base: MissionEnv): MissionEnv {
  return {
    ...relayMissionToolEnv(base),
    ...pickEnv(base, [loadHqRelayMissionPolicy().urlEnv, 'ELANOUS_BRAIN_RELAY_TOKEN', 'ELANOUS_LLM_MODEL', 'ELANOUS_MISSION_RELAY_HOST', WORK_LIMITS_ENV]),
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

export async function shipRelayMissionOnHq(): Promise<Receipt> {
  if (existsSync(join(getElanousConfigDir(), 'hq', 'WRITE-FREEZE'))) throw new Error('HQ write freeze');
  const input = JSON.parse(await Bun.stdin.text()) as Shipment | null;
  if (!input || !safeHost.test(input.host ?? '') || !safeHost.test(input.goalId ?? '') ||
      !/^[0-9a-f]{40}$/.test(input.expectedHead ?? '') || typeof input.title !== 'string' || typeof input.body !== 'string' ||
      (input.repo !== undefined && !safeShipRepo(input.repo))) {
    throw new Error('HQ shipping: malformed mission shipment');
  }
  const { liveShipToHq, loadFleetConductorPolicy } = await import('../kit/fleet-conductor/graph-nodes.js');
  const policy = loadFleetConductorPolicy();
  const result = liveShipToHq(input, policy, policy.ship.cwd.replace('{seatState}', seatStateRoot()));
  if (!result.ok) throw new Error(result.detail);
  if (!result.url) throw new Error('HQ shipping: PR URL missing');
  return { head: result.head, url: result.url };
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
  relay?: RelayClientDeps;
  env?: MissionEnv;
  slotsDir?: string;
  /** the hq_relay policy (default: the live LLM pack's) — sims pin order and enabled backends */
  relayPolicy?: ReturnType<typeof liveRelayPolicy>['policy'];
  /** the wait between shipment attempts (sims: no real wait) */
  sleep?: (ms: number) => Promise<void>;
} = {}): Promise<{ readonly blocked: boolean; run: MissionAgentRunner; publish: () => Promise<void>; release: () => void }> {
  const env = deps.env ?? process.env;
  const policy = loadHqRelayMissionPolicy(logWorkLimits('mission', env));
  const model = parseHqRelayRef(env.ELANOUS_LLM_MODEL);
  const relayPolicy = deps.relayPolicy ?? liveRelayPolicy().policy;
  const backend = model?.backend ?? relayPolicy.order.find(id => relayPolicy.backends[id]?.enabled);
  if (!backend) throw new Error('HQ relay mission: no relay backend configured');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(record.missionId)) throw new Error('invalid mission id');

  const host = env.ELANOUS_MISSION_RELAY_HOST ?? hostname().split('.')[0]!;
  if (!safeHost.test(host)) throw new Error('HQ relay mission: invalid worker host');
  const relayOptions: RelayClientDeps = {
    url: () => env[policy.urlEnv]?.trim(),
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
  const backends = relayFailoverOrder(relayPolicy, backend, policy.backendAttempts);
  const toolEnv = relayMissionToolEnv(env);
  const shellOptions = { cwd: record.cwd, env: toolEnv, timeout: policy.toolMs };
  const git = (args: readonly string[]): string => {
    const result = Bun.spawnSync(['git', ...args], { ...shellOptions, stderr: 'pipe' });
    if (!result.success) throw new Error(`git ${args[0]}: ${result.stderr.toString().trim()}`);
    return result.stdout.toString().trim();
  };
  const baseSha = git(['rev-parse', 'HEAD']);
  // MISSION-DELIVERABLE-KIND: a mission that says it makes no code ends on its answer — no commit nudge, nothing to ship.
  const answerOnly = await missionNeedsCommit(record) === false;
  const shipPolicy = loadShipToHqPolicy(policyFile('worker-fleet.yaml'));
  const slots = deps.slotsDir ?? join(tmpdir(), `elanous-mission-hq-relay-${process.getuid?.() ?? 'current'}`);
  mkdirSync(slots, { recursive: true, mode: 0o700 });
  for (let i = 0; i < policy.slots; i++) {
    const slot = await acquireLockAsync(join(slots, `${i}.lock`), { maxTries: 2, breakDeadHolder: true }).catch(error => {
      if (String(error).includes('timed out at')) return undefined;
      throw error;
    });
    if (!slot) continue;
    let answer = '';
    let turns = 0, nudges = 0;
    let blocked = false;
    let reason = 'provider-error';
    return {
      get blocked() { return blocked || answerOnly; },
      release() {
        slot.release();
        relayOptions.log?.('mission-final', { missionId: record.missionId, turns, nudges, reason }, 'info');
      },
      async run(_record, prompt) {
        blocked = false;
        const failures: { backend: string; why: string }[] = [];
        let lastAnswer = '';
        for (const [i, id] of backends.entries()) {
          reason = 'provider-error';
          lastAnswer = '';
          const sessionId = crypto.randomUUID();
          let result;
          try {
            result = await relayTryLoop(makeHqRelayProvider(id, relayOptions), `This is an HQ-relay mission. Run work and verification locally. ${answerOnly ? 'Your final response is the result; nothing is committed or shipped.' : 'Edit files with the WriteFile / EditFile tools (or RunShell) and commit locally; text in your reply is never applied to a file. The mission worker ships your commits to HQ and writes your final response. Reply with what you changed and how you verified it.'}\n\n${prompt}`, record.cwd, async (command, _cwd, timeoutSec) => {
              return runRelayMissionShell(command, { cwd: record.cwd, env: toolEnv, timeoutMs: Math.min(timeoutSec ? timeoutSec * 1000 : policy.toolMs, policy.toolMaxMs) });
            }, policy.turns, sessionId, id === 'agy', {
              fileTools: true, maxCommandSec: policy.toolMaxMs / 1000,
              onTurn() { turns++; },
              onText(text, canContinue) {
                if (text) lastAnswer = text;
                blocked = /^[ \t]*RESULT:[ \t]+[\w.-]+[ \t]+blocked=[ \t]*\S/m.test(text);
                if (blocked) return { blocked };
                if (answerOnly) return {};
                // shipLocal commits a dirty tree itself — «nothing to ship» = no commit past the base AND a clean tree
                if (git(['rev-list', '-1', `${baseSha}..HEAD`]) || git(['status', '--porcelain'])) return {};
                if (nudges >= policy.nudges) return { error: `no-commit-after-${nudges}-nudges` };
                if (!canContinue) return { error: 'max turns' };
                nudges++;
                return { prompt: RELAY_NO_COMMIT_NUDGE };
              },
            });
          } finally {
            await closeHqRelaySession(relayOptions, sessionId);
          }
          if (result.ok && result.answer) {
            answer = result.answer;
            reason = 'cancelled'; // A successful run still has to win the shipment lock.
            if (blocked || answerOnly) {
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
          reason = failure;
          failures.push({ backend: id, why });
          // a tool already ran here = the checkout carries this brain's work — another brain never restarts on top of it
          const next = result.toolRuns.length === 0 ? backends[i + 1] : undefined;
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
        return { code: 1, stderr: last?.why.startsWith('no-commit-after-') ? withLastAnswer(failed, lastAnswer, policy.lastAnswer, [relayOptions.token?.()]) : failed };
      },
      async publish() {
        reason = 'shipment-failed';
        if (!slot.stillHeld()) throw new Error('HQ relay mission lost its worker slot');
        git(['merge-base', '--is-ancestor', baseSha, 'HEAD']);
        const shipped = shipLocal({ id: record.missionId, goalId: record.missionId, goal: record.prompt, baseSha, policy: shipPolicy,
          end: { state: 'done', turns, sessionId: null, reply: answer, reason: '' }, git });
        if (!shipped.branch || !shipped.head) throw new Error(`HQ relay mission: ${shipped.line}`);
        if (deps.localBranch) { deps.localBranch(shipped.branch); reason = 'local-branch'; return; }
        // RELAY-SHIP-STAGE-FAIL (12-21 02:xx: 5 missions «shipment-worker-failed»): HQ fetched the branch from the placement's
        // ~/fleet-repo while the mission's checkout is a worktree of another clone — the shipment names the repo the branch is in.
        const repo = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
        if (!safeShipRepo(repo)) throw new Error(`HQ relay mission: the mission repository path is not shippable (${String(repo).slice(0, 120)})`);
        const tries: string[] = [];
        for (let attempt = 1; ; attempt++) {
          if (!slot.stillHeld()) throw new Error('HQ relay mission lost its worker slot');
          try {
            const receipt = await sendToHq({
              host, branch: shipped.branch, goalId: record.missionId, expectedHead: shipped.head, repo,
              title: record.prompt.trim().split('\n')[0]!.slice(0, 120), body: answer,
            }, policy.shipMs, relayOptions);
            if (!/^https?:\/\/\S+\/pull\/\d+$/.test(receipt.url) || receipt.head !== shipped.head) {
              throw new Error('HQ shipping: invalid PR receipt');
            }
            const receiptPath = `${record.outputPath}.ship.tmp`;
            writeFileSync(receiptPath, `${receipt.url} · ${receipt.head}\n\n${answer}`, { mode: 0o600 });
            renameSync(receiptPath, record.outputPath);
            reason = 'shipped';
            relayOptions.log?.('mission-ship', { missionId: record.missionId, attempt, outcome: 'shipped', url: receipt.url }, 'info');
            return;
          } catch (error) {
            const refused = error instanceof HqShipmentRefused ? error : null;
            tries.push(refused ? refused.message : String(error));
            const again = refused?.retryable === true && attempt < policy.shipAttempts;
            relayOptions.log?.('mission-ship', { missionId: record.missionId, attempt, outcome: refused ? 'refused' : 'unknown',
              code: refused?.code ?? null, detail: refused?.detail ?? String(error).slice(0, 240), retry: again }, 'warn');
            if (again) { await (deps.sleep ?? Bun.sleep)(policy.shipRetryMs * attempt); continue; }
            // HQ answered «no» = nothing was opened by these calls: a known, re-shippable outcome (the branch stays on this host).
            // Anything else (timeout · reset · bad receipt) may have reached HQ — that stays the uncertain class a person checks.
            if (refused) throw new Error(`HQ shipment refused for mission ${record.missionId} after ${attempt} attempt(s); branch ${shipped.branch} kept on ${host} in ${repo}: ${tries.join(' · ')}`);
            throw new Error(`HQ shipment outcome is unknown for mission ${record.missionId}. Check the HQ PR for retained branch ${shipped.branch} before retrying: ${tries.join(' · ')}`);
          }
        }
      },
    };
  }
  throw new Error(`HQ relay mission: all ${policy.slots} worker slots are occupied`);
}
