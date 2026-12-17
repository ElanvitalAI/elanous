// The HQ batch owns the cell claim. The selected worker owns capsule execution and cleanup.
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { remoteHomePath, shellQuote } from '../kit/fleet-conductor/index.js';
import { batchHostFromFact, loadFleetConductorPolicy, readLedger } from '../kit/fleet-conductor/graph-nodes.js';
import { hostsByTag, newWorkHold, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { batchSlots, type BatchEnvelope, type BatchRemoteDispatch, type BatchRemoteRoom, type FleetBatchPolicy } from './fleet-batch.js';
import { liveFleetIdentity } from './fleet-hq.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
import { loadRemoteUniversePolicy } from './remote-universe.js';
import type { FleetCollect, FleetSpawnRequest } from './fleet.js';
import { runFleetBatch, liveBatchHost, loadFleetBatchPolicy, type BatchFleet, type RunFleetBatchInput } from './fleet-batch.js';
import { collectChild, createLiveSubagentOverflow, type LiveOverflowOptions } from './subagent-overflow.js';
import { createResultSpill, defaultArtifactRoot, spilledEnvelope } from './fleet-batch-remote-result.js';
import { batchDispatchEnv } from './fleet-batch-run-record.js';
import { debug } from '../debug/log.js';

const capsuleCommand = 'run-capsule';

// REPAIR-PLACEMENT-NEEDS-PR-READ (0.4.17 P0 · Claude OP 12-16 03:2x · 12-16 00:17–00:29 KST six of twelve review-reject repair batches
// were placed on a spot host and refused «child-harness spawn: repair target #N: the PR could not be read»): a goal that names the open
// PR it repairs (`pr`) reads that PR and pushes its branch from the capsule (capsule-repair-target.ts) — so its batch is placed only on
// a host that can. A preemptible host (the guardian's `preemptible` fact · never a host name) has no GitHub access by design
// (SPOT-SHIP-VIA-HQ · credentials are never copied to it), so it is skipped with that reason; no capable host with room = the batch
// waits («waiting for room» · the repair owner relaunches it later · src/land-graph/repair-attempt.ts).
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
export function batchPreferHost(goals: readonly { readonly preferHost?: string }[]): string | undefined {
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
  /** REPAIR-PLACEMENT-NEEDS-PR-READ: the batch repairs open PRs — a host that cannot read and push a PR is skipped (PR_ACCESS_GAP). */
  readonly prAccess?: boolean;
  /** C2: run only on this host (its checkout holds a stranded fix commit) — no room there = no room (the batch waits). */
  readonly prefer?: string;
  /** ③: hosts to leave out while another has room (avoidRoom). */
  readonly avoid?: readonly string[];
} = {}): BatchRemoteRoom {
  const now = options.now ?? new Date();
  const facts = options.facts ?? resourceFacts({ fresh: true, now });
  const root = options.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const holds = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).hostHolds ?? {};
  const cap = loadFleetConductorPolicy().placement.hostLoadPerCpuMax;
  const hands = new Set(hostsByTag('role:hand', { facts }));
  const slots: Record<string, number> = Object.create(null);
  const skipped: string[] = [];
  for (const fact of facts.hosts) {
    const host = fact.host;
    if (!hands.has(host) || fact.source !== 'ledger' || fact.hq
      || host.toLowerCase().split('.')[0] === local.toLowerCase().split('.')[0]) continue;
    if (options.admit && !options.admit(host)) { skipped.push(`${host}: identity not verified distinct from HQ`); continue; }
    if (options.prAccess && fact.preemptible === true) { skipped.push(`${host}: ${PR_ACCESS_GAP}`); continue; }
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
  readonly exec?: (argv: readonly string[], signal?: AbortSignal) => ChildProcessWithoutNullStreams;
  readonly artifactRoot?: string;
  readonly inlineMaxBytes?: number;
  readonly artifactMaxBytes?: number;
}

const MIB = 1024 * 1024; // not-policy: unit conversion
const HOUR_MS = 3_600_000;

const spawnSsh = (argv: readonly string[], signal?: AbortSignal): ChildProcessWithoutNullStreams =>
  spawn('ssh', [...argv], { stdio: ['pipe', 'pipe', 'pipe'], signal });

/** `dispatch.runId` = the HQ batch run id (fleet-cli `contract.run`) — carried to the worker with a fresh attempt id per run;
 *  the worker runs a dispatched batch here only with both signal and run id (FLEET-BATCH-REMOTE-PLACEMENT r2). */
export function liveBatchRemote(origin: string, timeoutMs: number, seams: LiveBatchRemoteSeams = {},
  dispatch: { readonly runId?: string } = {}): BatchRemoteDispatch {
  const { leaseTtlS, tickS } = loadFleetPoolPolicy();
  const { repoDir, meshProbeTimeoutS, batchResult } = loadRemoteUniversePolicy();
  const inlineMaxBytes = seams.inlineMaxBytes ?? batchResult.inlineMaxMb * MIB;
  const artifactMaxBytes = seams.artifactMaxBytes ?? batchResult.artifactMaxMb * MIB;
  const leaseMs = leaseTtlS * 1000;
  const probeMs = meshProbeTimeoutS * 1000;
  // Compare the Git blob identity so an origin containing credentials stays on HQ.
  const url = Buffer.from(origin + '\n');
  const identity = createHash('sha1').update(`blob ${url.length}\0`).update(url).digest('hex');
  const enterRepo = `cd ${remoteHomePath(repoDir)} && test "$(git config --get remote.origin.url | git hash-object --stdin)" = ${identity}`;
  const ssh = (host: string, script: string, signal?: AbortSignal) => {
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error('Invalid batch host name');
    return (seams.exec ?? spawnSsh)(['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${meshProbeTimeoutS}`,
      '-o', `ServerAliveInterval=${Math.min(tickS, meshProbeTimeoutS)}`, '-o', 'ServerAliveCountMax=1',
      host, `bash -lc ${shellQuote(script)}`], signal);
  };

  return {
    leaseMs,
    async ready(host, signal) {
      const result = await collectChild(ssh(host, `${enterRepo} && command -v eln`, signal), null, { timeoutMs: probeMs, capBytes: 64 * 1024 });
      return result.code === 0;
    },
    async run(host, goal, signal, renewClaim) {
      // HQ owns the cell claim. The worker gets the goal without a second cell claim.
      const { cellId: _cellId, ...payload } = goal;
      const lease = randomUUID();
      const dispatchEnv = [`${batchDispatchEnv.dispatched}=1`, `${batchDispatchEnv.lease}=${lease}`,
        ...(dispatch.runId ? [`${batchDispatchEnv.run}=${shellQuote(dispatch.runId)}`] : [])].join(' ');
      debug.log('fleet-batch', 'dispatch-attempt', { runId: dispatch.runId ?? null, lease, executionHost: host, goalId: goal.id ?? null });
      // Enable job control so the background CLI handles SIGINT for stop/cleanup.
      // Keep the SSH stdin open as an attempt lease. EOF or a missed renewal ends it.
      const script = [
        `${enterRepo} || exit 1`,
        `IFS= read -r -t ${leaseTtlS} goal || exit 255`,
        'set -m',
        // This worker owns the attempt even if its measured room disappears after placement.
        `${dispatchEnv} eln fleet batch --goals-file - --json <<< "$goal" &`,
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
         timeoutMs: timeoutMs + leaseMs, capBytes: inlineMaxBytes, onStdout: (chunk) => spill.write(chunk) });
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
          if (!spill.path) return { state: 'finished', envelope };
          kept = true;
          return { state: 'finished', envelope: spilledEnvelope(envelope, spill, inlineMaxBytes, batchResult.summaryTailChars) };
        }
      } catch { /* missing or invalid worker receipt */ } finally {
        if (!kept) spill.discard();
      }
      return failed(`worker batch exited ${result.code} without a valid receipt${result.stderr.trim() ? `: ${result.stderr.trim().slice(-500)}` : ''}`);
    },
  };
}
