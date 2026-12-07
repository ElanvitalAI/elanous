// The HQ batch owns the cell claim. The selected worker owns capsule execution and cleanup.
import { randomUUID } from 'node:crypto';
import type { FleetCollect, FleetSpawnRequest } from './fleet.js';
import { runFleetBatch, liveBatchHost, loadFleetBatchPolicy, type BatchFleet, type RunFleetBatchInput } from './fleet-batch.js';
import { createLiveSubagentOverflow, type LiveOverflowOptions } from './subagent-overflow.js';

const capsuleCommand = 'run-capsule';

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

/** EOF means the caller disconnected. A stop frame carries the caller's reason into capsule cleanup. */
export async function runRemoteFleetCapsule(
  request: FleetSpawnRequest, fleet: BatchFleet, control: NodeJS.ReadableStream,
  capacity: Pick<RunFleetBatchInput, 'host' | 'policy'> = { host: liveBatchHost(), policy: loadFleetBatchPolicy() },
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
