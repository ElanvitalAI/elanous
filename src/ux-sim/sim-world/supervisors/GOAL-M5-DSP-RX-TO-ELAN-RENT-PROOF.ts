// GOAL-M5-DSP-RX-TO-ELAN-RENT-PROOF (OP 12-22 · cell M5-DSP-RX-TO-ELAN-RENT) — DSP «implement / repair» prescriptions on organ
// Rx ledgers route directly into the Elan body-lease door (kit/elan-implement): 1 prescription → 1 body lease. No shadow mode.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type ElanImplementPolicy, type Lease, type PrView } from '../../../kit/elan-implement/index.js';
import { implementFilePort, implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { appendRx, closeRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { rxFilePort } from '../../../kit/elan-ledger/rx.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-22T02:00:00Z');
const H0 = 'a'.repeat(40); const H1 = 'b'.repeat(40);
interface Run { bad: string[]; starts: string[]; ledger: Record<string, unknown>[]; tcStatus: ReadonlyMap<string, string>; checks: readonly (readonly [string, boolean])[] }

async function scene(root: string, policy: ElanImplementPolicy, faults = false): Promise<Run> {
  let now = T0;
  const due = new Date(T0 + 60 * 60_000).toISOString();
  const t0Iso = new Date(T0).toISOString();
  const lp = loadElanLedgerPolicy();
  const tcFile = rxPath(root, 'organ', { organ: 'tc' }, lp);
  const mk = (id: string, elan: string, door: string, symptom: string, kpi = 'oldest_cell_wait_min', verify = 'oldest_cell_wait_min <= 60') =>
    rxRow({ id, elan, kpi, symptom, actor: 'DSP', door, due, verify, succession: ['TC'] }, new Date(T0), lp);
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
  let boardReadable = true;
  const world: ElanImplementWorld = {
    now: () => new Date(now), board: () => boardReadable ? { version: '9.9.9', cells: [...cells.values()] } : null, openPrs: () => new Map(prs),
    commitsSince: (_pr, start, head) => (start === H0 && head === H1 ? 1 : 0),
    weights: () => Object.fromEntries(policy.brainDoors.map((b, i) => [b, i === 0 ? 10 : 1])),
    doors: { 'main-thread': makeDoor('main-thread'), 'harness-child': makeDoor('harness-child'), subagent: makeDoor('subagent') },
  };
  const bad: string[] = [];
  const checks: Array<readonly [string, boolean]> = [];
  const implId = `tc:FEAT-901@9.9.9@${t0Iso}`;
  const repairId = `tc:LAND-REPAIR-48902@9.9.9@${t0Iso}`;
  const routed = policy.rx.kinds.length > 0;
  const history = () => readFileSync(tcFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { id: string; status: string });
  const current = (id: string) => readRx(tcFile).find(r => r.id === id);
  const persisted = () => JSON.parse(readFileSync(join(implementHome(root, 'DSP'), 'state.json'), 'utf8')) as import('../../../kit/elan-implement/index.js').ElanImplementState;
  let failStatus: 'done' | 'failed' | null = null;
  let failLedgerOnce = faults;
  let writesFailed = 0;
  const append = rxFilePort.append;
  const appendLedger = implementFilePort.appendLedger;
  // Only the filesystem boundary fails. Rx state, graph, locks, decisions and retry state all run as shipped.
  rxFilePort.append = (path, text) => {
    const r = JSON.parse(text) as { id?: string; status?: string };
    if (path === tcFile && r.status === failStatus && (r.id === implId || r.id === repairId)) {
      writesFailed++;
      throw new Error('injected Rx disk write failure');
    }
    append(path, text);
  };
  implementFilePort.appendLedger = (path, text) => {
    if (failLedgerOnce) { failLedgerOnce = false; throw new Error('injected ledger.jsonl write failure'); }
    appendLedger(path, text);
  };
  const step = async (mins: number, before?: () => void, fails = false) => {
    now += mins * 60_000 + 1; tick++; before?.();
    const r = await runElanImplementTick(root, 'DSP', world, policy);
    if (fails ? r.status !== 'failed' : r.status === 'failed' || r.status === 'unmeasured') bad.push(`tick ${tick}: ${r.status} ${r.lines.join(' / ')}`);
    if (fails) checks.push(['write failure visible in tick output', r.lines.some(l => l.includes('write failed'))]);
    return r;
  };
  try {
    const first = await step(0, undefined, faults);
    if (faults) {
      checks.push(['action ledger write failure keeps leases on disk', first.lines.some(l => l.includes('ledger.jsonl write failed')) && persisted().leases.length === 2 && current(implId)?.status === 'open']);
      await step(0);
      checks.push(['ledger retry does not spawn again', starts.length === 2 && current(implId)?.status === 'open']);
    }
    await step(5, () => {
      prs.set(48901, { number: 48901, head: H1, branch: 'op/feat-901', title: '[OP] Implement feature (FEAT-901)' });
    });
    if (routed) checks.push(['new PR binds to a live lease on disk', persisted().leases.find(l => l.cell === 'FEAT-901')?.pr === 48901]);
    await step(0, () => {
      for (const [k] of runState) if (k.includes('FEAT-901')) runState.set(k, 'ended');
    });
    if (routed) {
      checks.push(['fresh repair Rx leases main-thread once before exhaustion', starts.filter(s => s.includes('LAND-REPAIR-48902')).length === 1 && starts.includes('main-thread:LAND-REPAIR-48902:repair')]);
      checks.push(['harvest completes only the finished prescription', current(implId)?.status === 'done' && current(repairId)?.status === 'open']);
      for (let n = 1; n <= policy.maxLeasesPerTask; n++) {
        if (faults && n === policy.maxLeasesPerTask) failStatus = 'failed';
        await step(1, () => {
          for (const [k] of runState) if (k.includes('LAND-REPAIR-48902')) runState.set(k, 'ended');
        }, faults && n === policy.maxLeasesPerTask);
      }
      if (faults) {
        checks.push(['giveup close failure retains retry after lease removal', !persisted().leases.length && persisted().pendingRx?.[0]?.outcome === 'no-effect' && current(repairId)?.status === 'open']);
        await step(0, undefined, true);
        failStatus = null;
        await step(0);
        checks.push(['giveup retry closes failure once without spawning again', persisted().pendingRx?.length === 0 && history().filter(r => r.id === repairId && r.status === 'failed').length === 1]);
      }
      checks.push(['exhaustion records failure without premature completion', history().filter(r => r.id === repairId).map(r => r.status).join(',') === 'open,failed']);
      checks.push(['all allowed body leases are used before giveup', starts.filter(s => s.includes('LAND-REPAIR-48902')).length === policy.maxLeasesPerTask]);
      // The same real sweep the organ tick uses must carry an exhausted prescription to the next owner.
      sweepRxFile(tcFile, new Date(now), () => 100, lp);
      checks.push(['failed lease proceeds to organ succession without keeping successionOnFailure', current(repairId)?.status === 'handoff' && current(repairId)?.actor === 'TC' && current(repairId)?.step === 1 && !current(repairId)?.successionOnFailure]);
      if (!faults) {
        closeRx(root, 'organ', { organ: 'tc' }, { rx: repairId, by: 'TC', outcome: 'no-effect', why: 'ordinary follow-up failure' }, new Date(now + 1000), lp);
        sweepRxFile(tcFile, new Date(now + 2000), () => 100, lp);
        checks.push(['ordinary failure after handoff stays terminal failed without re-succession', current(repairId)?.status === 'failed' && current(repairId)?.actor === 'TC' && current(repairId)?.step === 1 && !current(repairId)?.successionOnFailure]);
      }
      const before = history().length;
      await step(0);
      checks.push(['recovery and succession are idempotent on the following tick', history().length === before && !persisted().leases.length]);
    }
  } finally { rxFilePort.append = append; implementFilePort.appendLedger = appendLedger; }
  let ledger: Record<string, unknown>[] = [];
  try { ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); } catch { ledger = []; }
  if (routed) {
    for (const action of ['lease', 'relet', 'giveup']) checks.push([`${action} ledger carries repair kind and Rx`, ledger.some(r => r.do === action && r.cell === 'LAND-REPAIR-48902' && r.kind === 'repair' && r.rx === repairId)]);
    checks.push(['every prescribed lifecycle row carries kind and Rx', ledger.filter(r => ['lease', 'relet', 'harvest', 'giveup'].includes(String(r.do))).every(r => r.cell === 'FEAT-901' ? r.kind === 'implement' && r.rx === implId : r.kind === 'repair' && r.rx === repairId)]);
    checks.push(['giveup follows the configured lease limit', ledger.some(r => r.do === 'giveup' && String(r.why).includes(`max_leases_per_task ${policy.maxLeasesPerTask}`))]);
    checks.push(['harvest ledger carries PR, kind and Rx', ledger.some(r => r.do === 'harvest' && r.pr === 48901 && r.kind === 'implement' && r.rx === implId)]);
  }
  if (faults) checks.push(['recovery is visible for giveup', ledger.filter(r => r.do === 'rx-close-recovered').length === 1]);
  if (faults) checks.push(['every injected write failure reaches the action ledger', writesFailed > 0 && ledger.filter(r => r.do === 'rx-close-failed').length === writesFailed]);
  return { bad, starts, ledger, tcStatus: new Map(readRx(tcFile).map(r => [r.id, r.status] as const)), checks };
}

async function reviewFindingsScene(root: string, policy: ElanImplementPolicy): Promise<readonly (readonly [string, boolean])[]> {
  let now = T0;
  const dueShort = new Date(T0 + 10 * 60_000).toISOString();
  const dueLong = new Date(T0 + 120 * 60_000).toISOString();
  const t0Iso = new Date(T0).toISOString();
  const lp = loadElanLedgerPolicy();
  const tcFile = rxPath(root, 'organ', { organ: 'tc' }, lp);
  const conflictId = `tc:LAND-REPAIR-48903@9.9.9@${t0Iso}`;
  const prClosedId = `tc:LAND-REPAIR-48904@9.9.9@${t0Iso}`;
  const cellDoneId = `tc:LAND-REPAIR-48905@9.9.9@${t0Iso}`;
  const mk = (id: string, symptom: string, due: string) =>
    rxRow({ id, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom, actor: 'DSP', door: 'repair', due, verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(T0), lp);
  appendRx(tcFile, [
    mk(conflictId, 'repair PR #48903', dueShort),
    mk(prClosedId, 'repair PR #48904', dueLong),
    mk(cellDoneId, 'repair PR #48905', dueLong),
  ]);
  const freshAt = new Date(T0 - 2 * 60_000).toISOString();
  const cells = new Map<string, CellView>([
    ['LAND-REPAIR-48903', { id: 'LAND-REPAIR-48903', status: 'yellow', updatedAt: freshAt }],
    ['LAND-REPAIR-48904', { id: 'LAND-REPAIR-48904', status: 'yellow', updatedAt: freshAt }],
    ['LAND-REPAIR-48905', { id: 'LAND-REPAIR-48905', status: 'yellow', updatedAt: freshAt }],
  ]);
  const prs = new Map<number, PrView>([
    [48903, { number: 48903, head: H0, branch: 'fix/48903', title: 'Repair fixture 48903' }],
    [48904, { number: 48904, head: H0, branch: 'fix/48904', title: 'Repair fixture 48904' }],
    [48905, { number: 48905, head: H0, branch: 'fix/48905', title: 'Repair fixture 48905' }],
  ]);
  const runState = new Map<string, 'working' | 'ended'>();
  let tick = 0;
  const makeDoor = (): BodyDoorPort => ({
    async start(t) { const run = `${t.cell}-${tick}`; runState.set(run, 'working'); return { run }; },
    async observe(l: Lease) { return { state: runState.get(l.run) ?? 'ended' }; },
    async stop(l: Lease) { runState.set(l.run, 'ended'); },
  });
  const world: ElanImplementWorld = {
    now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [...cells.values()] }), openPrs: () => new Map(prs),
    commitsSince: () => 0, weights: () => Object.fromEntries(policy.brainDoors.map((b, i) => [b, i === 0 ? 10 : 1])),
    doors: { 'main-thread': makeDoor(), 'harness-child': makeDoor(), subagent: makeDoor() },
  };
  const p3: ElanImplementPolicy = { ...policy, perTickMax: Math.max(policy.perTickMax, 3), activeMax: Math.max(policy.activeMax, 3) };
  await runElanImplementTick(root, 'DSP', world, p3);
  // Hand off 48903 to TC while DSP's lease is still running; close PR 48904 and complete cell 48905.
  now += 15 * 60_000;
  sweepRxFile(tcFile, new Date(now), () => 100, lp);
  prs.delete(48904);
  cells.set('LAND-REPAIR-48905', { ...cells.get('LAND-REPAIR-48905')!, status: 'done' });
  for (let n = 1; n <= p3.maxLeasesPerTask; n++) {
    now += 60_000; tick++;
    for (const [k] of runState) runState.set(k, 'ended');
    await runElanImplementTick(root, 'DSP', world, p3);
  }
  sweepRxFile(tcFile, new Date(now), () => 100, lp);
  const current = (id: string) => readRx(tcFile).find(r => r.id === id);
  const ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
  return [
    ['CAS conflict leaves handed-off Rx with TC at step 1', current(conflictId)?.status === 'handoff' && current(conflictId)?.actor === 'TC' && current(conflictId)?.step === 1],
    ['CAS conflict is explicitly recorded in ledger', ledger.some(r => r.do === 'rx-close-conflict' && r.rx === conflictId && r.seenActor === 'DSP' && r.seenStep === 0 && r.actualActor === 'TC' && r.actualStep === 1)],
    ['PR closed giveup stays done without successionOnFailure', current(prClosedId)?.status === 'done' && !current(prClosedId)?.successionOnFailure],
    ['cell done giveup stays done without successionOnFailure', current(cellDoneId)?.status === 'done' && !current(cellDoneId)?.successionOnFailure],
  ];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-DSP-RX-TO-ELAN-RENT-PROOF',
  title: 'DSP implement/repair prescriptions enter the Elan body lease door (1 Rx -> 1 lease)',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const shipped = loadElanImplementPolicy();
    const live = await scene(join(ctx.universeRoot, 'live'), shipped);
    const recovered = await scene(join(ctx.universeRoot, 'write-failure'), shipped, true);
    const review = await reviewFindingsScene(join(ctx.universeRoot, 'review-findings'), shipped);
    const red = await scene(join(ctx.universeRoot, 'red'), { ...shipped, rx: { ...shipped.rx, kinds: [] } });
    ctx.recorder?.event('dsp-rx-to-elan-rent', { live: { starts: live.starts, ledger: live.ledger.length }, red: { starts: red.starts } });
    const t0Iso = new Date(T0).toISOString();
    const implId = `tc:FEAT-901@9.9.9@${t0Iso}`; const repairId = `tc:LAND-REPAIR-48902@9.9.9@${t0Iso}`;
    const jamId = `tc:stage-jam:hands:hands-idle-with-work@${t0Iso}`;
    const want = [
      ['core: implement Rx leases harness-child once', live.starts.filter(s => s.includes('FEAT-901')).length === 1 && live.starts.includes('harness-child:FEAT-901:implement')],
      ['core: fresh repair Rx initially leases main-thread', live.starts.includes('main-thread:LAND-REPAIR-48902:repair')],
      ['core: ledger carries rx ids and harvests opened PR', live.ledger.some(r => r.do === 'lease' && r.cell === 'FEAT-901' && r.rx === implId && r.kind === 'implement')
        && live.ledger.some(r => r.do === 'lease' && r.cell === 'LAND-REPAIR-48902' && r.rx === repairId && r.kind === 'repair')
        && live.ledger.some(r => r.do === 'harvest' && r.cell === 'FEAT-901' && r.commits === 1 && r.rx === implId)],
      ['core: harvest stays done and exhausted repair hands up', live.tcStatus.get(implId) === 'done' && live.tcStatus.get(repairId) === 'failed'],
      ['edge: wrong board, held cell and stage-jam rows stay unleased', !live.starts.some(s => s.includes('FEAT-OLD') || s.includes('FEAT-HELD')) && live.tcStatus.get(jamId) === 'open'],
      ['every tick reports the expected status', !live.bad.length && !red.bad.length && !recovered.bad.length],
      ...live.checks, ...recovered.checks, ...review,
      ['E1 RED: disabling rx routing leaves 0 leases and open prescriptions', red.starts.length === 0 && red.tcStatus.get(implId) === 'open' && red.tcStatus.get(repairId) === 'open'],
    ] as const;
    const failed = want.filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? simWorldFailure(`failed: ${failed.join(' | ')}\nlive=${JSON.stringify({ starts: live.starts, bad: live.bad, recoveryBad: recovered.bad })}\nred=${JSON.stringify({ starts: red.starts })}`) : { ok: true };
  },
}];
