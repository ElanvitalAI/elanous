// The 12-08~09 night as one cascade (reviewer absent → pregate cap 1 → train stall → supply exhausted → dev-bump failed), all broken
// at once: the OP CEO tick orders the front-most broken stage's owner each tick, verifies it next tick, and lands/h recovers. No human.
import type { SimWorldScenario } from '../types.js';
import { runWorld, TARGET } from './ceo-world.js';

export function chainFailures(): string[] {
  const f: string[] = [];
  const { rows, left, last } = runWorld([[
    { kind: 'stage', stage: 'review', kpi: 'review_done_per_hour', target: 20, clearedBy: 'REVIEW-LOOP' },
    { kind: 'stage', stage: 'pregate', kpi: 'pregate_green_per_hour', target: 20, clearedBy: 'GATE-DESK' },
    { kind: 'stage', stage: 'land', kpi: 'lands_per_hour', target: 50, clearedBy: 'TRAIN-MANAGER' },
    { kind: 'stage', stage: 'supply', kpi: 'ready_to_claim', target: 30, clearedBy: 'DSP' },
    { kind: 'stage', stage: 'release', kpi: 'dev_bump_after_release', target: 1, clearedBy: 'RELEASE-ROCKET' },
  ]], 6);
  const owners = rows.slice(0, 5).map(r => r.heal?.owner ?? '-');
  if (JSON.stringify(owners) !== JSON.stringify(['REVIEW-LOOP', 'GATE-DESK', 'TRAIN-MANAGER', 'DSP', 'RELEASE-ROCKET'])) f.push(`order owners ${owners.join('→')}`);
  if (!rows.slice(1, 6).every(r => r.verify?.cleared)) f.push(`verify ${rows.map(r => r.verify?.cleared).join(',')}`);
  if (left.length) f.push(`faults left ${left.length}`);
  if (last.kpis.find(k => k.name === 'lands_per_hour')?.value !== TARGET.lands_per_hour) f.push('lands/h did not recover');
  if (rows.some(r => r.heal?.owner === 'CROWN')) f.push('a human was asked');
  if (rows[5]?.heal) f.push('acted on a healthy federation');
  return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'federation-chain',
  title: 'The night cascade: OP orders the front-most broken stage each tick and lands/h recovers without a human',
  async run() { const f = chainFailures(); return f.length ? { ok: false, diff: f.join(', ') } : { ok: true }; },
}];
