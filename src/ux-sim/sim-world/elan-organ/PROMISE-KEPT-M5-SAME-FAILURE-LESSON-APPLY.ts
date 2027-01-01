// PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY — The code does what M5-SAME-FAILURE-LESSON-APPLY promised.
// Sends the case through the shipped entries, faking only the disk device, the organ hosts and the
// member bodies; never the answer. No old check line or input of the wrapped scenes is changed here.
// C1: same failure injected 2 -> the first failure's postmortem grade (owner-confirm) is persisted and
//     applied, the second treatment is refused (memory-not-auto), repeat failures 0
//     (ops scene: runQueueImmunePatrol + convergeEvents/gradeTreatmentRows + runResidentPulse).
// E1: with no lesson from the first postmortem the second run is never recorded as avoided (the
//     no-lesson control still fails); losing a host re-elects the captain, a spot preemption borrows
//     another body on the survivor host, the same failure twice escalates to one lesson
//     (elan-organ scene: driveLiveOrgan/organTick, captain re-election, replacement body, unit.blocked).
// U1: two injections of the same failure -> the first postmortem's lesson is used on the next run and
//     the failure does not happen a second time.
import { equal } from 'node:assert/strict';
import { simWorldScenarios as organScenes } from './promise-kept-m5-captain-fanout-smart-router.js';
import { simWorldScenarios as opsScenes } from '../ops/m5-same-failure-lesson-apply.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-M5-SAME-FAILURE-LESSON-APPLY',
  title: 'The code does what M5-SAME-FAILURE-LESSON-APPLY promised',
  async run(ctx) {
    const immune = opsScenes.find(row => row.id === 'M5-SAME-FAILURE-LESSON-APPLY');
    if (!immune) throw new Error('PRODUCT: shipped immune same-failure lesson scene is missing');
    const immuneResult = await immune.run(ctx);
    equal(immuneResult.ok, true,
      `PRODUCT: C1/U1 expected the shipped immune flow to apply the first postmortem lesson and avoid the second failure, observed ${JSON.stringify(immuneResult)}`);

    const organ = organScenes.find(row => row.id === 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER');
    if (!organ) throw new Error('PRODUCT: shipped organ host-loss and spot-preemption scene is missing');
    const organResult = await organ.run(ctx);
    equal(organResult.ok, true,
      `PRODUCT: E1 expected the shipped organ recovery (captain re-election on host loss, another body after spot eviction) to hold, observed ${JSON.stringify(organResult)}`);

    ctx.recorder.event('immune.same-failure-lesson-apply', {
      entry: 'runQueueImmunePatrol + gradeTreatmentRows + runResidentPulse + driveLiveOrgan/organTick',
      result: 'two-injections-one-failure-zero-repeats-no-lesson-control-fails-captain-and-body-recover',
    });
    return { ok: true };
  },
}];
