import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { prMetaCachePath } from '../../../land-graph/pr-binding.js';
import { liveGreenTriageBinding, parseMergeLog } from '../../../release-loop/green-triage.js';
import { liveCellLanes } from '../../../steward/space/sources.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-YELLOW-OFF-POOL',
  title: 'Only fresh work reaches the maker from the December 18 roster',
  async run(ctx) {
    const roster = [
      ['DESKTOP-MAIN-BUNDLE-BUN-IMPORT', 47784],
      ['CUSTOMER-NAME-RECEIPT-CANONICAL', 46869],
      ['GRANT-BADGE-JOB-LIMITS', 47098],
    ] as const;
    const cache = prMetaCachePath(ctx.universeRoot);
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, JSON.stringify(Object.fromEntries(roster.map(([id, pr]) =>
      [pr, { title: 'fix: ' + id, body: 'Cell: ' + id }]))));
    const cells = [
      ...roster.map(([id, pr]) => ({ id, evidence: pr === 47098 ? 'PR #47098 ⏎ merged #47098' : 'PR #' + pr })),
      { id: 'FRESH', evidence: '' },
    ].map(cell => ({ ...cell, title: cell.id, status: 'yellow', priority: 'P0' as const, updatedAt: '2026-12-18T00:00:00Z' }));
    const lanes = liveCellLanes('0.4.20', cells, { triage: {
      merged: parseMergeLog(roster.map(([id, pr]) => `${'a'.repeat(40)}\tfix: ${id} (#${pr})`).join('\n')),
      greenLanes: ['46869-abcdef012345-green.json'],
      binding: liveGreenTriageBinding(ctx.universeRoot),
    } });
    const claims: string[] = [];
    const deps: WorkNextDeps = {
      version: '0.4.20', now: () => Date.parse('2026-12-19T00:00:00Z'),
      cells: () => cells, lanes: () => lanes, rosterRank: () => new Map(cells.map((c, i) => [c.id, i])),
      scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
      swap: id => { claims.push(id); return { outcome: 'swapped' }; },
    };
    const named = roster.map(([targetCell]) => workNext('HAND-1', deps, { targetCell }).code);
    const pool = workNext('HAND-1', deps).code;
    const observed = { lanes: cells.map(c => lanes.cells[c.id] ?? 'supply'), named, pool, claims };
    ctx.recorder.event('work.next', observed);
    ctx.recorder.event('simkit.metric', { claims: claims.length, rejected: named.filter(code => code === 3).length });
    const expected = { lanes: ['evidence', 'judge', 'evidence', 'supply'], named: [3, 3, 3], pool: 0, claims: ['FRESH'] };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true } : simWorldFailure(JSON.stringify({ expected, observed }), 'Incorrect landed-yellow routing');
  },
}];
