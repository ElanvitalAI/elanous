// HAND-POOL-LEDGER-SCALE — the hand-pool graph node (graphs/triggers/hand-pool.yaml · recipe hand-pool-tick). One tick:
// measure (usage ⊕ KPIs ⊕ anomalies ⊕ plan) → live stage: apply through the burst seat door · any other stage (shadow · a
// manual run): plan only. Always writes the guardian's KPI snapshot ({stateRoot}/loop-agents/guardian/hand-pool.json = the
// trigger's goal) and prints one outcome JSON line for the graph runner.
import { existsSync, readFileSync } from 'node:fs';
import { debug } from '../../debug/log.js';
import { applyHandPoolPlan } from './apply.js';
import { liveHandPoolDoors, measureHandPool, recordImplStageSignal, writeHandPoolSnapshot } from './live.js';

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
  const applyNow = Date.now();
  const actions = stage === 'live' ? await applyHandPoolPlan(tick, await liveHandPoolDoors(), { now: applyNow }) : [];
  if (stage === 'live') {
    const signalNow = Math.max(applyNow, Date.parse(tick.usage.at), Date.now());
    recordImplStageSignal(tick, actions, { now: signalNow });
  }
  const wrote = writeHandPoolSnapshot(tick, { stage, actions });
  // HAND-POOL-DOOR-OBSERVED — the decision and what the door did are in `eln logs` (11-30 05:3x: 6 h of «늘림 0/4» lived
  // only in hand-pool.json — `eln logs --grep hand-pool` showed nothing). One line per tick that decided or did something.
  if (tick.plan.up > 0 || tick.plan.close.length || actions.length) {
    const opened = actions.filter((a) => /^늘림 \S+ \(/.test(a)).length; // apply.ts: `늘림 <seat> (<pane>)` = one opened hand
    debug.log('hand-pool', tick.plan.up > 0 && opened === 0 ? 'hand-pool.scale-refused' : 'hand-pool.tick', { stage, up: tick.plan.up, opened, close: tick.plan.close.length, why: tick.plan.why, blocked: tick.plan.blocked ?? null, actions });
  }
  return { outcome: wrote ? 'ok' : 'fail', stage, up: tick.plan.up, close: tick.plan.close.length, blocked: tick.plan.blocked ?? null, anomalies: tick.usage.anomalies.length, actions };
}

if (import.meta.main) {
  handPoolTick(stageOf()).then((r) => console.log(JSON.stringify(r)), (e) => { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; });
}
