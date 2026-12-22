// GOAL-M5-DSP-RX-TO-ELAN-RENT-PROOF (OP 12-22 · cell M5-DSP-RX-TO-ELAN-RENT) — DSP «implement / repair» prescriptions on organ
// Rx ledgers route directly into the Elan body-lease door (kit/elan-implement): 1 prescription → 1 body lease. No shadow mode.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type ElanImplementPolicy, type Lease, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-22T02:00:00Z');
const H0 = 'a'.repeat(40); const H1 = 'b'.repeat(40);
interface Run { bad: string[]; starts: string[]; ledger: Record<string, unknown>[]; tcStatus: ReadonlyMap<string, string> }

async function scene(root: string, policy: ElanImplementPolicy): Promise<Run> {
  let now = T0;
  const due = new Date(T0 + 60 * 60_000).toISOString();
  const t0Iso = new Date(T0).toISOString();
  const lp = loadElanLedgerPolicy();
  const tcFile = rxPath(root, 'organ', { organ: 'tc' }, lp);
  const mk = (id: string, elan: string, door: string, symptom: string, kpi = 'oldest_cell_wait_min', verify = 'oldest_cell_wait_min <= 60') =>
    rxRow({ id, elan, kpi, symptom, actor: 'DSP', door, due, verify }, new Date(T0), lp);
  appendRx(tcFile, [
    mk(`tc:FEAT-901@9.9.9@${t0Iso}`, 'TC', 'eln work next --seat TC', 'front red implement cell waiting'),
    mk(`tc:LAND-REPAIR-48902@9.9.9@${t0Iso}`, 'TC', 'repair', 'repair PR #48902'),
    mk(`tc:FEAT-OLD@0.0.1@${t0Iso}`, 'TC', 'implement', 'wrong board cell'),
    mk(`tc:FEAT-HELD@9.9.9@${t0Iso}`, 'TC', 'implement', 'already held cell'),
    mk(`tc:stage-jam:hands:hands-idle-with-work@${t0Iso}`, 'TC', 'dsp-reassign', 'stage jam stays with rx-sub-hook', 'idle_with_work', 'idle_with_work <= 0'),
  ]);
  appendRx(rxPath(root, 'organ', { organ: 'ux' }, lp), [mk(`ux:FEAT-901@9.9.9@${t0Iso}`, 'UX', 'implement', 'duplicate cell on second organ')]);

  // Cells are fresh (2m < unpulled_min), proving lease comes from the prescription rather than unpulled age.
  const freshAt = new Date(T0 - 2 * 60_000).toISOString();
  const cells = new Map<string, CellView>([
    ['FEAT-901', { id: 'FEAT-901', status: 'yellow', updatedAt: freshAt }],
    ['LAND-REPAIR-48902', { id: 'LAND-REPAIR-48902', status: 'yellow', updatedAt: freshAt }],
    ['FEAT-HELD', { id: 'FEAT-HELD', status: 'yellow', owner: 'seat-busy', updatedAt: freshAt }],
  ]);
  const prs = new Map<number, PrView>([[48902, { number: 48902, head: H0, branch: 'fix/48902', title: 'Repair fixture 48902' }]]);
  const runState = new Map<string, 'working' | 'ended'>();
  const starts: string[] = [];
  let tick = 0;
  const makeDoor = (kind: 'main-thread' | 'harness-child' | 'subagent'): BodyDoorPort => ({
    async start(t) {
      starts.push(`${kind}:${t.cell}:${t.kind ?? '?'}`);
      const run = `${kind}-${t.cell}-${tick}`; runState.set(run, 'working');
      if (kind === 'main-thread') { cells.set(t.cell, { ...cells.get(t.cell)!, owner: 'seat-rented' }); return { run, holder: 'seat-rented' }; }
      return { run };
    },
    async observe(l: Lease) { return { state: runState.get(l.run) ?? 'ended' }; },
    async stop(l: Lease) { runState.set(l.run, 'ended'); },
  });
  const world: ElanImplementWorld = {
    now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [...cells.values()] }), openPrs: () => new Map(prs),
    commitsSince: (_pr, start, head) => (start === H0 && head === H1 ? 1 : 0),
    weights: () => Object.fromEntries(policy.brainDoors.map((b, i) => [b, i === 0 ? 10 : 1])),
    doors: { 'main-thread': makeDoor('main-thread'), 'harness-child': makeDoor('harness-child'), subagent: makeDoor('subagent') },
  };
  const bad: string[] = [];
  const step = async (mins: number, before?: () => void) => {
    now += mins * 60_000; tick++; before?.();
    const r = await runElanImplementTick(root, 'DSP', world, policy);
    if (r.status === 'failed' || r.status === 'unmeasured') bad.push(`tick ${tick}: ${r.status} ${r.lines.join(' / ')}`);
  };
  await step(0);
  await step(5, () => {
    prs.set(48901, { number: 48901, head: H1, branch: 'op/feat-901', title: '[OP] Implement feature (FEAT-901)' });
    for (const [k] of runState) if (k.includes('FEAT-901')) runState.set(k, 'ended');
  });
  let ledger: Record<string, unknown>[] = [];
  try { ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); } catch { ledger = []; }
  return { bad, starts, ledger, tcStatus: new Map(readRx(tcFile).map(r => [r.id, r.status] as const)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-DSP-RX-TO-ELAN-RENT-PROOF',
  title: 'DSP implement/repair prescriptions enter the Elan body lease door (1 Rx -> 1 lease)',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const shipped = loadElanImplementPolicy();
    const live = await scene(join(ctx.universeRoot, 'live'), shipped);
    const red = await scene(join(ctx.universeRoot, 'red'), { ...shipped, rx: { ...shipped.rx, kinds: [] } });
    ctx.recorder?.event('dsp-rx-to-elan-rent', { live: { starts: live.starts, ledger: live.ledger.length }, red: { starts: red.starts } });
    const t0Iso = new Date(T0).toISOString();
    const implId = `tc:FEAT-901@9.9.9@${t0Iso}`; const repairId = `tc:LAND-REPAIR-48902@9.9.9@${t0Iso}`;
    const jamId = `tc:stage-jam:hands:hands-idle-with-work@${t0Iso}`;
    const want = [
      ['core: implement Rx leases harness-child once', live.starts.filter(s => s.includes('FEAT-901')).length === 1 && live.starts.includes('harness-child:FEAT-901:implement')],
      ['core: fresh repair Rx leases main-thread once', live.starts.filter(s => s.includes('LAND-REPAIR-48902')).length === 1 && live.starts.includes('main-thread:LAND-REPAIR-48902:repair')],
      ['core: ledger carries rx ids and harvests opened PR', live.ledger.some(r => r.do === 'lease' && r.cell === 'FEAT-901' && r.rx === implId && r.kind === 'implement')
        && live.ledger.some(r => r.do === 'lease' && r.cell === 'LAND-REPAIR-48902' && r.rx === repairId && r.kind === 'repair')
        && live.ledger.some(r => r.do === 'harvest' && r.cell === 'FEAT-901' && r.commits === 1 && r.rx === implId)],
      ['core: leased prescriptions transition open -> done', live.tcStatus.get(implId) === 'done' && live.tcStatus.get(repairId) === 'done'],
      ['edge: wrong board, held cell and stage-jam rows stay unleased', !live.starts.some(s => s.includes('FEAT-OLD') || s.includes('FEAT-HELD')) && live.tcStatus.get(jamId) === 'open'],
      ['every tick ran cleanly', !live.bad.length && !red.bad.length],
      ['E1 RED: disabling rx routing leaves 0 leases and open prescriptions', red.starts.length === 0 && red.tcStatus.get(implId) === 'open' && red.tcStatus.get(repairId) === 'open'],
    ] as const;
    const failed = want.filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? simWorldFailure(`failed: ${failed.join(' | ')}\nlive=${JSON.stringify({ starts: live.starts, bad: live.bad })}\nred=${JSON.stringify({ starts: red.starts })}`) : { ok: true };
  },
}];
