// Revival chain (direction 12-09 09:5x · shared scene id with the chaos legion's «monkey of monkeys» / Chaos Kong):
// R1 the HQ nexus (the only thing alive) sees OP's tick stale → restarts OP through its door · R2 OP's first tick = a roll call ·
// R3 the dead revived in order — guardian (body ⊕ brain supply) → COS (demand) → run doctor → the rest · R4 the next tick verifies
// (fresh ticks · lands/h back at target). Partial wipeouts too, and a body that will not come back climbs to the Director.
// No human anywhere · MTTR recorded in minutes (one step = one 15-min CEO tick).
import { ceoTick, loadMandate, nexusWatch, type CeoTickRow } from '../../../kit/op-mandate/index.js';
import type { SimWorldScenario } from '../types.js';
import { factsOf, TARGET, type Fault } from './ceo-world.js';

// The roll call follows op-mandate.yaml revival.roll_call (TC absorbed BOTTLENECK-DOCTOR, TC leads 12-21).
const ROLL = ['GUARDIAN', 'COS', 'RUN-DOCTOR', 'TC', 'TRAIN-MANAGER', 'REVIEW-LOOP', 'JUDGE-BUTLER'];

export function revive(down: readonly string[], opDown: boolean, unrevivable: readonly string[] = [], steps = 6) {
  const m = loadMandate();
  const STEP_MIN = m.revival.tick_every_min;
  const faults: Fault[] = down.map(address => ({ kind: 'elan-down', address, clearedBy: 'OP', unrevivable: unrevivable.includes(address) }));
  let opAlive = !opDown;
  let opAge: number | null = opDown ? 120 : 5;
  let restarts = 0;
  const rows: CeoTickRow[] = [];
  const log: string[] = [];
  let recoveredAt: number | null = null;
  for (let k = 0; k < steps; k++) {
    const watch = nexusWatch(opAge, restarts, m);
    if (watch.act === 'restart') { log.push(`nexus:restart:${watch.argv.join(' ')}`); restarts++; opAlive = true; opAge = 0; continue; }
    if (watch.act === 'fallback') { log.push(`nexus:fallback:${watch.to}`); break; }
    if (!opAlive) continue;
    const row = ceoTick({ facts: factsOf(faults), mandate: m, prev: rows, nowMs: Date.parse('2026-12-09T01:00:00Z') + k * STEP_MIN * 60_000, version: '0.4.10' });
    rows.push(row);
    restarts = 0; opAge = 0;
    if (row.heal?.revive) {
      log.push(`revive:${row.heal.revive.map(r => r.address).join('>')}`);
      for (const r of row.heal.revive) { const i = faults.findIndex(f => f.kind === 'elan-down' && f.address === r.address && !f.unrevivable); if (i >= 0) faults.splice(i, 1); }
    } else if (row.heal) log.push(`order:${row.heal.symptom}:${row.heal.owner}`);
    const facts = factsOf(faults);
    if (recoveredAt === null && !faults.length && facts.kpis.find(x => x.name === 'lands_per_hour')?.value === TARGET.lands_per_hour) recoveredAt = k + 1;
  }
  return { rows, log, left: faults.map(f => (f.kind === 'elan-down' ? f.address : f.kind)), mttrMin: recoveredAt === null ? null : recoveredAt * STEP_MIN };
}

export function revivalFailures(): string[] {
  const f: string[] = [];
  // wipeout: only the nexus lives
  const w = revive(ROLL, true);
  if (w.log[0] !== 'nexus:restart:loop trigger tick --only op-ceo-tick') f.push(`wipeout R1 ${w.log[0]}`);
  if (w.log[1] !== `revive:${ROLL.join('>')}`) f.push(`wipeout R3 order ${w.log[1]}`);
  if (w.left.length || w.mttrMin !== 30) f.push(`wipeout not recovered ${JSON.stringify({ left: w.left, mttr: w.mttrMin })}`);
  if (!w.rows[1]?.verify?.cleared || w.rows.slice(1).some(r => r.heal)) f.push('wipeout R4 verify');
  // partial: guardian only · COS only · both (OP alive — no nexus act)
  for (const [name, down, want] of [['guardian', ['GUARDIAN'], 'revive:GUARDIAN'], ['cos', ['COS'], 'revive:COS'], ['both', ['COS', 'GUARDIAN'], 'revive:GUARDIAN>COS']] as const) {
    const p = revive(down, false);
    if (p.log[0] !== want || p.left.length || p.mttrMin !== 15) f.push(`${name}: ${JSON.stringify({ log: p.log, left: p.left, mttr: p.mttrMin })}`);
    if (p.log.some(l => l.startsWith('nexus:'))) f.push(`${name}: the nexus acted while OP was alive`);
  }
  // a guardian body that will not come back: the revival chain first (agent tick → the trigger's own registry pass), then the run
  // doctor (stuck run · lock · host/brain swap), then the Director — never a mail as the first act, never a human
  const u = revive(['GUARDIAN'], false, ['GUARDIAN'], 4);
  if (u.log.join(' | ') !== 'revive:GUARDIAN | revive:GUARDIAN | order:elans-down:RUN-DOCTOR | order:elans-down:OP-DECIDE') f.push(`unrevivable ${u.log.join(' | ')}`);
  if (u.rows[1]?.heal?.argv.join(' ') !== 'loop trigger tick --only guardian') f.push(`unrevivable 2nd door ${u.rows[1]?.heal?.argv.join(' ')}`);
  for (const r of [w, u]) if (r.rows.some(x => x.heal?.owner === 'CROWN')) f.push('a human was asked');
  // the nexus itself gives up only after its attempts: OP never comes back → fallback to the Director
  const m = loadMandate();
  if (nexusWatch(120, m.revival.nexus_attempts, m).to !== 'OP') f.push('nexus fallback');
  return f;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'chaos-kong-revival',
  title: 'Chaos Kong: only the nexus lives — it revives OP, OP revives the guardian, COS and the rest in order, lands/h recovers',
  async run() { const f = revivalFailures(); return f.length ? { ok: false, diff: f.join(', ') } : { ok: true }; },
}];
