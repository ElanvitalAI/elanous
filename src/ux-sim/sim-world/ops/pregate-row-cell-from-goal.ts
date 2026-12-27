import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeHarvest, nodePass, nodePregate, readLedger,
  type ConductorDeps, type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.28';
const WORLD = 'ops';
const NOW = new Date('2026-12-26T02:00:00.000Z');
const HEAD1 = 'a'.repeat(40);
const HEAD2 = 'b'.repeat(40);
const HEAD3 = 'c'.repeat(40);
const HEAD4 = 'd'.repeat(40);

export async function runPregateRowCellFromGoal(root: string): Promise<{
  readonly cells: Record<string, { cell: string | null; world: string | null }>;
  readonly boardSets: Array<[string, string]>;
  readonly passHandled: Array<{ pr: number; evidence: boolean }>;
  readonly mergedDone: Array<{ pr: number; cell: string | null; evidence: boolean }>;
} & ({ readonly ok: true } | { readonly ok: false; readonly diff: string })> {
  const policy = loadFleetConductorPolicy();
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const boardSets: Array<[string, string]> = [];
  const headByPr: Record<number, string> = { 49101: HEAD1, 49102: HEAD2, 49103: HEAD3, 49104: HEAD4 };

  const envelopes = [
    { id: 'CELL-FALLBACK', state: 'done', summary: `CHILD_RESULT CELL-FALLBACK pr=49101 head=${HEAD1}` },
    { id: 'CELL-MERGED', state: 'done', summary: `CHILD_RESULT CELL-MERGED pr=49102 head=${HEAD2}` },
    { id: 'LAND-REPAIR-49103', state: 'done', summary: `CHILD_RESULT LAND-REPAIR-49103 pr=49103 head=${HEAD3}` },
    { id: 'CELL-EXPLICIT', state: 'done', summary: `CHILD_RESULT CELL-EXPLICIT pr=49104 head=${HEAD4} evidence=eln sim run supervisors/EXPLICIT-SCENE` },
  ];

  const ports: ConductorPorts = {
    boards: () => [VERSION],
    throughput: () => ({ lands: 0, target: 0 }),
    boardList: () => [
      { id: 'CELL-FALLBACK', title: 'CELL-FALLBACK', status: 'yellow', priority: 'P1', doneCriterion: 'CELL-FALLBACK works', owner: 'DSP', dispatchKind: 'code', contract: simCellContract('CELL-FALLBACK') },
      { id: 'CELL-MERGED', title: 'CELL-MERGED', status: 'yellow', priority: 'P1', doneCriterion: 'CELL-MERGED works', owner: 'DSP', dispatchKind: 'code', contract: simCellContract('CELL-MERGED') },
      { id: 'ORIG-CELL', title: 'ORIG-CELL', status: 'yellow', priority: 'P1', doneCriterion: 'ORIG-CELL works', owner: 'DSP', dispatchKind: 'code', contract: simCellContract('ORIG-CELL') },
      { id: 'LAND-REPAIR-49103', title: 'LAND-REPAIR-49103', status: 'yellow', priority: 'P1', doneCriterion: 'Repair #49103', owner: 'DSP', dispatchKind: 'code', contract: simCellContract('LAND-REPAIR-49103') },
    ],
    boardSet: (cell, _version, done) => { boardSets.push([cell, done]); return true; },
    brain: async () => null,
    hosts: (purpose) => (purpose === policy.pregate.purpose ? ['gate-a'] : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'unused' }),
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes }),
    pregateStart: () => ({ ok: true, detail: 'started' }),
    pregatePoll: (pr) => {
      if (pr === 49102) {
        const marker = policy.pregate.notOpen.source.replace('\\d+', String(pr)).replace('([A-Z]+)', policy.pregate.doneStates[0] ?? 'MERGED');
        return { rc: policy.pregate.requeueExits[policy.pregate.requeueExits.length - 1] ?? 3, lastLine: marker };
      }
      return { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: headByPr[pr] }) };
    },
    prView: (pr) => ({ state: 'OPEN', isDraft: true, head: headByPr[pr] ?? HEAD1 }),
    prReady: () => true,
    mail: () => false,
  };

  const goal = (id: string, kind: string) => ({
    id, version: VERSION, kind, world: WORLD, priority: 'P1', title: id, done: `${id} works`,
    route: 'goal', why: 'sim', status: 'placed', attempts: 0, at: NOW.toISOString(),
    batch: 'b1', host: 'worker-1', triedHosts: [],
  });

  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: {
      'CELL-FALLBACK': goal('CELL-FALLBACK', 'implement'),
      'CELL-MERGED': goal('CELL-MERGED', 'implement'),
      'LAND-REPAIR-49103': goal('LAND-REPAIR-49103', 'land-repair'),
      'CELL-EXPLICIT': goal('CELL-EXPLICIT', 'implement'),
    },
    batches: {
      b1: { id: 'b1', host: 'worker-1', goals: ['CELL-FALLBACK', 'CELL-MERGED', 'LAND-REPAIR-49103', 'CELL-EXPLICIT'], at: NOW.toISOString(), state: 'placed', account: null },
    },
    pregates: {},
  }));

  const d: ConductorDeps = { now: NOW, dir, runId: 'pregate-row-cell-from-goal', policy, ports };
  nodeHarvest(d);
  const afterHarvest = readLedger(d);
  const cells = {
    '49101': { cell: afterHarvest.pregates['49101']?.cell ?? null, world: afterHarvest.pregates['49101']?.world ?? null },
    '49102': { cell: afterHarvest.pregates['49102']?.cell ?? null, world: afterHarvest.pregates['49102']?.world ?? null },
    '49103': { cell: afterHarvest.pregates['49103']?.cell ?? null, world: afterHarvest.pregates['49103']?.world ?? null },
    '49104': { cell: afterHarvest.pregates['49104']?.cell ?? null, world: afterHarvest.pregates['49104']?.world ?? null },
  };

  // Mark running on gate-a so nodePregate polls LIGHT_PASS / MERGED in one tick.
  for (const pr of ['49101', '49102', '49103']) {
    const row = afterHarvest.pregates[pr];
    if (row) {
      row.state = 'running';
      row.host = 'gate-a';
      row.head = headByPr[Number(pr)];
      row.startedAt = new Date(NOW.getTime() - 60_000).toISOString();
    }
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(afterHarvest));

  nodePregate(d);
  await nodePass(d);

  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const passHandled = events.filter(e => e.kind === 'pass-handled').map(e => ({ pr: Number(e.pr), evidence: Boolean(e.evidence) }));
  const mergedDone = events.filter(e => e.kind === 'merged-done').map(e => ({ pr: Number(e.pr), cell: (e.cell as string | null) ?? null, evidence: Boolean(e.evidence) }));

  const checks = [
    cells['49101'].cell === 'CELL-FALLBACK' && cells['49101'].world === 'ops',
    cells['49102'].cell === 'CELL-MERGED' && cells['49102'].world === 'ops',
    cells['49103'].cell === 'LAND-REPAIR-49103' && cells['49103'].world === 'ops',
    cells['49104'].cell === 'EXPLICIT-SCENE' && cells['49104'].world === 'supervisors',
    passHandled.some(e => e.pr === 49101 && e.evidence === true),
    mergedDone.some(e => e.pr === 49102 && e.cell === 'CELL-MERGED' && e.evidence === true),
    boardSets.some(([c, line]) => c === 'CELL-FALLBACK' && line.includes('PR #49101')),
    boardSets.some(([c, line]) => c === 'CELL-MERGED' && line.includes('PR #49102')),
    boardSets.some(([c, line]) => c === 'LAND-REPAIR-49103' && line.includes('PR #49103')),
    !boardSets.some(([c]) => c === 'ORIG-CELL'),
  ];

  if (checks.every(Boolean)) return { ok: true, cells, boardSets, passHandled, mergedDone };
  return { ok: false, diff: JSON.stringify({ cells, boardSets, passHandled, mergedDone }), cells, boardSets, passHandled, mergedDone };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-ROW-CELL-FROM-GOAL',
    title: 'queuePregate falls back to goal id and world when CHILD_RESULT lacks cell or world',
    async run(ctx) {
      const res = await runPregateRowCellFromGoal(ctx.universeRoot);
      ctx.recorder.event('pregate.fallback', { cells: res.cells, boardSets: res.boardSets, passHandled: res.passHandled, mergedDone: res.mergedDone });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: res.ok ? 4 : 0, hints: 0, calls: 1 });
      return res.ok ? { ok: true } : { ok: false, diff: res.diff };
    },
  },
];
