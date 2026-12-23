import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeRead, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';

test('reads only named cells on unscheduled next board and explains absence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'named-read-')), dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const p = loadFleetConductorPolicy(undefined, root);
  const cell = (id: string) => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) });
  const ports = { hosts: () => ['host'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }), boards: () => ['working'], nextBoards: () => ['next'], boardList: (v: string) => v === 'working' ? [] : [cell('FIRST'), cell('OPEN'), cell('OTHER')], boardDedup: () => ({ mainLog: '', openPrCells: new Set(['OPEN']) }), throughput: () => ({ lands: 0, target: 30 }) } as unknown as ConductorPorts;
  await nodeRead({ dir, runId: 'test', now: new Date(), ports, policy: { ...p, board: { ...p.board, lookahead: 1, first: { cells: ['FIRST', 'OPEN', 'MISSING'], share: 1 } } } } as ConductorDeps);
  const result = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
  expect(result.candidates.map((c: {id: string}) => c.id)).toEqual(['FIRST']);
  expect(result.notReady.OPEN).toBe('open-pr');
  expect(result.notReady.MISSING).toBe('off-board');
});

test('reports existing landed, claim, contract and unread reasons', async () => {
  const root = mkdtempSync(join(tmpdir(), 'named-reasons-')), dir = join(root, 'fleet'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const p = loadFleetConductorPolicy(undefined, root);
  const cell = (id: string) => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) });
  const ports = { hosts: () => ['host'], boards: () => ['working'], nextBoards: () => ['next', 'offline'],
    boardList: (v: string) => v === 'working' ? [] : v === 'offline' ? { error: 'offline' } : [cell('LANDED'), { ...cell('CLAIMED'), writer: { seat: 'HAND-1' } }, { ...cell('BARE'), contract: undefined }],
    boardDedup: () => ({ mainLog: 'LANDED', openPrCells: new Set() }), throughput: () => ({ lands: 0, target: 30 }) } as unknown as ConductorPorts;
  await nodeRead({ dir, runId: 'test', now: new Date(), ports, policy: { ...p, board: { ...p.board, lookahead: 2, first: { cells: ['LANDED', 'CLAIMED', 'BARE', 'UNKNOWN'], share: 1 } } } } as ConductorDeps);
  const { notReady } = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
  expect(notReady).toEqual({ LANDED: 'landed-on-main', CLAIMED: 'claimed by HAND-1', BARE: 'contract', UNKNOWN: 'unread' });
});
