import { AgentRegistry } from '../../agent/registry.js';
import { debug } from '../../debug/log.js';
import { makeHqRelayProvider } from '../../llm/brain-relay/client.js';
import { REVIEW_RELAY_CAPSULE_PREFIX } from '../../llm/brain-relay/policy.js';
import { loadFleetPoolPolicy, placeTask, type AccountGate, type BodyFact, type FleetPoolPolicy,
  type PoolEnvelope } from '../../worker/fleet-pool.js';
import { pullLoop } from './spot-loop.js';
import type { runAssignment } from './spot-run.js';
import type { SpotSubagentPort } from './spot-subagent.js';

/** Placement facts are supplied by the fleet caller, never discovered by a second scheduler.
 * This port serves L0 reviews and fleet-goal subagents; other workspace/tool-bearing verbs retain their capsule path. */
export interface RemoteSubagentPlacement {
  body(): BodyFact;
  backend: string;
  envelope: PoolEnvelope;
  account(): AccountGate;
  policy?: FleetPoolPolicy;
  subagent?: SpotSubagentPort;
}

export function remoteSubagentHost(base: string, token: string,
  send: (url: string, init: RequestInit) => Promise<Response>, placement: RemoteSubagentPlacement) {
  if (!placement.backend.trim()) throw Error('Missing placement backend');
  const policy = placement.policy ?? loadFleetPoolPolicy();
  const registry = new AgentRegistry();
  const lanes = new Set<ReturnType<typeof pullLoop>>();
  let stopped = false;
  const execute: typeof runAssignment = async (job, signal, post, hooks) => {
    if (job.capsule === 'subagent') {
      if (job.kind !== 'fleet-goal' || job.risk || !hooks?.subagent?.ready()) throw Error('Spot subagent dependencies unavailable');
      signal.throwIfAborted();
      const result = await hooks.subagent.run(job, signal, hooks);
      signal.throwIfAborted();
      await post(result);
      return;
    }
    if (job.kind !== 'review' || job.bundle_url || job.risk || !job.brainToken || !hooks) throw Error('Expected L0 review');
    const steps: { rc: number; stdout: string; stderr: string }[] = [];
    for (const step of job.steps) {
      const { prompt, backend } = step as { prompt: string; backend: string };
      if (!prompt || backend !== placement.backend) throw Error('Missing review input');
      const provider = makeHqRelayProvider(backend, { capsuleBase: () => REVIEW_RELAY_CAPSULE_PREFIX + job.id,
        token: () => job.brainToken, url: () => base + '/v1/spot/brain', fetch: ((url, init) => send(String(url), init ?? {})) as typeof fetch,
        fallback: async () => null });
      signal.throwIfAborted();
      const { task, events } = registry.spawn({ definition: { name: 'review', systemPrompt: 'Review the supplied material.', tools: [] },
        // The transport is already bound to this lease; a routing ref would rebuild it without that binding.
        prompt, provider: { ...provider, defaultModel: backend }, tools: [], dispatchTool: async () => { throw Error('L0 review has no tools'); } });
      const abort = () => task.controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      try {
        for await (const _ of events) { /* AgentRegistry records lifecycle and output. */ }
        signal.throwIfAborted();
        if (task.state !== 'done' || !task.result) throw Error('Subagent review incomplete');
        steps.push({ rc: 0, stdout: task.result, stderr: '' });
      } finally { signal.removeEventListener('abort', abort); registry.prune(0); }
    }
    await post({ receipt: { id: job.id, head: job.head, steps } });
  };
  return {
    retired: () => stopped,
    ticket: () => {
      const tickets = [...lanes].flatMap(lane => lane.ticket() ? [lane.ticket()!] : []);
      return tickets.length ? { tickets } : undefined;
    },
    async tick(notice: unknown, acceptWork = true) {
      if (stopped) return;
      if (notice) {
        stopped = true;
        await Promise.allSettled([...lanes].map(lane => lane.tick(notice, false)));
        return;
      }
      for (const lane of lanes) if (!lane.busy()) { lane.close(); lanes.delete(lane); }
      await Promise.all([...lanes].map(lane => lane.tick(null, false)));
      if (!acceptWork) return;
      const body = placement.body(), cost = policy.bodies['in-process'];
      // Missing or unbounded memory facts cannot authorize an unbounded number of polls.
      if (body.kind !== 'in-process' || !Number.isFinite(body.ramFreeMb) || body.ramFreeMb! < 0) return;
      while (!stopped) {
        const count = lanes.size;
        const result = placeTask({ env: { ...placement.envelope, bodies: ['in-process'] },
          bodies: [{ ...body, freeSlots: undefined, newWorkHold: body.newWorkHold ||
            (body.freeSlots !== undefined && count >= body.freeSlots ? 'placement slots full' : undefined) }],
          loads: new Map([[body.host, { ramMb: count * cost.rssMb, cpu: count * cost.cpu, byBody: { [body.id]: count } }]]),
          avoid: new Set(), payerLive: count, gate: placement.account(), policy });
        if (result.kind === 'wait') {
          debug.log('spot.subagent-host', 'admission.wait', { live: count, reason: result.reason });
          break;
        }
        const lane = pullLoop(base, token, send, execute, placement.subagent, { reviewBackend: placement.backend });
        lanes.add(lane);
        await lane.tick(null);
      }
    },
    close() { stopped = true; for (const lane of lanes) lane.close(); lanes.clear(); },
  };
}
