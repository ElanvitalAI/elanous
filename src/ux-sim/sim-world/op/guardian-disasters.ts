// Guardian disasters D1–D7 (direction 12-09 09:1x): inject → OP detects on its tick → heals through the right owner (climbing the
// ladder when the first owner fails) → recovery verified on the next tick. No human anywhere.
import type { SimWorldScenario } from '../types.js';
import { loadMandate, nexusWatch } from '../../../kit/op-mandate/index.js';
import { factsOf, runWorld, type Fault } from './ceo-world.js';

const D: readonly { id: string; fault: Fault; symptom: string; owners: readonly string[]; standIn?: readonly string[]; door?: string }[] = [
  { id: 'D1', fault: { kind: 'guardian', what: 'tick-stopped', clearedBy: 'RUN-DOCTOR' }, symptom: 'guardian-diagnosis-missing', owners: ['RUN-DOCTOR'], standIn: ['host-quarantine', 'lease'] },
  { id: 'D2', fault: { kind: 'guardian', what: 'brain-exhausted', clearedBy: 'RUN-DOCTOR' }, symptom: 'guardian-brain-exhausted', owners: ['RUN-DOCTOR'] },
  { id: 'D3', fault: { kind: 'guardian', what: 'harmful', clearedBy: 'GUARDIAN' }, symptom: 'guardian-harmful-act', owners: ['GUARDIAN'] },
  { id: 'D4', fault: { kind: 'guardian', what: 'no-acts', clearedBy: 'GUARDIAN' }, symptom: 'guardian-no-acts', owners: ['GUARDIAN'], door: 'missing-organ-cell' },
  { id: 'D5', fault: { kind: 'guardian', what: 'ledger-split', clearedBy: 'GUARDIAN' }, symptom: 'guardian-ledger-split', owners: ['GUARDIAN'] },
  { id: 'D6', fault: { kind: 'op-down', clearedBy: 'CLAUDE-OP' }, symptom: 'op-and-guardian-down', owners: ['RUN-DOCTOR', 'CLAUDE-OP'] },
  { id: 'D7', fault: { kind: 'hq', clearedBy: 'GUARDIAN' }, symptom: 'hq-overload', owners: ['GUARDIAN'] },
];

export function disasterFailures(): string[] {
  const f: string[] = [];
  for (const d of D) {
    const { rows, left } = runWorld([[d.fault]], d.owners.length + 1);
    const got = rows.slice(0, d.owners.length).map(r => `${r.heal?.symptom}:${r.heal?.owner}`);
    if (JSON.stringify(got) !== JSON.stringify(d.owners.map(o => `${d.symptom}:${o}`))) f.push(`${d.id} ${got.join('→')}`);
    if (d.standIn && JSON.stringify(rows[0]?.heal?.standIn) !== JSON.stringify(d.standIn)) f.push(`${d.id} stand-in ${JSON.stringify(rows[0]?.heal?.standIn)}`);
    if (d.door && rows[0]?.heal?.door !== d.door) f.push(`${d.id} door ${rows[0]?.heal?.door}`);
    if (d.owners.length > 1 && !rows[1]?.cognize.l6) f.push(`${d.id} no L6 hypothesis on the repeat`);
    if (left.length || !rows.at(-1)?.verify?.cleared) f.push(`${d.id} not recovered`);
    if (rows.some(r => r.heal?.owner === 'CROWN')) f.push(`${d.id} asked a human`);
  }
  // D6 ⊕ ESCALATION-LADDER-FIELD-FIRST: with OP's own tick stale the HQ nexus restarts OP first (the ladder above starts once OP ticks)
  const d6 = factsOf([{ kind: 'op-down', clearedBy: 'CLAUDE-OP' }]);
  if (nexusWatch(d6.opThinkAgeMin, 0, loadMandate()).act !== 'restart') f.push('D6 the nexus did not revive OP');
  return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'guardian-disasters',
  title: 'Guardian disasters D1–D7: OP detects, heals through the right owner (ladder on failure) and verifies recovery',
  async run() { const f = disasterFailures(); return f.length ? { ok: false, diff: f.join(', ') } : { ok: true }; },
}];
