import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { foldStageTable, metMap } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48699-PROOF', title: 'Missing pressure and landing evidence',
  async run({ universeRoot: root }) {
    const nowMs = Date.parse('2026-12-20T17:30:00Z');
    const policy = loadStageCapacity(undefined, undefined, root);
    const fold = (running: number | null) => foldStageTable({
      claimable: null, handsWorking: null, handsLive: null, idleWithWork: null, submitsPerHour: null,
      pregateWaiting: 4, pregateRoom: 5, pregateGreensPerHour: 500, pregateRedsPerHour: null,
      reviewRequestsPerHour: null, reviewResultsPerHour: null, trainTakenPerHour: null, landsPerHour: 50,
      flow: { pregate: { running } },
      window: { taken: null, landed: null, reviewResults: null, reviewPassed: null,
        pregateDone: null, pregateGreen: null, submits: null, handsWorkingMean: null },
      reviewers: null,
    }, 10, policy, nowMs);
    const unknown = fold(null);
    const row = unknown.stages.find(s => s.id === 'pregate');
    if (row?.below !== false || row.overload !== null || row.red !== null || 'stage_pregate' in metMap(unknown))
      return { ok: false, reason: 'Missing running count appeared green', diff: JSON.stringify(row) };
    const restored = fold(2);
    const red = restored.stages.find(s => s.id === 'pregate');
    if (!red?.red || red.overload !== 1 || restored.verdict.front !== 'pregate')
      return { ok: false, reason: 'Restored running count missed overload', diff: JSON.stringify(red) };
    writeTable(root, restored);
    const audit = runAudit({ stateRoot: root, nowMs, run: null });
    if (!('reason' in audit) || audit.reason !== 'ledger-absent' || readAudits(root).length)
      return { ok: false, reason: 'Board replaced missing landing ledgers', diff: JSON.stringify(audit) };
    return { ok: true };
  },
}];
