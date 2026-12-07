// Stage 4 done-when uses synthetic land receipts and the actual release board door in an isolated universe.
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { appendJsonl, missingOrgansPath } from '../../../kit/elan-resident/contract.js';
import { measureDevTaskLandings, registerLiveDevTaskGap } from '../../../kit/elan-organ/dev-task.js';
import { appendLedger, readLedger } from '../../../land-graph/land-graph.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-DEV-TASK',
  title: 'Measure ten development cells and register a recorded capability gap',
  async run(ctx) {
    const root = ctx.universeRoot;
    const at = '2026-12-06T12:00:00.000Z';
    const cohort = Array.from({ length: 10 }, (_, i) => ({ cell: `SIM-CODE-${i + 1}`, prs: [101 + i] }));
    const receipt = { at, mode: 'live', event: 'landed', head: 'a'.repeat(40) } as const;
    ctx.recorder.step('Read landing outcomes for the ten submitted cells');
    for (const { prs: [pr] } of cohort.slice(0, 6)) appendLedger(root, { ...receipt, pr: pr! });
    appendLedger(root, { ...receipt, pr: 101 }); // duplicate delivery
    appendLedger(root, { ...receipt, pr: 109, mode: 'shadow' });
    appendLedger(root, { ...receipt, pr: 110, event: 'refused' });
    appendLedger(root, { ...receipt, pr: 999 }); // unrelated PR
    const six = measureDevTaskLandings(cohort, readLedger(root));
    appendLedger(root, { ...receipt, pr: 107 });
    const seven = measureDevTaskLandings(cohort, readLedger(root));
    ctx.recorder.event('dev-task.landing-cohort', { six, seven });

    ctx.recorder.step('Register the missing verification organ once, including across board versions');
    const prior = getElanousConfigDirOverride();
    const priorSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const gap = {
        at, agent: 'organ:dev-mission', organ: 'verb:verify', kpi: 'terms',
        why: 'Verification body unavailable', source: 'organ',
      };
      appendJsonl(missingOrgansPath(root), gap);
      const registered = registerLiveDevTaskGap(root, '9.9.1');
      appendJsonl(missingOrgansPath(root), gap);
      const replayed = registerLiveDevTaskGap(root, '9.9.2');
      const cells = listChecklist('9.9.1').items;
      const duplicateCells = listChecklist('9.9.2').items;
      const cell = cells[0];
      ctx.recorder.event('dev-task.missing-organ-board', { registered, replayed, cell: cell?.id });
      const checks = [
        { name: 'Six live landings miss the threshold', ok: six.submitted === 10 && six.landed === 6 && !six.passed, observed: six },
        { name: 'Seven live landings meet the threshold', ok: seven.submitted === 10 && seven.landed === 7 && seven.passed, observed: seven },
        { name: 'Board holds one actionable cell for the recorded gap', ok: registered.status === 'registered' &&
          cells.length === 1 && cell?.id === registered.cell && cell.dispatchKind === 'code' && cell.status === 'yellow' &&
          cell.source?.includes(gap.why) === true && replayed.status === 'idle' && duplicateCells.length === 0, observed: { registered, replayed, cell } },
      ];
      for (const check of checks) ctx.recorder.event('done-when', check);
      const failed = checks.find(check => !check.ok);
      return failed ? { ok: false, reason: failed.name, diff: JSON.stringify(failed.observed) } : { ok: true };
    } finally {
      if (prior) setElanousConfigDir(prior, priorSource);
      else resetElanousConfigDir();
    }
  },
}];
