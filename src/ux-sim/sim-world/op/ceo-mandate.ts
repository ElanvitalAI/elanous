// OP-ELAN-THINK-LAYER scene: the mandate's six powers each run through the CEO tick (src/kit/op-mandate) — a power with a door acts
// through it; a power whose door is missing files a missing-organ cell instead (never a pretend act). Literal expectations.
import type { SimWorldScenario } from '../types.js';
import { runWorld, type Fault } from './ceo-world.js';

const CASES: readonly { power: string; fault: Fault; door: string; owner: string; missingOrgan?: string }[] = [
  { power: 'reports', fault: { kind: 'elan-silent', address: 'GATE-DESK', clearedBy: 'COS' }, door: 'report-request', owner: 'COS' },
  { power: 'org', fault: { kind: 'pattern', pattern: 'elan-zombie', clearedBy: 'RUN-DOCTOR' }, door: 'order', owner: 'RUN-DOCTOR', missingOrgan: 'org-change-ledger' },
  // OP-ELAN-DECIDES-FIRST: the KPI door is live — OP's own decision step (kit/op-decide · eln phase set · 대표 target in force = critical)
  { power: 'kpi', fault: { kind: 'pattern', pattern: 'target-copy-drift', clearedBy: 'OP' }, door: 'decide', owner: 'OP' },
  { power: 'signals', fault: { kind: 'pattern', pattern: 'ownerless-signal', clearedBy: 'COS' }, door: 'missing-organ-cell', owner: 'COS', missingOrgan: 'liaison-pr' },
  { power: 'orders', fault: { kind: 'stage', stage: 'land', kpi: 'lands_per_hour', target: 50, clearedBy: 'TRAIN-MANAGER' }, door: 'order', owner: 'TRAIN-MANAGER' },
  { power: 'limit', fault: { kind: 'budget', clearedBy: 'CROWN' }, door: 'crown-card', owner: 'CROWN' },
];

export function mandateFailures(): string[] {
  const f: string[] = [];
  for (const c of CASES) {
    const { rows } = runWorld([[c.fault]], 1);
    const r = rows[0]!;
    if (!r.accountable.startsWith('A = CEO 가 정한 큰 목표')) f.push(`${c.power}: accountable line`);
    if (r.heal?.power !== c.power || r.heal.door !== c.door || r.heal.owner !== c.owner || (!r.heal.argv.length && c.door !== 'decide')) f.push(`${c.power}: heal ${JSON.stringify(r.heal && { p: r.heal.power, d: r.heal.door, o: r.heal.owner })}`);
    if (c.missingOrgan && !r.missingOrgans.some(m => m.door === c.missingOrgan)) f.push(`${c.power}: missing organ ${c.missingOrgan} not filed`);
    if (c.power !== 'limit' && r.heal?.argv.includes('CROWN')) f.push(`${c.power}: reversible act went to the crown`);
  }
  return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ceo-mandate',
  title: 'Each of the six mandate powers runs through its door or files a missing organ',
  async run() { const f = mandateFailures(); return f.length ? { ok: false, diff: f.join(', ') } : { ok: true }; },
}];
