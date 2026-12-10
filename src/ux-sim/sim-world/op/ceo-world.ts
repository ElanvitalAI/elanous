// A small federation world for the OP CEO tick scenes (src/kit/op-mandate): faults the scene injects, facts the world shows each
// tick, and the world's response to OP's order — a fault clears only when the order reaches the owner who can clear it. The kit is
// the real entry point; this world is the external boundary (the other Elans), never OP's logic.
import { ceoTick, loadMandate, type CeoFacts, type CeoTickRow } from '../../../kit/op-mandate/index.js';

export const TARGET = { lands_per_hour: 50 };
export type Fault =
  | { kind: 'stage'; stage: string; kpi: string; target: number; clearedBy: string }
  | { kind: 'guardian'; what: 'tick-stopped' | 'brain-exhausted' | 'harmful' | 'ledger-split' | 'no-acts'; clearedBy: string }
  | { kind: 'op-down'; clearedBy: string }
  | { kind: 'hq'; clearedBy: string }
  | { kind: 'pattern'; pattern: 'target-copy-drift' | 'ownerless-signal' | 'elan-zombie'; clearedBy: string }
  | { kind: 'elan-silent'; address: string; clearedBy: string }
  | { kind: 'budget'; clearedBy: string }
  /** an Elan whose body stopped (its tick goes stale) — cleared by a revive act naming it, unless `unrevivable` */
  | { kind: 'elan-down'; address: string; clearedBy: string; unrevivable?: boolean };

export function factsOf(faults: readonly Fault[]): CeoFacts {
  const g = (w: string) => faults.some(f => f.kind === 'guardian' && f.what === w);
  const stageKpis = [
    { name: 'review_done_per_hour', stage: 'review', target: 20 }, { name: 'pregate_green_per_hour', stage: 'pregate', target: 20 },
    { name: 'lands_per_hour', stage: 'land', target: TARGET.lands_per_hour }, { name: 'ready_to_claim', stage: 'supply', target: 30 },
    { name: 'dev_bump_after_release', stage: 'release', target: 1 },
  ];
  const broken = faults.filter((f): f is Extract<Fault, { kind: 'stage' }> => f.kind === 'stage');
  // a stage fault starves every stage after it (the cascade) — the first broken stage reads 0, later ones half
  const order = stageKpis.map(k => k.stage);
  const firstBroken = Math.min(...broken.map(b => order.indexOf(b.stage)), order.length);
  return {
    guardianDiagnosisAgeMin: g('tick-stopped') || faults.some(f => f.kind === 'op-down' || (f.kind === 'elan-down' && f.address === 'GUARDIAN')) ? 95 : 5,
    opThinkAgeMin: faults.some(f => f.kind === 'op-down') ? 90 : 3,
    guardian: { brainExhausted: g('brain-exhausted'), turns: 48, acts: g('no-acts') ? 2 : 20, harmful: g('harmful') ? { act: 'clamp stage cap to 1 from a stale snapshot', kpi: 'pregate_green_per_hour' } : null, ledgerSplit: g('ledger-split') ? 'host view 58 ghost hosts vs registry 9' : null },
    hq: { loadPerCpu: faults.some(f => f.kind === 'hq') ? 2.1 : 0.4, rebooting: false },
    elans: ['GUARDIAN', 'COS', 'RUN-DOCTOR', 'BOTTLENECK-DOCTOR', 'TRAIN-MANAGER', 'REVIEW-LOOP', 'JUDGE-BUTLER', 'GATE-DESK'].map(address => ({
      address, freshMin: 30,
      tickAgeMin: faults.some(f => (f.kind === 'elan-silent' || f.kind === 'elan-down') && f.address === address) ? 140 : 4,
    })),
    kpis: stageKpis.map((k, n) => ({ ...k, value: broken.some(b => b.stage === k.stage) ? 0 : n > firstBroken || faults.some(f => f.kind === 'elan-down') ? Math.floor(k.target / 2) : k.target })),
    patterns: faults.flatMap(f => (f.kind === 'pattern' ? [{ kind: f.pattern, key: f.pattern }] : [])),
    budgetOverrun: faults.some(f => f.kind === 'budget') ? 'spot spend 140% of the month budget' : null,
  };
}

/** Run ticks: each tick OP orders once; the world clears the first fault whose owner got the order. `inject[k]` adds faults at tick k. */
export function runWorld(inject: readonly (readonly Fault[])[], ticks: number) {
  const mandate = loadMandate();
  const faults: Fault[] = [];
  const rows: CeoTickRow[] = [];
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  for (let k = 0; k < ticks; k++) {
    faults.push(...(inject[k] ?? []));
    const row = ceoTick({ facts: factsOf(faults), mandate, prev: rows, nowMs: t0 + k * 30 * 60_000, version: '0.4.10' });
    rows.push(row);
    if (row.heal?.revive) {
      // R3: each revive act clears its Elan (in the order given) unless that body cannot come back
      for (const r of row.heal.revive) {
        const k = faults.findIndex(f => f.kind === 'elan-down' && f.address === r.address && !f.unrevivable);
        if (k >= 0) faults.splice(k, 1);
      }
    } else if (row.heal) {
      const hit = faults.findIndex(f => f.clearedBy === row.heal!.owner && symptomOf(f) === row.heal!.symptom && stageMatches(f, row));
      if (hit >= 0) faults.splice(hit, 1);
    }
  }
  return { rows, left: faults, last: factsOf(faults) };
}

function stageMatches(f: Fault, row: CeoTickRow): boolean {
  if (f.kind !== 'stage') return true;
  return row.deviations[0]?.detail.includes(`(${f.stage})`) ?? false;
}
export function symptomOf(f: Fault): string {
  switch (f.kind) {
    case 'stage': return 'kpi-below-target';
    case 'op-down': return 'op-and-guardian-down';
    case 'hq': return 'hq-overload';
    case 'pattern': return f.pattern;
    case 'elan-silent': return 'elan-report-missing';
    case 'budget': return 'budget-overrun';
    case 'elan-down': return 'elans-down';
    case 'guardian': return { 'tick-stopped': 'guardian-diagnosis-missing', 'brain-exhausted': 'guardian-brain-exhausted', harmful: 'guardian-harmful-act', 'ledger-split': 'guardian-ledger-split', 'no-acts': 'guardian-no-acts' }[f.what];
  }
}
