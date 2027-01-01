// Exercise the shipped harvest entry point against synthetic batch responses in an isolated universe.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as pinned } from './goal-fu-recovery-e4713d6cee1547275513-19972-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-E4713D6CEE1547275513-19972-REST-OPEN',
  title: 'Recovery harvest evidence and fail-closed coverage',
  async run(ctx) {
    const scene = pinned.find(s => s.id === 'GOAL-FU-RECOVERY-E4713D6CEE1547275513-19972-PROOF');
    if (!scene) return simWorldFailure('pinned recovery scene missing');
    const result = await scene.run(ctx);
    ctx.recorder.event('recovery.pinned', { ok: result.ok });
    if (!result.ok) return result;
    if (!ctx.universeRoot) return simWorldFailure('isolated universe root missing');
    const root = mkdtempSync(join(ctx.universeRoot, 'recovery-invalid-'));
    try {
      const cases: ReadonlyArray<readonly [string, string | null | Error]> = [
        ['missing', null],
        ['unreadable', new Error('batch unreadable')],
        ['broken-json', '{broken'],
        ['empty-record', '{}'],
        ['missing-state', JSON.stringify({ envelopes: [{ id: 'G', summary: 'repair-diff-refused' }] })],
        ['missing-reference', JSON.stringify({ envelopes: [{ state: 'done', summary: 'repair-diff-refused' }] })],
      ];
      for (const [name, response] of cases) {
        const caseRoot = join(root, name);
        const dir = join(caseRoot, 'agents', 'fleet');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
          goals: { G: { id: 'G', title: 'G', done: '', batch: 'b', status: 'placed' } },
          batches: { b: { id: 'b', goals: ['G'], executionPath: 'subagent', state: 'placed', host: 'spot-1' } },
        }));
        const ports: Partial<ConductorPorts> = {
          hosts: () => ['spot-1'], proposalSnapshot: () => [],
          readBatch: () => { if (response instanceof Error) throw response; return response; },
        };
        let threw = false;
        try {
          nodeHarvest({ dir, policy: loadFleetConductorPolicy(), runId: 'invalid', now: new Date('2026-12-30T00:00:00Z'), ports: ports as ConductorPorts });
        } catch (error) {
          if (error !== response) throw error;
          threw = true;
        }
        const status = readLedger({ dir }).goals.G?.status;
        const rows = failures(caseRoot);
        ctx.recorder.event('recovery.invalid', { name, threw, status: status ?? null, rows: rows.length });
        if (!status || ['done', 'passed', '0'].includes(status)) return simWorldFailure(`${name}: expected an unfinished status, got ${String(status)}`);
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
