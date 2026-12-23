import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-01-01T00:00:00Z');
const before = 'a'.repeat(40), after = 'b'.repeat(40);
const cellId = 'LAND-REPAIR-12345';

async function edgeWalk(root: string, busyMain: boolean) {
  const policy = loadElanImplementPolicy();
  const ledgerPolicy = loadElanLedgerPolicy();
  const id = busyMain ? cellId : 'FEAT-901';
  const path = rxPath(root, 'organ', { organ: 'tc' }, ledgerPolicy);
  const rxId = `tc:${id}@9.9.9@${new Date(start).toISOString()}`;
  appendRx(path, [rxRow({ id: rxId, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'Complete the pending change', actor: 'DSP', door: busyMain ? 'repair' : 'implement', due: new Date(start + 3600000).toISOString(), verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(start), ledgerPolicy)]);
  let now = start;
  const calls: string[] = [];
  const world: ElanImplementWorld = {
    now: () => new Date(now),
    board: () => ({ version: '9.9.9', cells: [{ id, status: 'yellow', updatedAt: new Date(start).toISOString() }] }),
    openPrs: () => busyMain ? new Map([[12345, { number: 12345, head: before, branch: 'fixture' }]]) : new Map(),
    commitsSince: () => 0,
    weights: () => Object.fromEntries(policy.brainDoors.map(name => [name, 1])),
    doors: {
      'main-thread': {
        async start() { calls.push('main-thread'); return busyMain ? { refused: 'seat busy' } : { run: 'main' }; },
        async observe() { return { state: 'working' }; }, async stop() {},
      },
      'harness-child': {
        async start() { calls.push('harness-child'); return busyMain ? { run: 'harness' } : { refused: 'pool busy' }; },
        async observe() { return { state: 'working' }; }, async stop() {},
      },
      subagent: {
        async start() { calls.push('subagent'); return { run: `subagent-${calls.length}` }; },
        async observe() { return { state: 'ended' }; }, async stop() {},
      },
    },
  };
  const ticks = [];
  for (let i = 0; i < (busyMain ? 2 : 4); i++) {
    now += 300001;
    const tick = await runElanImplementTick(root, 'DSP', world, policy);
    ticks.push({ status: tick.status, lines: tick.lines });
  }
  const ledger = join(implementHome(root, 'DSP'), 'ledger.jsonl');
  const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  return { calls, rows, ticks };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-DSP-RX-TO-ELAN-RENT',
  title: 'A prescription moves from a stopped body to a body that commits',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rent');
    const policy = loadElanImplementPolicy();
    const ledgerPolicy = loadElanLedgerPolicy();
    const path = rxPath(root, 'organ', { organ: 'tc' }, ledgerPolicy);
    const rxId = `tc:${cellId}@9.9.9@${new Date(start).toISOString()}`;
    appendRx(path, [rxRow({ id: rxId, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 'Repair the pending change', actor: 'DSP', door: 'repair', due: new Date(start + 3600000).toISOString(), verify: 'oldest_cell_wait_min <= 60', succession: ['TC'] }, new Date(start), ledgerPolicy)]);
    let now = start, head = before, mainEnded = false, capsuleEnded = false;
    let cell: CellView = { id: cellId, status: 'yellow', updatedAt: new Date(start).toISOString() };
    const starts: string[] = [];
    const capsule = (name: string): BodyDoorPort => ({
      async start() { starts.push(name); return { run: name }; },
      async observe() { return { state: capsuleEnded ? 'ended' : 'working' }; },
      async stop() {},
    });
    const world: ElanImplementWorld = {
      now: () => new Date(now), board: () => ({ version: '9.9.9', cells: [cell] }),
      openPrs: () => new Map([[12345, { number: 12345, head, branch: 'fixture', title: 'Repair fixture' } satisfies PrView]]),
      commitsSince: (_pr, old, current) => old === before && current === after ? 1 : 0,
      weights: () => Object.fromEntries(policy.brainDoors.map(name => [name, 1])),
      doors: {
        'main-thread': {
          async start() { starts.push('main-thread'); cell = { ...cell, owner: 'fixture-seat', writer: 'fixture-seat' }; return { run: 'main', holder: 'fixture-seat' }; },
          async observe() { return { state: mainEnded ? 'ended' : 'working' }; },
          async stop() { cell = { ...cell, owner: null }; },
        },
        'harness-child': capsule('harness-child'), subagent: capsule('subagent'),
      },
    };
    const ticks: Array<Pick<Awaited<ReturnType<typeof runElanImplementTick>>, 'status' | 'lines'>> = [];
    const step = async () => { now += 300001; const result = await runElanImplementTick(root, 'DSP', world, policy); ticks.push({ status: result.status, lines: result.lines }); };
    await step();
    mainEnded = true; cell = { ...cell, owner: null };
    await step();
    head = after; await step();
    capsuleEnded = true; await step();
    const ledger = join(implementHome(root, 'DSP'), 'ledger.jsonl');
    const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const repeated = await edgeWalk(join(ctx.universeRoot, 'repeated'), false);
    const exclusive = await edgeWalk(join(ctx.universeRoot, 'exclusive'), true);
    const checks: Record<string, boolean> = {
      'two failed runs of the same body move to a different body': repeated.calls.join(',') === 'harness-child,subagent,subagent,main-thread' && repeated.rows.filter(r => r.do === 'relet-from' && r.body === 'subagent').length === 2,
      'an exclusive main thread falls back to a capsule': exclusive.calls.join(',') === 'main-thread,harness-child' && exclusive.rows.some(r => r.do === 'lease' && r.refused === 'seat busy') && exclusive.rows.some(r => r.do === 'lease' && r.run === 'harness'),
      'one prescription starts the main body': starts[0] === 'main-thread' && readRx(path).find(r => r.id === rxId)?.status === 'done',
      'zero commits causes a different body': starts.length === 2 && starts[1] !== starts[0] && rows.some(r => r.do === 'relet-from' && r.rx === rxId && String(r.why).includes('0 commits')),
      'one commit is harvested from the new body': rows.some(r => r.do === 'harvest' && r.rx === rxId && r.body === starts[1] && r.commits === 1),
      'ticks completed': ticks.every(t => t.status !== 'failed' && t.status !== 'unmeasured'),
    };
    ctx.recorder.event('prescription-rent', { starts, checks });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: 'Prescription rent checks failed', diff: JSON.stringify({ failed, starts, rows, ticks, repeated, exclusive }) } : { ok: true };
  },
}];
