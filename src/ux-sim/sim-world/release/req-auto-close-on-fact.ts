// One production requirement tick over a synthetic board and origin/main log.
import { emptyStore, readStore, requirementStorePath, seedRequirements, writeStore } from '../../../op-requirements/requirement-loop.js';
import { p0ClosureCell, runRequirementTurnEnd } from '../../../op-requirements/turn-end.js';
import { parseMergeLog } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REQ-AUTO-CLOSE-ON-FACT',
  title: 'Merged repair PRs and finished repair cells close their P0 requirements on the next tick',
  async run(ctx) {
    const version = '0.4.7';
    const seat = 'OP';
    const now = new Date('2026-12-04T21:00:00Z');
    const path = requirementStorePath(ctx.universeRoot, seat);
    const store = emptyStore();
    const cases = [
      { pr: 101, prState: 'MERGED', status: 'yellow', evidence: 'pr:101' },
      { pr: 102, prState: 'OPEN', status: 'done', evidence: 'checklist:LAND-REPAIR-102:done' },
      { pr: 103, prState: 'CLOSED', status: 'done', evidence: 'checklist:LAND-REPAIR-103:done' },
      { pr: 104, prState: 'CLOSED', status: 'yellow', evidence: null },
    ] as const;
    const board = cases.map(row => ({
      version, id: `LAND-REPAIR-${row.pr}`, title: `Repair PR ${row.pr}`, source: `PR #${row.pr}`, status: row.status,
    }));
    seedRequirements(store, { p0Cells: board.map(item => ({ ...item, status: 'yellow' })) }, now.toISOString());
    writeStore(path, store);
    for (const row of cases) ctx.recorder.event('requirement.synthetic-fact', row);
    const gitLog = cases.filter(row => row.prState === 'MERGED')
      .map(row => `${String(row.pr).padStart(40, '0')}\tLand repair (#${row.pr})`).join('\n');
    const evidenceById = new Map<string, unknown>();
    await runRequirementTurnEnd({
      seat, humanTurn: null, now: () => now, stateRoot: () => ctx.universeRoot,
      gather: async () => ({
        seed: { p0ClosureFacts: { cells: board.map(item => p0ClosureCell(version, item)), mergedPrs: new Set(parseMergeLog(gitLog).keys()) } },
        waitState: () => 'none',
      }),
      startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle' }),
      log: (_category, event, data) => {
        if (event !== 'closed') return;
        ctx.recorder.event('requirement.closed', data);
        evidenceById.set(String(data.requirementId), data.evidence);
      },
    });
    const rows = readStore(path).requirements;
    for (const row of cases) {
      const id = `p0:${version}:LAND-REPAIR-${row.pr}`;
      const persisted = rows.find(requirement => requirement.id === id);
      const evidence = persisted?.evidence;
      const ref = evidence?.kind === 'pr' ? `pr:${evidence.number}`
        : evidence?.kind === 'checklist' ? `checklist:${evidence.cellId}:${evidence.status}` : null;
      if (persisted?.status !== (row.evidence ? 'closed' : 'open')
        || ref !== row.evidence || (evidenceById.get(id) ?? null) !== row.evidence) {
        return { ok: false, diff: `Unexpected next-tick ledger or evidence for ${id}: ${JSON.stringify(persisted)}` };
      }
    }
    return { ok: true };
  },
}];
