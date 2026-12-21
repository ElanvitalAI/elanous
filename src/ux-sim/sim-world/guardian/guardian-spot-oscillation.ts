import { AssertionError, deepEqual, equal } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishPregates } from '../../../resource-opt/pregate-reservations.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-SPOT-OSCILLATION',
  title: 'Prewarm for 43 scheduled resubmissions and shrink in steps after the queue drains',
  async run(ctx) {
    let queued = 21;
    const surplus = {
      queued: 1, room: 16, needSlots: -21, running: 0, oldestAgeMin: 0, estMin: 5, targetMin: 10,
    };
    const observedAt = '2026-12-18T23:15:00+09:00';
    const w: ReturnType<typeof spotWorld> = spotWorld(ctx.universeRoot, {
      now: new Date('2026-12-18T20:30:00+09:00'), gateMinutes: 5,
      deskRows: () => w.now.getTime() === Date.parse(observedAt) ? [{
        v: 1, id: 'surplus', type: 'request', kind: 'scale-down', lane: 'pregate', slots: 1,
        at: observedAt, by: 'desk', why: 'surplus room', reason: surplus,
        ttlMin: 5, expiresAt: '2026-12-18T23:20:00+09:00',
      }] : [],
      stageSlots: () => ({ stages: { pregate: { queueDepth: queued, room: 16 } } }),
    });
    try {
      w.setPressure(false);
      const heads = Array.from({ length: 43 }, (_, i) => ({
        pr: i + 1, head: (i + 1).toString(16).padStart(40, '0'),
      }));
      const due = new Date('2026-12-18T22:30:00+09:00');
      publishPregates(w.root, [...heads, ...heads], due, 'scheduled');
      const tick = async (minutes: number, depth: number) => {
        queued = depth;
        w.tick(minutes);
        await w.walk('guardian-spot-workers');
        const { demand } = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8'));
        const live = Object.keys(w.registry).length;
        ctx.recorder.event('spot-demand', { at: w.now.toISOString(), queued, live, demand });
        return [live, demand.reservedWorkers ?? 0, demand.extra];
      };
      deepEqual(await tick(0, 21), [7, 0, 7], '20:30 initial fleet');
      deepEqual(await tick(104, 21), [7, 0, 7], '22:14 outside the lead window');
      deepEqual(await tick(1, 1), [8, 8, 8], '22:15 prewarm despite a single queued item');
      deepEqual(await tick(15, 1), [8, 8, 8], '22:30 duplicate heads and repeat reads add no workers');
      deepEqual(await tick(45, 1), [5, 0, 1], '23:15 expired reservation and surplus room');
      deepEqual(await tick(10, 0), [2, 0, 0], 'release at most three idle workers');
      deepEqual(await tick(10, 0), [0, 0, 0], 'drained');
      equal(w.calls.filter(c => c.startsWith('launch:')).length, 8, 'no replacement churn');
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally { w.restoreEnv(); }
  },
}];
