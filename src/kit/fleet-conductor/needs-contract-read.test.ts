// GOAL-CONTRACT-AT-REGISTRATION — the REAL read node (nodeRead) names the cells it skips for a missing contract on candidates.json
// (`needs-contract`: <id>@<version> per board) ⊕ one `needs-contract` event row · a contracted cell is not named.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, type ConductorPorts } from './graph-nodes.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';

test('nodeRead: contractless eligible cells → candidates.json needs-contract (id@version, every board) ⊕ one event row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-needs-contract-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const policy = loadFleetConductorPolicy();
    // a routed goal without a contract makes the read node read the boards even with no room (the contract backfill path)
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'WAITING-GOAL': { id: 'WAITING-GOAL', version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'routed', at: '2026-12-17T06:00:00.000Z', triedHosts: [] } }, batches: {}, pregates: {} }));
    const cell = (id: string, contract: boolean) => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, ...(contract ? { contract: simCellContract(id) } : {}) });
    const boards: Record<string, ReturnType<typeof cell>[]> = { '0.4.18': [cell('NC-A', false), cell('HAS-CONTRACT', true)], '0.4.19': [cell('NC-B', false)] };
    const ports = {
      boards: () => ['0.4.18', '0.4.19'], throughput: () => ({ lands: 9, target: 30 }), boardList: (v: string) => (boards[v] ?? []).map(x => ({ ...x })), boardSet: () => true,
      brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }),
      launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    await nodeRead({ dir, now: new Date('2026-12-17T06:30:00Z'), policy, ports, runId: 'needs-contract' });
    const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
    expect(c['needs-contract']).toEqual(['NC-A@0.4.18', 'NC-B@0.4.19']);
    expect(c.skipped['Skipped (missing contract)']).toBe(2);
    const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.kind === 'needs-contract');
    expect(rows.map(r => [r.n, r.cells])).toEqual([[2, ['NC-A@0.4.18', 'NC-B@0.4.19']]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nodeRead: excluded contractless cells join needs-contract, except safety holds and decision cells', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-excluded-contract-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  try {
    const policy = loadFleetConductorPolicy();
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'WAITING-GOAL': { id: 'WAITING-GOAL', version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'routed', at: '2026-12-17T06:00:00.000Z', triedHosts: [] } }, batches: {}, pregates: {} }));
    const cell = (id: string, extra: { disposition?: string; dispatchKind?: string } = {}) => ({ id, title: `${id} title`, status: 'yellow', priority: 'P2', doneCriterion: `${id} works`, ...extra });
    const boards: Record<string, ReturnType<typeof cell>[]> = { '0.4.18': [cell('FIXABLE'), cell('HELD', { disposition: 'block' }), cell('DECIDE', { dispatchKind: 'decision' })] };
    const ports = {
      boards: () => ['0.4.18'], throughput: () => ({ lands: 9, target: 30 }), boardList: (v: string) => (boards[v] ?? []).map(x => ({ ...x })), boardSet: () => true,
      brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'test' }),
      launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'test' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    await nodeRead({ dir, now: new Date('2026-12-17T06:30:00Z'), policy, ports, runId: 'excluded-contract' });
    const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
    expect(c['needs-contract']).toEqual(['FIXABLE@0.4.18']);
    const excluded = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.kind === 'excluded-contract-candidates');
    expect(excluded[0]?.cells.map((x: { id: string }) => x.id).sort()).toEqual(['DECIDE@0.4.18', 'FIXABLE@0.4.18', 'HELD@0.4.18']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
