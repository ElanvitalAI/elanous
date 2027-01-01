import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as fleetJudgeScenarios } from '../fleet/judge-via-fleet-body.js';
import type { SimWorldScenario } from '../types.js';

// LAND-REPAIR-64800 proves PR #64800's target scene (fleet/JUDGE-VIA-FLEET-BODY)
// runs cleanly against main's current gate-desk admission policy and judge-butler.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64800-PROOF',
  title: 'Judge fleet body dispatch, recovery, and forecast work with main admission policy',
  async run(ctx) {
    const subRoot = join(ctx.universeRoot, 'judge-via-fleet-body');
    mkdirSync(subRoot, { recursive: true });
    const events: Array<{ type: string; data?: Readonly<Record<string, unknown>> }> = [];
    const outcome = await fleetJudgeScenarios[0]!.run({
      ...ctx,
      world: 'fleet',
      scenarioId: 'JUDGE-VIA-FLEET-BODY',
      universeRoot: subRoot,
      recorder: {
        ...ctx.recorder,
        event(type: string, data?: Readonly<Record<string, unknown>>) {
          events.push({ type, data });
          ctx.recorder.event(type, data);
        },
      },
    });
    if (!outcome.ok) return outcome;
    const kinds = loadJobKinds();
    const laneCap = kinds.desk.admission?.laneCap ?? 0;
    const eventTypes = events.map(e => e.type);
    const hasAllEvents = eventTypes.includes('judge.recovery')
      && eventTypes.includes('judge.forecast')
      && eventTypes.includes('judge.concurrency');
    const concurrencyEvent = events.find(e => e.type === 'judge.concurrency')?.data as { running?: number } | undefined;
    const ok = hasAllEvents
      && laneCap > 0
      && typeof concurrencyEvent?.running === 'number'
      && concurrencyEvent.running <= laneCap;
    ctx.recorder.event('land-repair.64800', { laneCap, eventTypes, running: concurrencyEvent?.running });
    return ok
      ? { ok: true }
      : { ok: false, reason: 'judge-via-fleet-body events or laneCap invariant failed', diff: JSON.stringify({ laneCap, eventTypes, concurrencyEvent }) };
  },
}];
