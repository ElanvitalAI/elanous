import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { workClaim } from '../../../kit/stage-ledger/work-claim.js';
import { prMetaCachePath } from '../../../land-graph/pr-binding.js';
import { liveGreenTriageBinding, parseMergeLog } from '../../../release-loop/green-triage.js';
import { liveCellLanes } from '../../../steward/space/sources.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LANDED-YELLOW-OFF-POOL-PROOF',
  title: 'Landed roster cells reach makers only as evidence or judge handoffs',
  async run(ctx) {
    const roster = [
      ['DESKTOP-MAIN-BUNDLE-BUN-IMPORT', 47784],
      ['CUSTOMER-NAME-RECEIPT-CANONICAL', 46869],
      ['GRANT-BADGE-JOB-LIMITS', 47098],
    ] as const;
    const cache = prMetaCachePath(ctx.universeRoot);
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, JSON.stringify(Object.fromEntries(roster.map(([id, pr]) =>
      [pr, { title: id, body: 'Cell: ' + id }]))));
    const cells = [
      ...roster.map(([id, pr]) => ({ id, evidence: pr === 47098 ? 'PR #47098 merged #47098' : 'PR #' + pr })),
      { id: 'FRESH', evidence: '' },
    ].map(c => ({ ...c, title: c.id, status: 'yellow', priority: 'P0' as const, updatedAt: '2026-12-18T00:00:00Z' }));
    const version = '0.4.23';
    const lanes = liveCellLanes(version, cells, { triage: {
      merged: parseMergeLog(roster.map(([id, pr]) => `${'a'.repeat(40)}\tfix: ${id} (#${pr})`).join('\n')),
      greenLanes: ['46869-abcdef012345-green.json'],
      binding: liveGreenTriageBinding(ctx.universeRoot),
    } });
    const claims: string[] = [];
    const deps: WorkNextDeps = {
      now: () => Date.parse('2026-12-19T00:00:00Z'), version, cells: () => cells, lanes: () => lanes,
      rosterRank: () => new Map(cells.map((c, i) => [c.id, i])),
      scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
      swap: id => { claims.push(id); return { outcome: 'swapped' }; },
    };
    const named = roster.map(([id]) => workClaim('HAND-1', id, deps));
    const held = workNext('HAND-1', { ...deps, cells: () => [{ ...cells[2]!, owner: 'HAND-1' }] });
    const pool = workNext('HAND-1', deps);
    const observed = { named: named.map(r => r.line), held: held.line, claims };
    ctx.recorder.event('work.next', observed);
    ctx.recorder.event('simkit.metric', { claims: claims.length, refused: named.filter(r => r.code === 3).length });
    const evidence = /attach evidence only.*request a verdict/;
    const ok = named.every((r, i) => r.code === 3 && (i === 1 ? /awaiting judge review/ : evidence).test(r.line))
      && held.code === 4 && evidence.test(held.line) && pool.code === 0 && claims.join(',') === 'FRESH';
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'Incorrect landed-yellow handoff');
  },
}];
