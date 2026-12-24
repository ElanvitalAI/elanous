import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'SIDETAB-READ-VISIBLE-ROWS';
const version = '0.4.25';
const done = 'Rows are visible';
const wanted = 'desktop/SIDETAB-READ-VISIBLE-ROWS';
const fallback = `ops/${id}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-REF-FROM-THE-CONDUCTOR',
  title: 'The conductor carries the contract scene through goal and landing',
  async run(ctx) {
    const base = simCellContract(id);
    base.core[0]!.proof.ref = wanted;
    const invalid = structuredClone(base);
    invalid.core[0]!.proof.ref = '../invalid';
    const nonSim = structuredClone(base);
    nonSim.core[0]!.proof.kind = 'test';
    const cases = [
      { name: 'C1', contract: base, ref: wanted },
      { name: 'E1 missing contract', contract: undefined, ref: fallback },
      { name: 'E1 invalid scene', contract: invalid, ref: fallback },
      { name: 'E1 non-scene proof', contract: nonSim, ref: fallback },
    ];
    for (const c of cases) {
      const dir = join(ctx.universeRoot, c.name, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-21T10:50:00Z');
      const row = { id, version, priority: 'P2', title: 'Visible rows', done, kind: 'implement', world: 'ops', route: 'goal', why: 'test', status: 'routed', attempts: 0, at: now.toISOString(), triedHosts: [], ...(c.contract ? { contract: c.contract } : {}) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: { 17: { pr: 17, state: 'merged', cell: id, version, world: 'ops', at: now.toISOString() } } }));
      const item = { id, status: 'yellow', priority: 'P2', title: 'Visible rows', doneCriterion: done, ...(c.contract ? { contract: c.contract } : {}) };
      const writes: string[] = [];
      const ports: ConductorPorts = {
        boards: () => [version], boardList: () => [item], boardSet: (cell, v, text) => { if (cell === id && v === version) writes.push(text); return true; },
        throughput: () => ({ lands: null, target: null }), brain: async () => 'Make rows visible.', hosts: () => [],
        accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: false, detail: 'unexpected' }), readBatch: () => null,
        pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
      };
      const d = { dir, now, runId: 'scene', policy: loadFleetConductorPolicy(), ports };
      const tick = await walkConductorGraph(d);
      const goal = readLedger(d).goals[id]?.goal ?? '';
      const expected = `${done} · 완료 증거 명령: eln sim run ${c.ref} --cell ${id} (sim 장면 PR #17 · 착지 뒤 유효)`;
      const checks = [
        { label: `${c.name} goal new`, expected: `sim new ${c.ref} --title`, observed: goal.match(/sim new \S+ --title/u)?.[0] ?? '(no sim new command)' },
        { label: `${c.name} goal run`, expected: `sim run ${c.ref} --cell ${id}`, observed: goal.match(/sim run \S+ --cell [A-Z0-9-]+/u)?.[0] ?? '(no sim run command)' },
        { label: `${c.name} evidence`, expected, observed: writes[0] ?? '(no board write)' },
        { label: `${c.name} U1 real tick`, expected: 'done', observed: tick.terminal },
      ];
      for (const check of checks) {
        ctx.recorder.event('conductor.check', check);
        if (check.expected !== check.observed) return { ok: false, diff: `${check.label}: expected ${JSON.stringify(check.expected)}, observed ${JSON.stringify(check.observed)}.` };
      }
    }
    return { ok: true };
  },
}];
