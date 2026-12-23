// MAIN-RED-WAVE-654 — verify PR #50793 review findings:
// 1. ledger.jsonl append failure is durably queued in state.json and recovered exactly once on restart (including bodyRecord input).
// 2. Legacy leases without RxTaskRef.step cannot overwrite a later step even when succession returns to the same actor.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type ElanImplementState, type Lease, type PrView } from '../../../kit/elan-implement/index.js';
import { bodyRecord, implementFilePort, implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-22T04:00:00Z');
const H0 = 'c'.repeat(40);
const H1 = 'd'.repeat(40);

async function runLedgerRecoveryScene(root: string, baseNow: number): Promise<readonly (readonly [string, boolean])[]> {
  const policy = loadElanImplementPolicy();
  const lp = loadElanLedgerPolicy();
  let now = baseNow;
  const t0Iso = new Date(baseNow).toISOString();
  const tcFile = rxPath(root, 'organ', { organ: 'tc' }, lp);
  const rxId = `tc:LAND-REPAIR-50793@9.9.9@${t0Iso}`;
  appendRx(tcFile, [
    rxRow({ id: rxId, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'repair PR #50793', actor: 'DSP', door: 'repair', due: new Date(baseNow + 60 * 60_000).toISOString(), verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(baseNow), lp),
  ]);
  const cells = new Map<string, CellView>([['LAND-REPAIR-50793', { id: 'LAND-REPAIR-50793', status: 'yellow', updatedAt: new Date(baseNow - 2 * 60_000).toISOString() }]]);
  const prs = new Map<number, PrView>([[50793, { number: 50793, head: H0, branch: 'fix/50793', title: 'Repair 50793' }]]);
  const runState = new Map<string, 'working' | 'ended'>();
  let tick = 0;
  const door = (kind: string): BodyDoorPort => ({
    async start(t) { const run = `${kind}-${t.cell}-${tick}`; runState.set(run, 'working'); return { run }; },
    async observe(l: Lease) { return { state: runState.get(l.run) ?? 'ended' }; },
    async stop(l: Lease) { runState.set(l.run, 'ended'); },
  });
  const world: ElanImplementWorld = {
    now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [...cells.values()] }), openPrs: () => new Map(prs),
    commitsSince: (_pr, start, head) => (start === H0 && head === H1 ? 1 : 0),
    weights: () => Object.fromEntries(policy.brainDoors.map((b, i) => [b, i === 0 ? 10 : 1])),
    doors: { 'main-thread': door('main-thread'), 'harness-child': door('harness-child'), subagent: door('subagent') },
  };
  const home = implementHome(root, 'DSP');
  const readLedger = () => {
    try { return readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); }
    catch { return []; }
  };
  const readNewLedger = (base: number) => readLedger().slice(base);
  const baseLedgerLen = readLedger().length;

  const origAppend = implementFilePort.appendLedger;
  let failLedger = true;
  implementFilePort.appendLedger = (path, text) => {
    if (failLedger) throw new Error('injected ledger.jsonl append failure');
    origAppend(path, text);
  };
  try {
    const readState = () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as ElanImplementState;
    // Tick 1: lease succeeds, ledger append fails -> pendingLedger saved on disk.
    now += 1000; tick++;
    const r1 = await runElanImplementTick(root, 'DSP', world, policy);
    // Tick 2 (restart): harvest happens while ledger append still fails -> both lease and harvest queued.
    now += 60_000; tick++;
    prs.set(50793, { number: 50793, head: H1, branch: 'fix/50793', title: 'Repair 50793' });
    for (const [k] of runState) runState.set(k, 'ended');
    const r2 = await runElanImplementTick(root, 'DSP', world, policy);
    const queuedCount = readState().pendingLedger?.length ?? 0;

    // Tick 3 (restart with healthy disk): pendingLedger flushed once, bodyRecord updated, no duplicate on Tick 4.
    failLedger = false;
    now += 60_000; tick++;
    const r3 = await runElanImplementTick(root, 'DSP', world, policy);
    const afterRecover = readNewLedger(baseLedgerLen);
    const rec = bodyRecord(home, new Date(now), policy.successWindowH);
    now += 60_000; tick++;
    const r4 = await runElanImplementTick(root, 'DSP', world, policy);
    const afterIdle = readNewLedger(baseLedgerLen);

    return [
      ['failed ledger append returns failed status and queues pendingLedger', r1.status === 'failed' && r2.status === 'failed' && queuedCount === 2],
      ['recovery flushes lease and harvest exactly once and clears pendingLedger', r3.status === 'ok' && !readState().pendingLedger?.length && afterRecover.filter(r => r.do === 'lease').length === 1 && afterRecover.filter(r => r.do === 'harvest').length === 1],
      ['bodyRecord sees recovered harvest outcome', (rec['main-thread']?.harvest ?? 0) >= 1 && (rec['main-thread']?.ended ?? 0) >= 1],
      ['following idle tick does not duplicate recovered ledger rows', r4.status === 'idle' && afterIdle.length === afterRecover.length],
    ];
  } finally {
    implementFilePort.appendLedger = origAppend;
  }
}

async function runLegacyStepCasScene(root: string, baseNow: number): Promise<readonly (readonly [string, boolean])[]> {
  const policy = loadElanImplementPolicy();
  const lp = loadElanLedgerPolicy();
  const t0Iso = new Date(baseNow).toISOString();
  const tcFile = rxPath(root, 'organ', { organ: 'tc' }, lp);
  const bounceId = `tc:LAND-REPAIR-50794@9.9.9@${t0Iso}`;
  const safeId = `tc:LAND-REPAIR-50795@9.9.9@${t0Iso}`;
  appendRx(tcFile, [
    { ...rxRow({ id: bounceId, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'repair PR #50794', actor: 'DSP', door: 'repair', due: new Date(baseNow + 5 * 60_000).toISOString(), verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(baseNow - 60_000), lp), succession: ['TC', 'DSP'] },
    rxRow({ id: safeId, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'repair PR #50795', actor: 'DSP', door: 'repair', due: new Date(baseNow + 240 * 60_000).toISOString(), verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(baseNow - 60_000), lp),
  ]);
  // Succession moves bounceId DSP (step 0) -> TC (step 1) -> DSP (step 2) AFTER baseNow.
  sweepRxFile(tcFile, new Date(baseNow + 10 * 60_000), () => 100, lp);
  sweepRxFile(tcFile, new Date(baseNow + 120 * 60_000), () => 100, lp);

  // Seed legacy leases on disk WITHOUT rx.step or rx.actor (pre-PR-50793 state.json shape).
  const home = implementHome(root, 'DSP');
  mkdirSync(home, { recursive: true });
  const legacyState: ElanImplementState = {
    leases: [
      { cell: 'LAND-REPAIR-50794', pr: 50794, kind: 'repair', body: 'subagent', door: 'subagent', run: 'legacy-1', startHead: H0, startedAt: t0Iso, n: policy.maxLeasesPerTask, tried: ['main-thread', 'harness-child', 'subagent'], quietTicks: 0, rx: { id: bounceId, organ: 'tc', symptom: 'repair PR #50794' } },
      { cell: 'LAND-REPAIR-50795', pr: 50795, kind: 'repair', body: 'subagent', door: 'subagent', run: 'legacy-2', startHead: H0, startedAt: t0Iso, n: policy.maxLeasesPerTask, tried: ['main-thread', 'harness-child', 'subagent'], quietTicks: 0, rx: { id: safeId, organ: 'tc', symptom: 'repair PR #50795' } },
    ],
    closed: [],
  };
  writeFileSync(join(home, 'state.json'), JSON.stringify(legacyState, null, 1));

  const now = baseNow + 130 * 60_000;
  const cells = new Map<string, CellView>([
    ['LAND-REPAIR-50794', { id: 'LAND-REPAIR-50794', status: 'yellow', updatedAt: t0Iso }],
    ['LAND-REPAIR-50795', { id: 'LAND-REPAIR-50795', status: 'yellow', updatedAt: t0Iso }],
  ]);
  const prs = new Map<number, PrView>([
    [50794, { number: 50794, head: H0, branch: 'fix/50794', title: 'Repair 50794' }],
    [50795, { number: 50795, head: H0, branch: 'fix/50795', title: 'Repair 50795' }],
  ]);
  const door: BodyDoorPort = { async start() { return { refused: 'unused' }; }, async observe() { return { state: 'ended' }; }, async stop() {} };
  const world: ElanImplementWorld = {
    now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [...cells.values()] }), openPrs: () => new Map(prs),
    commitsSince: () => 0, weights: () => null, prescriptions: () => [],
    doors: { 'main-thread': door, 'harness-child': door, subagent: door },
  };
  const res = await runElanImplementTick(root, 'DSP', world, policy);
  const current = (id: string) => readRx(tcFile).find(r => r.id === id);
  const ledger = readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
  return [
    ['legacy lease without step cannot overwrite bounced DSP step 2 row', current(bounceId)?.status === 'handoff' && current(bounceId)?.actor === 'DSP' && current(bounceId)?.step === 2],
    ['conflict is explicitly recorded in ledger and tick output', ledger.some(r => r.do === 'rx-close-conflict' && r.rx === bounceId) && res.lines.some(l => l.includes(bounceId) && l.includes('conflict'))],
    ['legacy lease without step still closes non-bounced Rx safely', current(safeId)?.status === 'failed' && current(safeId)?.successionOnFailure === true],
  ];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-654',
  title: 'PR #50793 follow-up: ledger append recovery across restart and legacy step-less lease CAS',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const baseNow = T0 + ((ctx.seed ?? 1) - 1) * 8 * 86_400_000;
    const c1 = await runLedgerRecoveryScene(join(ctx.universeRoot, 'ledger-recovery'), baseNow);
    const c2 = await runLegacyStepCasScene(join(ctx.universeRoot, 'legacy-step-cas'), baseNow);
    const failed = [...c1, ...c2].filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? simWorldFailure(`failed: ${failed.join(' | ')}`) : { ok: true };
  },
}];
