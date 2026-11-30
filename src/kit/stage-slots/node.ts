// STAGE-SLOTS-BY-PRESSURE — the stage-slots graph node (graphs/triggers/stage-slots.yaml · recipe stage-slots-tick). One tick:
// measure (land cap ⊕ remote lane ⊕ KPI) → write the guardian's snapshot ({stateRoot}/loop-agents/guardian/stage-slots.json =
// the trigger's goal · the land graph reads it as its slot count and ratchet host order) → live stage: one incident per
// dropped lane host ⊕ one incident per silent stage (STAGE-SLOTS-AUTO). Any other stage (a manual run): the snapshot only. Prints one outcome JSON line for the graph runner.
import { existsSync, readFileSync } from 'node:fs';
import { measureStageSlots, raiseLaneIncidents, raiseSilenceIncidents, recordAllocatorSignals, writeStageSlotsSnapshot } from './live.js';

function stageOf(): string {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!p || !existsSync(p)) return 'manual';
    const ctx = JSON.parse(readFileSync(p, 'utf8')) as { input?: { stage?: string } };
    return ctx.input?.stage ?? 'manual';
  } catch { return 'manual'; }
}

export function stageSlotsNodeTick(stage: string): Record<string, unknown> {
  // Live: the allocator's own rows first (a carried land row while the land tick is busy · the review row it measures itself).
  const signals = stage === 'live' ? recordAllocatorSignals() : [];
  const m = measureStageSlots();
  const actions = stage === 'live' ? [...signals, ...raiseLaneIncidents(m), ...raiseSilenceIncidents(m.snapshot)] : [];
  const wrote = writeStageSlotsSnapshot({ ...m.snapshot, stage, actions });
  const land = m.snapshot.stages.land as { cap?: number; blocked?: string | null } | undefined;
  const review = m.snapshot.stages.review as { cap?: number; blocked?: string | null } | undefined;
  return { outcome: wrote ? 'ok' : 'fail', stage, line: m.snapshot.line, landCap: land?.cap ?? null, blocked: land?.blocked ?? null, reviewCap: review?.cap ?? null, reviewBlocked: review?.blocked ?? null, open: m.open, dropped: m.dropped.length, actions };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(stageSlotsNodeTick(stageOf()))); }
  catch (e) { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
}
