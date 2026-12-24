import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { intakeBoard } from '../../../kit/contract-intake/draft.js';
import { loadCellDoorPolicy } from '../../../kit/cell-door/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-QUEUE-HAS-ONLY-WHAT-INTAKE-TAKES',
  title: 'The conductor contract queue contains only cells the intake takes',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { WAITING: { id: 'WAITING', version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'routed', at: '2026-12-17T06:00:00.000Z', triedHosts: [] } }, batches: {}, pregates: {} }));
    const base = { status: 'yellow', priority: 'P0', title: 'test', doneCriterion: 'works' };
    const board: (BoardItem & { kind?: 'postpub' })[] = [
      { ...base, id: 'CODE', dispatchKind: 'code' },
      { ...base, id: 'LEGACY' },
      { ...base, id: 'EXCLUDED-CODE', priority: 'P2', dispatchKind: 'code' },
      { ...base, id: 'CONTRACTED', dispatchKind: 'code', contract: simCellContract('CONTRACTED') },
      { ...base, id: 'OPS', dispatchKind: 'ops' },
      { ...base, id: 'MEASURE', dispatchKind: 'measure' },
      { ...base, id: 'OPS-EXCLUDED', dispatchKind: 'ops', priority: 'P2' },
      { ...base, id: 'MEASURE-EXCLUDED', dispatchKind: 'measure', priority: 'P2' },
      { ...base, id: 'POSTPUB', kind: 'postpub' },
      { ...base, id: 'GREEN', status: 'green' },
    ];
    const ports = {
      boards: () => ['0.4.18'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
      brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }),
      launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date('2026-12-17T06:30:00Z'), policy: { ...policy, board: { ...policy.board, eligible: { ...policy.board.eligible, dispatchKinds: ['code', 'ops', 'measure'] } } }, ports, runId: 'contract-queue' };
    const tick = async () => { await nodeRead(d); return JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')); };
    const first = await tick();
    const queue: string[] = first['needs-contract'] ?? [];
    const other = first['waiting-other-than-contract'] ?? { count: 0, cells: [] };
    const rows = intakeBoard('0.4.18', board.filter(x => queue.includes(`${x.id}@0.4.18`)) as unknown as Parameters<typeof intakeBoard>[1], loadCellDoorPolicy()).rows.map(x => `${x.id}@0.4.18`);
    board[0] = { ...board[0]!, contract: simCellContract('CODE') };
    const second = await tick();
    const failures: string[] = [];
    const eq = (part: string, label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${label} expected ${JSON.stringify(expected)} observed ${JSON.stringify(actual)}`);
    };
    const sorted = (xs: string[]) => [...xs].sort();
    eq('C1', 'contract queue', sorted(queue), ['CODE@0.4.18', 'EXCLUDED-CODE@0.4.18', 'LEGACY@0.4.18']);
    eq('C1', 'intake rows for queue', sorted(rows), sorted(queue));
    eq('E1', 'contracted cell in queue', queue.filter(x => x === 'CONTRACTED@0.4.18').length, 0);
    eq('E1', 'contracted cell remains on board', board.filter(x => x.id === 'CONTRACTED' && !!x.contract).length, 1);
    for (const id of ['OPS', 'MEASURE', 'OPS-EXCLUDED', 'MEASURE-EXCLUDED', 'POSTPUB']) {
      eq('E1', `${id} in queue`, queue.filter(x => x === `${id}@0.4.18`).length, 0);
      eq('E1', `${id} waiting elsewhere`, other.cells.filter((x: string) => x === `${id}@0.4.18`).length, 1);
    }
    eq('E1', 'other waiting count', other.count, 5);
    eq('E1', 'other waiting names', sorted(other.cells), ['MEASURE-EXCLUDED@0.4.18', 'MEASURE@0.4.18', 'OPS-EXCLUDED@0.4.18', 'OPS@0.4.18', 'POSTPUB@0.4.18']);
    eq('E1', 'green cell in queue', queue.filter(x => x === 'GREEN@0.4.18').length, 0);
    eq('U1', 'contracted between ticks in real node output', (second['needs-contract'] ?? []).filter((x: string) => x === 'CODE@0.4.18').length, 0);
    ctx.recorder.event('contract-queue-ticks', { first, rows, second });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
