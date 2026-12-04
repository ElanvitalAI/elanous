// kit/hq-query-gate/serve — the one live gate of this nexus (http-server `GET /hq/q` · `/hq/q/stats`): createHqGate over two
// gate threads (HQ-CLI-RESIDENT lanes: `walk` = work next · `door` = msg list ⊕ the remote hands' ledger door), observed in the
// debug log (`hq.gate`). Loaded on the first query only (nothing at daemon boot).
import { debug } from '../../debug/log.js';
import { createHqGate, laneOf, liveHqGatePolicy, type HqGateLane } from './index.js';
import { createWorkerRunner } from './worker-client.js';

let gate: ReturnType<typeof createHqGate> | undefined;

export function liveHqGate(): ReturnType<typeof createHqGate> {
  if (gate) return gate;
  const log = (lane: HqGateLane | 'gate') => (event: string, fields: Record<string, unknown>): void => {
    try { debug.log('hq.gate', event, { lane, ...fields }, { level: 'warn' }); } catch { /* observation is fail-soft */ }
  };
  const lanes = { walk: createWorkerRunner(() => liveHqGatePolicy(), { log: log('walk') }), door: createWorkerRunner(() => liveHqGatePolicy(), { log: log('door') }) };
  gate = createHqGate({
    run: (q, timeoutMs) => lanes[laneOf(q)].run(q, timeoutMs),
    modelStats: async () => {
      const [walk, door] = await Promise.all([lanes.walk.stats(), lanes.door.stats()]);
      const out: Record<string, number> = {};
      for (const [lane, s] of [['walk', walk], ['door', door]] as const) for (const [k, v] of Object.entries(s ?? {})) out[`${lane}.${k}`] = v;
      return out;
    },
    log: log('gate'),
    stateRoot: () => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot(),
  });
  return gate;
}

export function handleHqQuery(req: Request): Promise<Response> {
  return liveHqGate().handle(req);
}
