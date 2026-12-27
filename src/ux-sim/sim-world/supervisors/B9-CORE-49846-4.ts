import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-CORE-49846-4', title: 'Old titles and board states do not finish repairs or requests',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'completion'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T00:00:00Z'), at = now.toISOString();
    const rows: Array<Partial<GoalRow> & Pick<GoalRow, 'id' | 'kind'>> = [
      { id: 'LAND-REPAIR-123', kind: 'land-repair' }, { id: 'MAIN-RED-123', kind: 'main-red' },
      { id: 'REQUEST', kind: 'implement', external: true }, { id: 'TRIAGE', kind: 'implement', triage: [] },
      { id: 'CELL', kind: 'implement' }, { id: 'OLD', kind: 'implement' },
    ];
    const goals = Object.fromEntries(rows.map(r => [r.id, { version: 'test', world: 'ops', priority: 'P0', title: r.id, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], ...r }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const ports = { hosts: () => [], mail: () => true, crossStatus: () => new Map(rows.filter(r => r.id !== 'OLD').map(r => [r.id, 'done'])), mainSubjectsRead: () => rows.map(r => `${r.id} (#123)`) } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    await runConductorNode('place', d);
    const result = readLedger(d).goals;
    for (const r of rows.slice(0, 4)) assert.notEqual(result[r.id]?.status, 'done', r.id);
    assert.equal(result.CELL?.status, 'done'); assert.equal(result.OLD?.status, 'done'); assert.equal(result.OLD?.wait?.code, 'already-on-main');
    ctx.recorder.event('completion', { repair: result['LAND-REPAIR-123']?.status, cell: result.CELL?.status });
    return { ok: true };
  },
}];
