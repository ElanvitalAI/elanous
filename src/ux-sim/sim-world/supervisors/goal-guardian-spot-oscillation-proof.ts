import { AssertionError, deepEqual, equal } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeLaunch, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { publishPregates } from '../../../resource-opt/pregate-reservations.js';
import { runStewardPregateSweep } from '../../../resource-opt/steward-pregate-sweep.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-SPOT-OSCILLATION-PROOF',
  title: 'Warm for 43 upcoming pregates and release idle capacity in steps',
  async run(ctx) {
    let queued = 0;
    const w = spotWorld(ctx.universeRoot, { now: new Date('2026-12-18T22:14:00+09:00'), gateMinutes: 5, firstTries: 14,
      deskRows: () => queued === 1 ? [{
        v: 1, id: 'surplus', type: 'request', kind: 'scale-down', lane: 'pregate', slots: 1,
        at: '2026-12-18T23:15:00+09:00', by: 'desk', why: 'surplus room',
        reason: { queued, room: 16, needSlots: -21, running: 0, oldestAgeMin: 0, estMin: 5, targetMin: 10 },
        ttlMin: 5, expiresAt: '2026-12-18T23:20:00+09:00',
      }] : [],
      stageSlots: (): StageSlots => queued === 1
        ? { stages: { pregate: { queueDepth: queued, localRoom: 16 } } }
        : queued ? { stages: { test: { localUnknown: true }, pregate: { queueDepth: queued } } } : null });
    try {
      w.setPressure(false);
      const dir = join(w.root, 'spot-workers');
      mkdirSync(dir, { recursive: true });
      const heads = Array.from({ length: 43 }, (_, i) => ({ pr: i + 1, head: (i + 1).toString(16).padStart(40, '0') }));
      const tick = async (minutes: number) => {
        w.tick(minutes);
        await w.walk('guardian-spot-workers');
        return Object.keys(w.registry).length;
      };
      const reserved = () => JSON.parse(readFileSync(join(dir, 'facts.json'), 'utf8')).demand?.reservedWorkers;
      const sweep = (maxNew: number, due?: Date, refuseFirst = false) => runStewardPregateSweep({
        prs: heads.map(h => ({ number: h.pr, headSha: h.head, branch: 'op/test', isDraft: false, title: '' })),
        knownSeats: new Set(), greenLanes: [], maxNew,
        desk: () => {
          if (refuseFirst) { refuseFirst = false; throw Error('desk refused'); }
          return { key: 'submitted', status: 'queued', reused: false, requeued: false };
        },
        reserve: rows => publishPregates(w.root, due ? [...rows, ...rows] : rows, due ?? w.now, due ? 'scheduled' : 'deferred'),
      });
      const mixed = sweep(1, undefined, true);
      deepEqual([mixed.failed.length, mixed.submitted.length, mixed.deferred], [1, 1, 41]);
      const deferred = JSON.parse(readFileSync(join(dir, 'pregate-deferred.json'), 'utf8'));
      deepEqual(deferred.heads, [heads[0], ...heads.slice(2)], 'reserve failed and deferred heads only');
      publishPregates(w.root, [heads[0]!, { pr: 2, head: 'bad' }, { pr: 0, head: heads[1]!.head }], w.now, 'deferred');
      await nodeFacts(w.deps());
      deepEqual((existsSync(join(dir, 'events.jsonl')) ? w.events() : []).filter(e => e.kind === 'reservation-unread').map(e => e.unread), [['pregate-deferred']]);
      equal(reserved(), 1, 'keep valid siblings');
      sweep(43);
      equal(sweep(0, new Date('2026-12-18T22:30:00+09:00')).submitted.length, 0);
      equal(await tick(0), 0, 'outside lead window');
      w.tick(1);
      const capped = w.deps();
      capped.policy.budget.stageDailyCapUsd = 0.01;
      await nodeFacts(capped);
      equal(reserved(), 8);
      equal((await nodeLaunch(capped)).outcome, 'none', 'daily cap without stage slots');
      equal(w.calls.some(c => c.startsWith('launch:')), false);
      equal(w.events().some(e => e.kind === 'offer-skip' && String(e.why).startsWith('stage daily budget cap')), true);
      queued = 3;
      equal(await tick(0), 8, 'unknown test room must not block the full pregate warm wave');
      equal(reserved(), 8, '43 unique heads at five minutes each, ten-minute target and three slots per worker');
      const demand = JSON.parse(readFileSync(join(dir, 'facts.json'), 'utf8')).demand;
      equal(demand.extra, 8, 'share the pregate forecast with queued work');
      deepEqual([demand.plan[0].stage, demand.plan[0].forecast], ['pregate', 22]);
      queued = 0;
      equal(await tick(10), 8, 'fill only the remaining slot');
      equal(await tick(5), 8, 'same publication cannot ratchet the target up');
      equal(await tick(10), 8, 'idle grace');
      equal(reserved(), undefined, 'expired publication');
      equal(sweep(1).deferred, 42);
      await tick(1);
      equal(reserved(), 7, 'live sweep publishes only deferred heads');
      sweep(43);
      equal(await tick(1), 8);
      equal(reserved(), undefined, 'empty sweep clears the snapshot');
      equal(await tick(17), 8, '22:59 join grace protects workers even after the idle threshold');
      queued = 1;
      equal(await tick(16), 5, '23:15 drained queue releases only one idle step');
      queued = 0;
      equal(await tick(10), 2);
      equal(await tick(10), 0, 'converge without another launch');
      equal(w.calls.filter(c => c.startsWith('launch:')).length, 8);
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(`Spot-worker assertion failed: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)} (${error.message.split('\n')[0]}).`);
      throw error;
    } finally { w.restoreEnv(); }
  },
}];
