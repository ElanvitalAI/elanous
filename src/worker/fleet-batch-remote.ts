// The HQ batch owns the cell claim. The selected worker owns capsule execution and cleanup.
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fleetCheckoutScript, remoteHomePath, shellQuote, shipGoalText, type FleetConductorPolicy } from '../kit/fleet-conductor/index.js';
import { loadCapacityPolicy } from '../kit/resource-facts/capacity.js';
import { namedRelayPin } from '../kit/fleet-conductor/named-relay-pin.js';
import { parseHqRelayRef } from '../llm/brain-relay/policy.js';
import { capsuleLaunchEnv, liveCapsulePin, batchHostFromFact, loadFleetConductorPolicy, readLedger } from '../kit/fleet-conductor/graph-nodes.js';
import { hostsByTag, newWorkHold, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { BatchCheckoutError, batchSlots, type BatchEnvelope, type BatchRemoteDispatch, type BatchRemoteRoom, type FleetBatchPolicy } from './fleet-batch.js';
import { liveFleetIdentity } from './fleet-hq.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
import { loadRemoteUniversePolicy } from './remote-universe.js';
import type { FleetCollect, FleetSpawnRequest } from './fleet.js';
import { resolveBatchGoalBody, type BatchBodyKinds, runFleetBatch, liveBatchHost, loadFleetBatchPolicy, type BatchFleet, type RunFleetBatchInput } from './fleet-batch.js';
import { collectChild, createLiveSubagentOverflow, type LiveOverflowOptions } from './subagent-overflow.js';
import { createResultSpill, defaultArtifactRoot, spilledEnvelope } from './fleet-batch-remote-result.js';
import { batchDispatchEnv } from './fleet-batch-run-record.js';
import { hostPath } from './host-layout.js';
import { readSpotBase, spotBase, spotForge, type SpotApp } from './spot-source.js';
import { codeSliceBody, loadHeteroBodyContract } from '../kit/hetero-body/contract.js';
import { isSpotHost } from '../kit/resource-facts/spot-host.js';
import { isSpotFact } from '../kit/resource-facts/spot-fact.js';
import { finishSpotImplementation, finishSpotRepair, sendRepairBundle, type ReadPr } from './spot-repair.js';
import { realChildHarnessHost } from './fleet-child-harness.js';
import { debug } from '../debug/log.js';

const capsuleCommand = 'run-capsule';

// Direct repairs require GitHub access. Only HQ can serve a credential-free repair when all direct slots are busy.
export const PR_ACCESS_GAP = 'preemptible — no GitHub access by design (a PR repair reads and pushes its PR)';

/** A batch with a goal that repairs an open PR needs hosts that can read and push it. */
export function batchNeedsPrAccess(goals: readonly { readonly pr?: number }[]): boolean {
  return goals.some((g) => typeof g.pr === 'number' && Number.isSafeInteger(g.pr) && g.pr > 0);
}

/** The hosts of `hosts` that can read and push a PR — for the census placement path. Fail-closed: a host with no fact, or a
 *  preemptible one, is dropped (fresh facts — a spot host that just booted is known as preemptible). */
export function prAccessHosts(hosts: readonly string[], facts: ResourceFacts = resourceFacts({ fresh: true })): string[] {
  const short = (h: string) => h.toLowerCase().split('.')[0]!;
  const ok = new Set(facts.hosts.filter((h) => h.preemptible !== true).map((h) => short(h.host)));
  return hosts.filter((h) => ok.has(short(h)));
}

/** C2: the one host every goal of the batch prefers (a stranded repair's retry) · undefined = none / not all the same. */
export function batchPreferHost(goals: readonly { readonly preferHost?: string; readonly recovery?: { readonly roomWaited: boolean } }[]): string | undefined {
  // Keep the source for fetching, release just the placement pin after the owner’s timed wait.
  if (goals.every(g => g.recovery?.roomWaited)) return undefined;
  const first = goals[0]?.preferHost;
  return first && goals.every((g) => g.preferHost === first) ? first : undefined;
}

/** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ③: the hosts a batch's goals avoid (a repair relaunch after its worker lease was lost there). */
export function batchAvoidHosts(goals: readonly { readonly avoidHosts?: readonly string[] }[]): string[] {
  return [...new Set(goals.flatMap((g) => g.avoidHosts ?? []))];
}

/** ③ — soft avoid: the avoided hosts leave the room while another host has some · none other = they stay (wait less, not forever). */
export function avoidRoom(room: BatchRemoteRoom, avoid: readonly string[]): BatchRemoteRoom {
  if (!avoid.length) return room;
  const bad = new Set(avoid.map((h) => h.toLowerCase().split('.')[0]));
  const keep = Object.keys(room.slots).filter((h) => !bad.has(h.toLowerCase().split('.')[0]!));
  if (!keep.length) return { ...room, skipped: [...room.skipped, `avoided ${avoid.join(',')}: no other host has room — kept`] };
  return { slots: Object.fromEntries(keep.map((h) => [h, room.slots[h]!])),
    skipped: [...room.skipped, ...Object.keys(room.slots).filter((h) => !keep.includes(h)).map((h) => `${h}: avoided (its worker lease was lost under an earlier launch)`)] };
}

/** Size remote room with the same CPU/RAM policy used by the batch on the worker. */
export function batchRemoteRoom(local: string, policy: FleetBatchPolicy, options: {
  readonly facts?: ResourceFacts;
  readonly stateRoot?: string;
  readonly now?: Date;
  /** HQ-IDENTITY-ALIAS-HOSTNAME: admit only hosts verified distinct from the HQ (fleetIdentity.remote). Absent: every ledger hand. */
  readonly admit?: (host: string) => boolean;
  /** Prefer a direct PR host. Only an HQ dispatcher can offer the spot fallback. */
  readonly prAccess?: boolean;
  readonly repairViaHq?: boolean;
  /** C2: run only on this host (its checkout holds a stranded fix commit) — no room there = no room (the batch waits). */
  readonly prefer?: string;
  /** ③: hosts to leave out while another has room (avoidRoom). */
  readonly avoid?: readonly string[];
} = {}): BatchRemoteRoom {
  const now = options.now ?? new Date();
  const facts = options.facts ?? resourceFacts({ fresh: true, now });
  const root = options.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const holds = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).hostHolds ?? {};
  const cap = loadCapacityPolicy().maxLoadPerCpu;
  const hands = new Set(hostsByTag('role:hand', { facts }));
  const slots: Record<string, number> = Object.create(null);
  const skipped: string[] = [];
  const spots = new Set<string>();
  for (const fact of facts.hosts) {
    const host = fact.host;
    if (!hands.has(host) || fact.source !== 'ledger' || fact.hq
      || host.toLowerCase().split('.')[0] === local.toLowerCase().split('.')[0]) continue;
    if (options.admit && !options.admit(host)) { skipped.push(`${host}: identity not verified distinct from HQ`); continue; }
    if (isSpotFact(fact)) spots.add(host);
    if (options.prAccess && !options.repairViaHq && spots.has(host)) { skipped.push(`${host}: ${PR_ACCESS_GAP}`); continue; }
    const hold = holds[host];
    const unavailable = hold && Date.parse(hold.until) > now.getTime() ? `quarantined (${hold.why})`
      : newWorkHold(host, facts) ?? (fact.health !== 'healthy' ? `health ${fact.health}` : null);
    const capacity = batchHostFromFact(fact);
    const reason = unavailable ?? (!capacity ? 'CPU/RAM measurements unavailable'
      : capacity.load1! / capacity.cpus >= cap ? `load per core at or above ${cap}` : null);
    if (reason || !capacity) { skipped.push(`${host}: ${reason}`); continue; }
    const room = batchSlots(capacity, policy);
    if (room.slots > 0) slots[host] = room.slots;
    else skipped.push(`${host}: no ${room.limitedBy.toUpperCase()} slots`);
  }
  if (options.prefer) {
    const want = options.prefer.toLowerCase().split('.')[0];
    const hit = Object.keys(slots).find((h) => h.toLowerCase().split('.')[0] === want);
    const others = Object.keys(slots).filter((h) => h !== hit).map((h) => `${h}: not ${options.prefer} (the batch's stranded commit is on that host)`);
    return { slots: hit ? { [hit]: slots[hit]! } : {}, skipped: [...skipped, ...others, ...(hit ? [] : [`${options.prefer}: the preferred host has no room — waiting`])] };
  }
  if (options.prAccess && Object.keys(slots).some(h => !spots.has(h))) {
    for (const h of spots) if (slots[h]) { delete slots[h]; skipped.push(`${h}: ${PR_ACCESS_GAP}`); }
  }
  return avoidRoom({ slots, skipped }, options.avoid ?? []);
}

export function createRemoteBatchFleet(host: string, options: LiveOverflowOptions): BatchFleet {
  const port = createLiveSubagentOverflow(options);
  const jobs = new Map<string, {
    controller: AbortController;
    finished: Promise<void>;
    result?: FleetCollect | { refused: string };
  }>();
  return {
    async spawn(request) {
      if (request.target !== 'child-harness' || !request.goal) {
        return { ok: false, refused: 'Remote capsule requires a child-harness goal', selection: null };
      }
      const workerId = randomUUID();
      const controller = new AbortController();
      // Absolute repo and workdir paths belong to the caller. The SSH launcher supplies the worker's checkout and universe.
      const { repo: _repo, workdir: _workdir, ...params } = request.params ?? {};
      const envelope = { ...request, params, cellId: undefined };
      const job: NonNullable<ReturnType<typeof jobs.get>> = {
        controller,
        finished: port.runRemote({
          taskId: workerId, description: '', prompt: request.goal, subagentType: request.target, depth: 0,
          argv: ['eln', 'fleet', capsuleCommand, JSON.stringify(envelope)], fleetCapsule: true,
        }, host, 'child-harness', controller.signal).then(({ output }) => {
          const result = JSON.parse(output) as FleetCollect;
          if (result.final !== true || !result.result || typeof result.result.summary !== 'string') {
            throw new Error('Invalid remote capsule completion');
          }
          job.result = { ...result, workerId };
        }).catch((error: unknown) => {
          job.result = { refused: `Remote capsule on ${host}: ${error instanceof Error ? error.message : String(error)}` };
        }),
      };
      jobs.set(workerId, job);
      return { ok: true, workerId, driver: request.target, selection: null };
    },
    async collect(workerId) {
      const job = jobs.get(workerId);
      if (!job) return { refused: 'Unknown remote capsule' };
      return job.result ?? { workerId, state: 'working', final: false, result: null, cleanup: null, tail: null };
    },
    async stop(workerId, reason) {
      const job = jobs.get(workerId);
      if (!job) return { ok: false, refused: 'Unknown remote capsule' };
      if (!job.result) job.controller.abort(reason);
      await job.finished;
      if (!job.result || 'refused' in job.result) {
        return { ok: false, refused: job.result?.refused ?? 'Remote capsule did not confirm completion' };
      }
      return { ok: true, detail: `Remote capsule on ${host} reached a terminal state` };
    },
  };
}

function liveCapsuleCapacity() {
  const host = liveBatchHost();
  const { hqHost, hqIdentity } = liveFleetIdentity(host.hostname);
  return { host, policy: loadFleetBatchPolicy(), hqHost, hqIdentity };
}

/** EOF means the caller disconnected. A stop frame carries the caller's reason into capsule cleanup. */
export async function runRemoteFleetCapsule(
  request: FleetSpawnRequest, fleet: BatchFleet, control: NodeJS.ReadableStream,
  capacity: Pick<RunFleetBatchInput, 'host' | 'policy' | 'hqHost' | 'hqIdentity'> = liveCapsuleCapacity(),
): Promise<FleetCollect> {
  if (request.target !== 'child-harness' || typeof request.goal !== 'string' || !request.goal.trim()) {
    throw new Error('Invalid remote child-harness envelope');
  }
  const abort = new AbortController();
  let frame = '';
  const disconnect = (): void => { abort.abort('Remote capsule caller disconnected'); };
  const data = (chunk: Buffer | string): void => {
    if (abort.signal.aborted) return;
    frame += chunk.toString();
    if (!frame.includes('\n') && frame.length < 4096) return;
    try {
      const reason: unknown = JSON.parse(frame.split('\n', 1)[0]!);
      if (typeof reason === 'string') { abort.abort(reason); return; }
    } catch { /* malformed control frame */ }
    disconnect();
  };
  control.once('end', disconnect);
  control.once('error', disconnect);
  control.on('data', data);
  let completion: FleetCollect | undefined;
  try {
    const batch = await runFleetBatch({
      kind: request.target, goals: [{ goal: request.goal }], owner: request.owner,
      params: { ...request.params, repo: process.cwd(), workdir: undefined },
      ...capacity, signal: abort.signal,
      fleet: {
        spawn: (input) => fleet.spawn({ ...request, ...input, cellId: undefined }),
        stop: (id, reason) => fleet.stop(id, reason),
        async collect(id) {
          const result = await fleet.collect(id);
          if (!('refused' in result) && result.final) completion = result;
          return result;
        },
      },
    });
    const result = batch.envelopes[0]!;
    if (completion) return completion;
    if (result.state === 'stopped' && result.workerId === null) {
      return { workerId: '', state: 'failed', final: true, result: { ok: false, summary: result.summary }, cleanup: null, tail: null };
    }
    throw new Error(result.summary);
  } finally {
    control.removeListener('data', data);
    control.removeListener('end', disconnect);
    control.removeListener('error', disconnect);
    control.pause();
  }
}

/** Sim seams — absent = the ssh binary · `<nexus root>/<batch_result.artifact_dir>` · remote-universe.yaml batch_result. */
export interface LiveBatchRemoteSeams {
  readonly spotApp?: SpotApp;
  readonly exec?: (argv: readonly string[], signal?: AbortSignal) => ChildProcessWithoutNullStreams;
  readonly artifactRoot?: string;
  readonly policy?: FleetConductorPolicy;
  readonly readPr?: ReadPr;
  readonly gh?: typeof import('../git-fs/gh-cli.js').runGhCliWithResult;
  readonly pin?: typeof liveCapsulePin;
  readonly namedPin?: typeof namedRelayPin;
  readonly repoDir?: string;
  readonly inlineMaxBytes?: number;
  readonly artifactMaxBytes?: number;
}

const MIB = 1024 * 1024; // not-policy: unit conversion
const HOUR_MS = 3_600_000;

const spawnSsh = (argv: readonly string[], signal?: AbortSignal): ChildProcessWithoutNullStreams =>
  spawn('ssh', [...argv], { stdio: ['pipe', 'pipe', 'pipe'], signal });

const STDERR_REASON_CHARS = 500; // not-policy: display length of one failure line
/**
 * CAPSULE-DEATH-REASON: why a dead worker says it died. The last characters alone lose it: the shell prints the whole launch line after
 * the error (`[1]+ Exit 1 ELANOUS_…`), and the summary is what names the owner (12-22: a missing relay read as «receipt-unparsed»).
 */
export function stderrReason(stderr: string): string {
  const lines = stderr.trim().split('\n').filter(l => !/^\[\d+\][+-]?\s+(?:Exit|Done|Terminated|Killed|Aborted)\b/.test(l));
  const at = lines.reduce((last, l, i) => /^(?:\w*Error|error|fatal|panic)\b.*:/.test(l.trim()) ? i : last, -1);
  const text = lines.slice(Math.max(0, at)).join('\n').trim();
  return at >= 0 ? text.slice(0, STDERR_REASON_CHARS) : text.slice(-STDERR_REASON_CHARS);
}

/** `dispatch.runId` = the HQ batch run id (fleet-cli `contract.run`) — carried to the worker with a fresh attempt id per run;
 *  the worker runs a dispatched batch here only with both signal and run id (FLEET-BATCH-REMOTE-PLACEMENT r2). */
export function liveBatchRemote(origin: string, timeoutMs: number, seams: LiveBatchRemoteSeams = {},
  dispatch: { readonly shipSpots?: boolean; readonly bodyKinds?: BatchBodyKinds | null; readonly implementBase?: string; readonly harvestAtHq?: boolean; readonly runId?: string; readonly repo?: string; readonly facts?: ResourceFacts } = {}): BatchRemoteDispatch {
  const { leaseTtlS, tickS } = loadFleetPoolPolicy();
  const { repoDir, meshProbeTimeoutS, batchResult } = loadRemoteUniversePolicy();
  const inlineMaxBytes = seams.inlineMaxBytes ?? batchResult.inlineMaxMb * MIB;
  const artifactMaxBytes = seams.artifactMaxBytes ?? batchResult.artifactMaxMb * MIB;
  const leaseMs = leaseTtlS * 1000;
  const probeMs = meshProbeTimeoutS * 1000;
  // Compare the Git blob identity so an origin containing credentials stays on HQ.
  const url = Buffer.from(origin + '\n');
  const identity = createHash('sha1').update(`blob ${url.length}\0`).update(url).digest('hex');
  const cdRepo = `cd ${remoteHomePath(seams.repoDir ?? repoDir)}`;
  const checkOrigin = `test "$(git config --get remote.origin.url | git hash-object --stdin)" = ${identity}`;
  const enterRepo = `${cdRepo} && ${checkOrigin}`;
  const notReady = new Map<string, string>();
  const workerHeads = new Map<string, string>();
  const spot = (host: string) => !!dispatch.repo && isSpotHost(host, (dispatch.facts ?? resourceFacts({ fresh: true })).hosts);
  const shipsSpot = (host: string) => !!dispatch.shipSpots && spot(host);
  const ssh = (host: string, script: string, signal?: AbortSignal) => {
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error('Invalid batch host name');
    return (seams.exec ?? spawnSsh)(['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${meshProbeTimeoutS}`,
      '-o', `ServerAliveInterval=${Math.min(tickS, meshProbeTimeoutS)}`, '-o', 'ServerAliveCountMax=1',
      host, `bash -lc ${shellQuote(script)}`], signal);
  };

  // Only a missing checkout is repairable. Never replace a checkout with the wrong origin.
  const missing = 83;
  const probeScript = `command -v eln >/dev/null || exit 42; test -e ${remoteHomePath(seams.repoDir ?? repoDir)}/.git || exit ${missing}; ${cdRepo} || exit 41; ${checkOrigin} || exit 43; git rev-parse HEAD`;
  const checking = new Map<string, Promise<boolean>>();
  async function check(host: string, signal?: AbortSignal): Promise<boolean> {
    const run = (script: string, timeoutMs: number) =>
      collectChild(ssh(host, script, signal), null, { timeoutMs, capBytes: 64 * 1024 });
    const first = await run(probeScript, probeMs);
    if (first.code !== missing || signal?.aborted) {
      if (first.code === 0) workerHeads.set(host, first.stdout.trim().split('\n').at(-1)!);
      else notReady.set(host, first.code === 43 ? 'host/workrepo-mismatch' : first.code === 41 ? 'host/workrepo-missing' : first.code === 42 ? 'host/shell-env-missing' : 'host/unreachable');
      return first.code === 0;
    }
    const policy = seams.policy ?? loadFleetConductorPolicy();
    if (policy.placement.remoteRepo !== (seams.repoDir ?? repoDir)) {
      throw new BatchCheckoutError('fleet checkout: checkout path mismatch');
    }
    let prepare: string;
    if (spot(host)) {
      // Never run the generic clone/agent bootstrap on a spot. Use the detached golden.
      if (!spotForge(origin)) throw new BatchCheckoutError('fleet checkout: unexpected spot origin');
      const dest = remoteHomePath(policy.placement.remoteRepo);
      prepare = `set -e
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git clone -q --local --no-checkout ${remoteHomePath(hostPath('cache', { id: 'spot-golden' }))} ${dest}
cd ${dest}
git remote set-url origin ${shellQuote(origin)}
git config remote.origin.pushurl disabled://gateway
git checkout -q --detach HEAD`;
    } else prepare = fleetCheckoutScript(policy);
    const prepared = await run(prepare, policy.placement.launchTimeoutSec * 1000);
    if (prepared.code !== 0) {
      // Only the conductor's diagnostic is safe to relay. Git stderr may include credentials.
      const reason = prepared.stderr.split('\n').find(line => line.startsWith('fleet checkout:'));
      throw new BatchCheckoutError(reason ?? `fleet checkout: ${prepared.code === null ? 'timed out or killed' : 'exit ' + prepared.code}`);
    }
    const verified = await run(probeScript, probeMs);
    if (verified.code !== 0) throw new BatchCheckoutError('fleet checkout: readiness check failed after preparation');
    workerHeads.set(host, verified.stdout.trim().split('\n').at(-1)!);
    return true;
  }

  return {
    shipsSpot,
    harvestAtHq: dispatch.harvestAtHq,
    leaseMs,
    notReadyReason: host => notReady.get(host),
    ready(host, signal) {
      // Parallel goals on the same host must not race worktree add / clone.
      const pending = checking.get(host) ?? check(host, signal).finally(() => checking.delete(host));
      checking.set(host, pending);
      return pending;
    },
    async run(host, goal, signal, renewClaim) {
      // HQ owns the cell claim. The worker gets the goal without a second cell claim.
      const { cellId: _cellId, body: asked, ...payload } = goal;
      let kind = '';
      // HQ harvest keeps the local commit on the worker for the caller's publication checks.
      const preemptible = spot(host);
      const body = resolveBatchGoalBody(goal, dispatch.bodyKinds);
      const publish = preemptible && dispatch.shipSpots && body.ok && body.code && !dispatch.harvestAtHq;
      const policy = dispatch.harvestAtHq || preemptible ? seams.policy ?? loadFleetConductorPolicy() : null;
      const read = seams.readPr ?? realChildHarnessHost.prHead!;
      const env: Record<string, string> = {};
      let target: Awaited<ReturnType<typeof sendRepairBundle>> | undefined;
      try {
        if (asked) {
          kind = ` --kind ${codeSliceBody(loadHeteroBodyContract(), asked)}`;
          // The slice is a commit on a branch, so the body needs a checkout whatever its verb is.
          payload.isolationTags = [...new Set([...(goal.isolationTags ?? []), ...(goal.verb ? [`verb:${goal.verb}`] : []), 'kind:code'])];
        }
        const base = (goal.verb ? goal.base : undefined) ?? dispatch.implementBase ?? (preemptible && dispatch.shipSpots && !goal.pr && body.ok && body.code
          ? spotBase(dispatch.repo!, goal.base) : undefined);
        if (base) {
          if (!/^[a-f0-9]{40}$/.test(base)) throw Error('invalid implement base');
          if (preemptible && workerHeads.get(host) !== base) {
            const source = await readSpotBase(dispatch.repo!, origin, base, workerHeads.get(host),
              script => ssh(host, `${enterRepo} || exit 43\n${script}`, signal),
              policy!.placement.launchTimeoutSec * 1000, seams.spotApp);
            debug.log('fleet-batch', 'spot-source', { host, base, source });
          } else if (workerHeads.get(host) !== base) {
            const script = `${enterRepo} || exit 43\ngit fetch -q --no-tags --no-write-fetch-head origin ${base} || exit 84`;
            const fetch = await collectChild(ssh(host, script, signal), null, {
              timeoutMs: (policy ?? loadFleetConductorPolicy()).placement.launchTimeoutSec * 1000, capBytes: 64 * 1024,
            });
            // Never relay Git diagnostics, which can include credentials.
            if (fetch.code === 43) throw Error('host/workrepo-mismatch');
            if (fetch.code === 84) throw Error('head-mismatch');
            if (fetch.code !== 0) throw Error('host/unreachable');
          }
          // The child harness adds its own detached worktree at goal.base. Never move the shared HEAD.
          payload.base = base;
        }
        // Only these two launches hand out HQ's session. Elsewhere the name needs a receipt that already carries it.
        if (!policy && parseHqRelayRef(goal.brain) && goal.selectedBrain?.model !== goal.brain) throw Error(`${goal.brain} is not handed to this host by a plain batch`);
        if (policy) {
          const pin = (seams.namedPin ?? namedRelayPin)(policy, host, preemptible, goal.brain) ?? (seams.pin ?? liveCapsulePin)(policy, host, preemptible);
          if (!pin.env && (preemptible || !pin.account)) throw new Error(pin.why);
          delete payload.brainEnv;
          delete payload.brainReceipt;
          if (pin.ladder?.length) payload.brains = [...pin.ladder];

          if (goal.pr) {
            target = await sendRepairBundle(dispatch.repo!, goal.pr, read, policy, workerHeads.get(host),
              script => ssh(host, `${enterRepo} || exit 1\n${script}`, signal));
            env.ELANOUS_REPAIR_HEAD = target.head;
            if (target.comparison) env.ELANOUS_REPAIR_BASE = target.comparison;
          }
          if (target || publish) payload.goal = shipGoalText(goal.goal, policy);
          Object.assign(env, capsuleLaunchEnv(policy, pin, !!target || !!publish || !!dispatch.harvestAtHq));
          if (Object.keys(env).some(key => !/^ELANOUS_[A-Z0-9_]+$/.test(key))) throw new Error('unsafe capsule environment');
        }
      } catch (error) {
        return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: '', workerId: null, state: 'refused',
          left: [], summary: `spot launch refused: ${String(error).split('\n')[0]}` } };
      }
      const lease = randomUUID();
      const dispatchEnv = [...Object.entries(env).map(([key, value]) => `${key}=${shellQuote(value)}`), `${batchDispatchEnv.dispatched}=1`, `${batchDispatchEnv.lease}=${lease}`,
        ...(dispatch.runId ? [`${batchDispatchEnv.run}=${shellQuote(dispatch.runId)}`] : [])].join(' ');
      debug.log('fleet-batch', 'dispatch-attempt', { runId: dispatch.runId ?? null, lease, executionHost: host, goalId: goal.id ?? null });
      // Enable job control so the background CLI handles SIGINT for stop/cleanup.
      // Keep the SSH stdin open as an attempt lease. EOF or a missed renewal ends it.
      const script = [
        `${enterRepo} || exit 1`,
        ...(preemptible ? ['unset "${!GH_@}" "${!GITHUB_@}"'] : []),
        `IFS= read -r -t ${leaseTtlS} goal || exit 255`,
        'set -m',
        // This worker owns the attempt even if its measured room disappears after placement.
        `${dispatchEnv} eln fleet batch --goals-file - --json${kind} <<< "$goal" &`,
        'batch=$!',
        `while kill -0 "$batch" 2>/dev/null; do
          if ! IFS= read -r -t ${leaseTtlS} renewal; then
            kill -INT "$batch" 2>/dev/null
            wait "$batch"
            exit 255
          fi
        done`,
        'wait "$batch"',
      ].join('\n');

      const child = ssh(host, script, signal);
      // CHILD-HARNESS-BATCH-REMOTE-SPAWN-6: a receipt past the inline limit is kept whole as an HQ artifact, never truncated.
      const spill = createResultSpill({ inlineMaxBytes, artifactMaxBytes, artifactKeepMs: batchResult.artifactKeepH * HOUR_MS,
        artifactRoot: seams.artifactRoot ?? defaultArtifactRoot(batchResult.artifactDir) });
      const output = collectChild(child, null,
        { keepStdin: true,
         timeoutMs: Math.max(timeoutMs, (goal.timeoutMin ?? 0) * 60_000) + leaseMs, capBytes: inlineMaxBytes, onStdout: (chunk) => spill.write(chunk) });
      const beat = () => { if (!child.stdin.writableNeedDrain) child.stdin.write('\n'); };
      child.stdin.write(JSON.stringify([payload]) + '\n');
      let timer: ReturnType<typeof setTimeout>;
      const renew = () => {
        if (renewClaim && !renewClaim()) { child.kill(); return; }
        beat();
        timer = setTimeout(renew, tickS * 1000);
      };
      timer = setTimeout(renew, tickS * 1000);
      const failed = (summary: string) => ({ state: 'finished' as const, envelope: {
        id: goal.id!, goal: goal.goal, lane: '', workerId: null, state: 'failed' as const, left: [], summary,
      } });
      const result = await output.catch((error: unknown) => {
        spill.discard();
        // The worker answered, too much: the same goal elsewhere answers the same way — fail it, never redispatch.
        if (spill.refused) return null;
        throw error;
      }).finally(() => clearTimeout(timer));
      if (result === null) return failed(`remote receipt exceeded the ${artifactMaxBytes}-byte artifact cap — refused`);
      let kept = false;
      try {
        if (result.code === null || result.code === 255) return { state: 'lost', detail: 'worker connection closed' };
        const envelope = (JSON.parse(spill.text()) as { envelopes?: BatchEnvelope[] }).envelopes?.[0];
        if (envelope && envelope.id === goal.id && typeof envelope.summary === 'string' && Array.isArray(envelope.left)) {
          if ((target || publish) && (signal?.aborted || (renewClaim && !renewClaim()))) return failed('HQ delivery cancelled or claim lost');
          const completed = target && policy && !dispatch.harvestAtHq
            ? finishSpotRepair(dispatch.repo!, host, target, read, policy, envelope)
            : publish && policy ? finishSpotImplementation(dispatch.repo!, host, goal.goal, policy, envelope, seams.gh) : envelope;
          if (!spill.path) return { state: 'finished', envelope: completed };
          kept = true;
          return { state: 'finished', envelope: spilledEnvelope(completed, spill, inlineMaxBytes, batchResult.summaryTailChars) };
        }
      } catch { /* missing or invalid worker receipt */ } finally {
        if (!kept) spill.discard();
      }
      return failed(`worker batch exited ${result.code} without a valid receipt${result.stderr.trim() ? `: ${stderrReason(result.stderr)}` : ''}`);
    },
  };
}
