// kit/hq-query-gate/serve — the one live gate of this nexus (http-server `GET /hq/q` · `/hq/q/stats`): createHqGate over the
// read-model thread, observed in the debug log (`hq.gate`). Loaded on the first query only (nothing at daemon boot).
import { debug } from '../../debug/log.js';
import { createHqGate, liveHqGatePolicy } from './index.js';
import { createWorkerRunner } from './worker-client.js';

let gate: ReturnType<typeof createHqGate> | undefined;

export function liveHqGate(): ReturnType<typeof createHqGate> {
  if (gate) return gate;
  const log = (event: string, fields: Record<string, unknown>): void => {
    try { debug.log('hq.gate', event, fields, { level: 'warn' }); } catch { /* observation is fail-soft */ }
  };
  const runner = createWorkerRunner(() => liveHqGatePolicy(), { log });
  gate = createHqGate({ run: runner.run, modelStats: runner.stats, log });
  return gate;
}

export function handleHqQuery(req: Request): Promise<Response> {
  return liveHqGate().handle(req);
}
