import { readFileSync } from 'node:fs';
import { liveCyclePorts, loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import { prescribedAction } from '../../../kit/coord-homeostasis/index.js';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { observePath } from '../../../kit/homeostasis/spec.js';
import { kitPorts, prescriptionQueue, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const foldPrescription = { agent: 'dsp', sign: 'responsive', action: 'fold-backlog' };

export function exercisePrescriptions(
  root: string, inputs: readonly Record<string, unknown>[], tickOk = true,
) {
  const queue = prescriptionQueue();
  if (!queue) throw new Error('GUARDIAN prescription queue is missing');
  const source = observePath(queue.file, root, root);
  inputs.forEach((rx, index) => appendJsonl(source, {
    finding: `route-${index}`, kind: 'coord', state: 'open', restorer: 'GUARDIAN',
    deadline: new Date().toISOString(), ...rx,
  }));

  const ticks: string[] = [];
  const cards: string[] = [];
  const tickLine = tickOk ? 'owner tick completed' : 'owner tick failed';
  const run = () => runDutyPlaybook('guardian', 'consume-prescriptions', 'GUARDIAN', false, root, {
    ...kitPorts(root),
    retick: agent => { ticks.push(agent); return { ok: tickOk, line: tickLine }; },
    card: (key, line) => { cards.push(`${key} ${line}`); },
  });
  const first = run();
  run(); // The real queue reader must not deliver the same finding to the door again.
  const receipts = readFileSync(observePath(queue.consumed, root, root), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line) as { executed: boolean; by: string; trail: string[] });
  return { ticks, cards, receipts, failed: first.result?.failed };
}

function mapped(ctx: SimWorldScenarioContext, input: Record<string, unknown>): SimWorldScenarioOutcome {
  const result = exercisePrescriptions(ctx.universeRoot, [input]);
  ctx.recorder.event('guardian:prescription-route', result);
  const receipt = result.receipts[0];
  return result.ticks.length === 1 && result.ticks[0] === 'dsp' && result.cards.length === 0
    && result.receipts.length === 1 && receipt?.executed === true && receipt.by === 'owner-self'
    && receipt.trail.includes('owner tick completed')
    ? { ok: true } : { ok: false, reason: 'owner-self route', diff: JSON.stringify(result) };
}

function edges(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const root = ctx.universeRoot;
  const hasDeputy = liveCyclePorts(root).hasDeputy ?? null;
  const action = prescribedAction('hand-duty-to-deputy', 'brd', loadHomeostasisPolicy(), hasDeputy);
  const result = exercisePrescriptions(root, [
    { agent: 'dsp', sign: 'wake', action: 'wake-with-outcome' },
    { agent: 'brd', sign: 'acting', action },
  ]);
  ctx.recorder.event('guardian:prescription-route-edges', { action, ...result });
  return action === 'restart-tick' && result.ticks.length === 1 && result.ticks[0] === 'brd'
    && result.cards.length === 1 && result.cards[0]?.startsWith('rx-readback:DSP:route-0 ')
    && result.receipts.length === 2 && result.receipts[0]?.executed === false
    && result.receipts[1]?.executed === true && result.receipts[1]?.by === 'GUARDIAN'
    ? { ok: true } : { ok: false, reason: 'unmapped card or no-deputy fallback', diff: JSON.stringify({ action, ...result }) };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'GUARDIAN-UNSUPPORTED-PRESCRIPTION-ROUTE', title: 'Fold-backlog reaches the owner tick and records execution',
    run: async ctx => mapped(ctx, { ...foldPrescription, sign: 'backlog' }) },
  { id: 'GUARDIAN-UNSUPPORTED-PRESCRIPTION-ROUTE-EDGES', title: 'Unmapped prescriptions retain cards and no-deputy prescriptions retain restart-tick',
    run: async ctx => edges(ctx) },
  { id: 'GUARDIAN-UNSUPPORTED-PRESCRIPTION-ROUTE-EVENT', title: 'A DSP responsive fold-backlog event runs one owner tick without a card',
    run: async ctx => mapped(ctx, foldPrescription) },
];
