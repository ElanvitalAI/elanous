import { join } from 'node:path';
import { appendLedger, type RefusalClass } from '../../../land-graph/land-graph.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { landRepairPlan, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { landStackRebindLever, liveOrderPinPorts, liveStackRebindPorts, trainSelfLevers } from '../../../kit/elan-organ/self-levers-train.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-17T06:30:00Z');
const repeated: RefusalClass[] = Array(5).fill('review-required');
const ranked: RefusalClass[] = [...repeated, 'tsc', 'no-receipt', 'stale-head', 'tsc', 'pregate-red',
  'no-receipt', 'tsc', 'stale-head', 'no-receipt', 'tsc'];

function tick(stateRoot: string, reasons: RefusalClass[]) {
  const prs = () => [1, 2].map(number => ({ number, head: 'h' + number, base: 'main', state: 'OPEN' as const,
    draft: false, title: 'Change ' + number, files: ['src/shared.ts'], labels: [] }));
  reasons.forEach((cls, i) => appendLedger(stateRoot, { mode: 'live', event: 'refused', cls,
    pr: 1, head: 'h1', at: new Date(now.getTime() - (i + 1) * 60_000).toISOString() }));
  // No refusals, same breach. Two slot takes let the manager reorder the lane locally.
  if (!reasons.length) for (const at of ['2026-12-17T06:10:00Z', '2026-12-17T06:20:00Z']) {
    appendLedger(stateRoot, { mode: 'live', event: 'landing', pr: 1, head: 'h1', at });
  }
  const repair = liveLandRepairPorts(stateRoot);
  const { classes } = landRepairPlan({ churnClasses: repair.churnClasses, ledger: repair.ledger(),
    repairs: repair.repairRows(), excluded: repair.excluded(), wake: repair.wake() }, now.getTime());
  const prescriptions = () => readRx(rxPath(stateRoot, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))
    .filter(r => r.elan === 'train-manager' && r.kpi === 'lands_per_hour' && r.actor === 'TC');
  const before = prescriptions().length;
  const result = selfBreachTick({ stateRoot, actor: 'TRAIN-MANAGER', now,
    flow: { kpi: 'lands_per_hour', dir: 'at_least', value: 14, target: 30 },
    levers: {
      ...trainSelfLevers({ ...liveOrderPinPorts(stateRoot), prs }, repair),
      'land-stack-rebind': landStackRebindLever({ ...liveStackRebindPorts(stateRoot), prs }),
    },
  });
  return { classes, result, before, rows: prescriptions() };
}

const expectations = [
  { name: 'top-five', reasons: ranked, min: 1, classes: [['review-required', 5], ['tsc', 4], ['no-receipt', 3], ['stale-head', 2], ['pregate-red', 1]] },
  { name: 'same-five', reasons: repeated, min: 1, classes: [['review-required', 5]] },
  { name: 'no-refusals', reasons: [], min: 0, classes: [] },
];
const verdict = (count: number, min: number) => count >= min ? 'pass' : 'fail';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-TRAIN-MANAGER-NO-RX',
  title: 'TRAIN-MANAGER prescribes when landing refusals exhaust local repairs',
  async run(ctx) {
    for (const { name, reasons, min, classes } of expectations) {
      const observed = tick(join(ctx.universeRoot, name), reasons);
      const { result, rows } = observed;
      const actual = verdict(rows.length, min);
      const missing = verdict(observed.before, min);
      ctx.recorder.event('train-manager.prescriptions', { name, min, actual, missing, ...observed });
      if (observed.before !== 0 || verdict(1, min) !== 'pass' || result.breached !== true || result.incident || JSON.stringify(observed.classes) !== JSON.stringify(classes)
        || actual !== 'pass' || missing !== (name === 'no-refusals' ? 'pass' : 'fail')
        || (name === 'no-refusals' && (rows.length !== 0 || result.pulled[0]?.lever !== 'land-order-pin'))
        || (name === 'same-five' && rows.length !== 1)
        || (name !== 'no-refusals' && !rows.some(r => r.door.includes('review-required 5')))) {
        return { ok: false, diff: JSON.stringify({ name, min, actual, missing, ...observed }) };
      }
    }
    return { ok: true };
  },
}];
