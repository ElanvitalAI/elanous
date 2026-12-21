import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-TICK-FINISHER-BUDGET-SIGNAL-FU-PROOF',
  title: 'Expiry stops repair reads and preserves completed landing signals',
  async run(ctx) {
    const failures: string[] = [];
    // The last 60s of the 300s budget are reserved for an in-flight call.
    for (const { phase, retargetMs, policyMs, expected } of [
      { phase: 'before', retargetMs: 239_999, policyMs: 0, expected: 'land 1,retarget 2,signal 1/1,policy,board' },
      { phase: 'policy', retargetMs: 239_999, policyMs: 1, expected: 'land 1,retarget 2,signal 1/1,policy' },
      { phase: 'retarget', retargetMs: 240_000, policyMs: 0, expected: 'land 1,retarget 2,signal 1/1' },
    ]) {
      const root = join(ctx.universeRoot, phase);
      mkdirSync(root, { recursive: true });
      const org = join(root, 'federation.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const prs: PrInfo[] = [1, 2].map(number => ({
        number, head: String(number).repeat(40), headRef: 'branch-' + number, base: number === 1 ? 'main' : 'branch-1',
        draft: false, state: 'OPEN', title: 'Change ' + number, author: 'HAND-1', files: ['src/f' + number + '.ts'],
      }));
      let clock = 0;
      let merged = false;
      const calls: string[] = [];
      const deps: LandDeps = {
        stateRoot: root, org: { path: org }, mode: 'live', slots: 2,
        now: () => new Date(Date.parse('2026-12-19T00:00:00Z') + clock), clock: () => clock,
        listPrs: async () => prs,
        prNow: async n => merged && n === 1 ? { ...prs[0]!, state: 'MERGED' } : prs.find(p => p.number === n) ?? null,
        receipt: (n, head) => ({ dir: root, rawDir: root, host: 'h1', head, focused: ['src/f' + n + '.test.ts'],
          focusedExit: 0, focusedBaseline: { mine: 0, onMain: 0, newFailures: [] } }),
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        post: () => {}, record: () => {},
        land: async p => { calls.push('land ' + p.number); merged = true; return { rc: 0, text: 'MERGED' }; },
        retargetToMain: p => { calls.push('retarget ' + p.number); clock += retargetMs; return { ok: true }; },
        stageSignal: (tick, rows) => {
          // Ignore the initial queue snapshot. Capture the completed PR and its ledger row together.
          if (!tick.landed.length && !rows.length) return;
          calls.push('signal ' + tick.landed.join() + '/' + rows.filter(r => r.event === 'landed').map(r => r.pr).join());
        },
        repairCell: {
          policy: () => {
            calls.push('policy');
            clock += policyMs;
            return { perTickMax: 1, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'TC' }, classes: {} };
          },
          board: () => { calls.push('board'); return { version: '0.4.23', ids: new Set() }; },
          add: () => { calls.push('add'); },
        },
      };
      const result = await tickLand(deps);
      if (result.error) return simWorldFailure(result.error);
      const { phases } = JSON.parse(readFileSync(join(root, 'land-graph/last-tick.json'), 'utf8'));
      ctx.recorder.event(phase, { calls, phases });
      if (calls.join() !== expected || result.landed.join() !== '1' || phases.signalCalls !== 1) {
        failures.push(phase + ' expected ' + expected + ' observed ' + JSON.stringify({ calls, landed: result.landed, phases }));
      }
    }
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];
