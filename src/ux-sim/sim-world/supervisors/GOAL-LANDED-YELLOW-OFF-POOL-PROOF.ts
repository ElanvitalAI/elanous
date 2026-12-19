import { liveCellLanes } from '../../../steward/space/sources.js';
import { parseMergeLog } from '../../../release-loop/green-triage.js';
import { workNext } from '../../../steward/space/work-next.js';

export const simWorldScenarios = [{
  id: 'GOAL-LANDED-YELLOW-OFF-POOL-PROOF',
  title: 'Landed yellow is not a fresh work-next claim',
  run() {
    const cells = [
      { id: 'LANDED', title: 'landed', status: 'yellow', updatedAt: '2026-11-01T00:00:00Z', evidence: 'PR #40000 merged' },
      { id: 'FRESH', title: 'fresh', status: 'yellow', updatedAt: '2026-11-02T00:00:00Z', evidence: '' },
    ];
    const lanes = liveCellLanes('0.4.20', cells, { triage: { merged: parseMergeLog(`${'a'.repeat(40)}\tfix: landed (#40000)`), greenLanes: [] } });
    const claimed: string[] = [];
    const result = workNext('HAND-1', {
      now: () => Date.parse('2026-12-01T03:00:00Z'), version: '0.4.20', cells: () => cells, lanes: () => lanes,
      scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
      swap: id => { claimed.push(id); return { outcome: 'swapped' as const }; },
    });
    const ok = lanes.cells.LANDED === 'evidence' && result.code === 0 && claimed.join(',') === 'FRESH';
    return ok ? { ok: true } : { ok: false, reason: 'wrong-claim', diff: JSON.stringify({ lane: lanes.cells.LANDED, code: result.code, claimed }) };
  },
}];
