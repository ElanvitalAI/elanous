import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TICK-FINISHER-BUDGET-SIGNAL-FU',
  title: 'Stop repair work at budget expiry and preserve completed land signals',
  async run(ctx) {
    const failures: string[] = [];
    for (const phase of ['policy', 'retarget']) {
      const root = join(ctx.universeRoot, phase);
      mkdirSync(root, { recursive: true });
      const org = join(root, 'federation.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const prs: PrInfo[] = phase === 'policy' ? [] : [1, 2].map(number => ({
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
        retargetToMain: p => { calls.push('retarget ' + p.number); clock += 240_000; return { ok: true }; },
        stageSignal: (tick, rows) => {
          calls.push('signal ' + tick.landed.join() + '/' + rows.filter(r => r.event === 'landed').map(r => r.pr).join());
        },
        repairCell: {
          policy: () => {
            calls.push('policy');
            clock += 240_000;
            return { perTickMax: 1, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'TC' }, classes: {} };
          },
          board: () => { calls.push('board'); clock += 70_000; return { version: '0.4.20', ids: new Set() }; },
          add: () => { calls.push('add'); },
        },
      };
      const result = await tickLand(deps);
      if (result.error) return simWorldFailure(result.error);
      const { phases } = JSON.parse(readFileSync(join(root, 'land-graph/last-tick.json'), 'utf8'));
      ctx.recorder.event(phase, { calls, phases });
      const expected = phase === 'policy' ? 'signal /,policy' : 'signal /,land 1,retarget 2,signal 1/1';
      if (calls.join() !== expected || phases.finisherMs !== 240_000 || phases.signalCalls !== 1) {
        failures.push(phase + ' observed ' + JSON.stringify({ calls, ms: phases.finisherMs }));
      }
    }
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];
