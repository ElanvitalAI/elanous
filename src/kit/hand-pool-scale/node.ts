// HAND-POOL-LEDGER-SCALE — the hand-pool graph node (graphs/triggers/hand-pool.yaml · recipe hand-pool-tick). One tick:
// measure (usage ⊕ KPIs ⊕ anomalies ⊕ plan) → live stage: apply through the burst seat door · any other stage (shadow · a
// manual run): plan only. Always writes the guardian's KPI snapshot ({stateRoot}/loop-agents/guardian/hand-pool.json = the
// trigger's goal) and prints one outcome JSON line for the graph runner.
import { existsSync, readFileSync } from 'node:fs';
import { applyHandPoolPlan } from './apply.js';
import { liveHandPoolDoors, measureHandPool, writeHandPoolSnapshot } from './live.js';

function stageOf(): string {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!p || !existsSync(p)) return 'manual';
    const ctx = JSON.parse(readFileSync(p, 'utf8')) as { input?: { stage?: string } };
    return ctx.input?.stage ?? 'manual';
  } catch { return 'manual'; }
}

export async function handPoolTick(stage: string): Promise<Record<string, unknown>> {
  const tick = await measureHandPool();
  const actions = stage === 'live' ? await applyHandPoolPlan(tick, await liveHandPoolDoors()) : [];
  const wrote = writeHandPoolSnapshot(tick, { stage, actions });
  return { outcome: wrote ? 'ok' : 'fail', stage, up: tick.plan.up, close: tick.plan.close.length, blocked: tick.plan.blocked ?? null, anomalies: tick.usage.anomalies.length, actions };
}

if (import.meta.main) {
  handPoolTick(stageOf()).then((r) => console.log(JSON.stringify(r)), (e) => { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; });
}
