// HAND-POOL-LEDGER-SCALE — the hand-pool graph node (graphs/triggers/hand-pool.yaml · recipe hand-pool-tick). One tick:
// measure (usage ⊕ KPIs ⊕ anomalies ⊕ plan) → live stage: apply through the burst seat door · any other stage (shadow · a
// manual run): plan only. Always writes the guardian's KPI snapshot ({stateRoot}/loop-agents/guardian/hand-pool.json = the
// trigger's goal) and prints one outcome JSON line for the graph runner.
import { existsSync, readFileSync } from 'node:fs';
import { debug } from '../../debug/log.js';
import { applyHandPoolPlan } from './apply.js';
import { liveHandPoolDoors, measureHandPool, recordImplStageSignal, writeHandPoolSnapshot } from './live.js';
import { startedHere } from '../../version/node-script.js';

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
  // HANDS-POOL-DYNAMIC (대표 12-03 17:5x): GUARDIAN recomputes the live active pool from live facts (subscription headroom ⊕ live hand
  // panes) and persists it under the state root — DSP gates by it · a rail/install never resets it. Live stage writes; others plan.
  const { refreshActivePool } = await import('../resource-facts/active-pool-dynamic.js');
  const pool = refreshActivePool({ liveHands: tick.usage.waiting.idle + tick.usage.waiting.working, write: stage === 'live' });
  debug.log('hand-pool', 'hand-pool.active-pool', { stage, line: pool.line, why: pool.record?.why ?? null });
  // HAND-POOL-DOOR-OBSERVED — the decision and what the door did are in `eln logs` (11-30 05:3x: 6 h of «늘림 0/4» lived
  // only in hand-pool.json — `eln logs --grep hand-pool` showed nothing). One line per tick that decided or did something.
  if (tick.plan.up > 0 || tick.plan.close.length || actions.length) {
    const opened = actions.filter((a) => /^늘림 \S+ \(/.test(a)).length; // apply.ts: `늘림 <seat> (<pane>)` = one opened hand
    debug.log('hand-pool', tick.plan.up > 0 && opened === 0 ? 'hand-pool.scale-refused' : 'hand-pool.tick', { stage, up: tick.plan.up, opened, close: tick.plan.close.length, why: tick.plan.why, blocked: tick.plan.blocked ?? null, actions });
  }
  return { outcome: wrote ? 'ok' : 'fail', stage, up: tick.plan.up, close: tick.plan.close.length, blocked: tick.plan.blocked ?? null, anomalies: tick.usage.anomalies.length, actions, activePool: pool.line };
}

// Only the graph clock runs fallback. DSP's own scale calls must never recurse into assignment.
export async function handPoolGraphTick(stage: string, world?: import('./idle-reflex.js').ReflexWorld, scale = handPoolTick) {
  if (stage !== 'live') return scale(stage);
  // Scale and dispatch have independent failure paths. Wait for both before the graph runner exits.
  const [result, reflex] = await Promise.allSettled([scale(stage), import('./idle-reflex.js').then(m => m.idleHandReflex(world))]);
  if (result.status === 'rejected') throw result.reason;
  if (reflex.status === 'rejected') throw reflex.reason;
  return { ...result.value, reflex: reflex.value };
}

if (startedHere(import.meta)) {
  handPoolGraphTick(stageOf()).then((r) => console.log(JSON.stringify(r)), (e) => { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; });
}
