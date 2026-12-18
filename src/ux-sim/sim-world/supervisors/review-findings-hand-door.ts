// A remote hand reads the exact review, and the repair cell carries that same verbatim text.
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';
import { latestMustFix, loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-FINDINGS-HAND-DOOR',
  title: 'Remote hand gets exact head review findings and the repair cell preserves the original',
  async run(ctx) {
    const pr = 47777, head = 'a'.repeat(40), finding = '  First must-fix\nsecond line  ';
    const ledger = [
      JSON.stringify({ phase: 'result', meta: { pr, head, reviewed: true, must: [finding] } }),
      JSON.stringify({ phase: 'result', meta: { pr, head: 'b'.repeat(40), reviewed: true, must: ['wrong head'] } }),
    ].join('\n');
    const argsB64 = Buffer.from(JSON.stringify({ pr, head })).toString('base64');
    const door = await runHqToolDoor('review_findings', { argsB64 }, {
      env: { ELANOUS_TRACK: 'HAND-17', ELANOUS_REMOTE_HOST: 'sim-host' }, reviewLedger: () => ledger,
    });
    const expected = { ok: true, result: { pr, head, findings: [finding] } };
    if (door.exit !== 0 || JSON.stringify(door.answer) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'review findings mismatch', diff: `remote door: ${JSON.stringify(door)}; expected ${JSON.stringify(expected)}` };
    }
    const p: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'reviewed change', author: 'gone', files: ['src/a.ts'], headRef: 'sim/review' };
    const decisions: TickResult['decisions'] = [{ pr, head, action: 'refuse', cls: 'review-must-fix', why: 'review failed', next: { owner: 'COS', action: 'repair' } }];
    const cells: ChecklistAddInput[] = [];
    const tick = repairCellPass({ policy: loadRepairCellPolicy, board: () => ({ version: '9.9.9', ids: new Set<string>() }),
      add: (_v, input) => { cells.push(input); }, mustFix: (n, h) => latestMustFix(ledger, n, h),
    }, decisions, new Map([[pr, p]]), [], true);
    if (tick.outcomes[0]?.action !== 'added' || !cells[0]?.body?.includes(`<<< must-fix 1\n${finding}\n>>> must-fix 1`)) {
      return { ok: false, reason: 'repair cell lost findings', diff: `tick=${JSON.stringify(tick)} body=${JSON.stringify(cells[0]?.body)}` };
    }
    ctx.recorder.event('review-findings-hand-door', { pr, head, findings: 1, cell: cells[0].id });
    return { ok: true };
  },
}];
