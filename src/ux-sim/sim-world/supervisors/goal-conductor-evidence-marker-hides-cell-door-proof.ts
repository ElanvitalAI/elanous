import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, nodeRead, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadCellDoorPolicy, planCellNew } from '../../../kit/cell-door/index.js';
import { extractOpenPrCellIds } from '../../../kit/supply-watermark/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CONDUCTOR-EVIDENCE-MARKER-HIDES-CELL-DOOR-PROOF',
  title: 'Conductor distinguishes planned evidence and duplicate work',
  async run(ctx) {
    const policy = loadCellDoorPolicy();
    const row = (id: string, extra: object = {}) => {
      const plan = planCellNew({ id, claims: ['Works'], edges: ['Handles empty'], world: 'supervisors' }, policy);
      return { id, title: id, status: 'yellow', priority: 'P1', dispatchKind: 'code', doneCriterion: plan.doneCriterion, contract: plan.contract, ...extra };
    };
    const items = [row('PLAN-CELL'), row('OPEN-CELL'), row('MAIN-CELL'), row('WRITER-CELL', { writer: { seat: 'TEST', at: '2020-01-01T00:00:00Z' } }),
      row('PASSED-CELL', { doneCriterion: 'Works · 완료 증거 명령: eln sim run supervisors/GOAL-PASSED-CELL-PROOF --cell PASSED-CELL (sim 장면 PR #123 · 착지 뒤 유효)' })];
    let failed = false;
    const d: ConductorDeps = {
      dir: join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), now: new Date('2026-12-12T05:00:00Z'), policy: loadFleetConductorPolicy(), runId: 'sim-evidence-door',
      ports: {
        boards: () => ['0.4.25'], boardList: () => items, boardSet: () => true,
        boardDedup: () => failed ? null : ({ mainLog: 'fix: completed (MAIN-CELL)', openPrCells: extractOpenPrCellIds([{ title: 'fix: duplicate (OPEN-CELL)', state: 'OPEN' }]) }),
        throughput: () => ({ lands: 0, target: 5 }), hosts: () => ['sim-host'], brain: async () => null,
        accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'sim' }), readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
      },
    };
    mkdirSync(d.dir, { recursive: true });
    await nodeRead(d);
    const first = JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8'));
    await nodeRead(d);
    const second = JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8'));
    failed = true;
    await nodeRead(d);
    const unread = JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8'));
    const got = { first: first.candidates.map((x: {id: string}) => x.id), second: second.candidates.map((x: {id: string}) => x.id), failed: unread.candidates.map((x: {id: string}) => x.id), error: unread.errors.dedup, supplyRead: unread.supply.read };
    const expected = { first: ['PLAN-CELL'], second: ['PLAN-CELL'], failed: [], error: 'main log or open PRs unreadable', supplyRead: false };
    ctx.recorder.event('conductor.evidence-and-dedup', got);
    if (JSON.stringify(got) !== JSON.stringify(expected)) return { ok: false, reason: 'candidate admission differed', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };

    const other = '완료 증거 명령: eln sim run supervisors/CELL-OTHER --cell CELL-OTHER (sim 장면 PR #123 · 착지 뒤 유효)';
    let done = other;
    let writes = 0;
    d.ports.boardList = () => [row('CELL', { doneCriterion: done })];
    d.ports.boardSet = (_cell, _version, value) => { done = value; writes++; return true; };
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {
      '42': { pr: 42, state: 'merged', cell: 'CELL', world: 'supervisors', version: '0.4.25' },
    } }));
    await nodePass(d);
    await nodePass(d);
    ctx.recorder.event('conductor.prefix-evidence', { done, writes });
    return writes === 1 && done.includes(other) && done.includes('eln sim run supervisors/CELL --cell CELL (sim 장면 PR #42')
      ? { ok: true } : { ok: false, reason: 'own evidence was not written once', diff: JSON.stringify({ done, writes }) };
  },
}];
