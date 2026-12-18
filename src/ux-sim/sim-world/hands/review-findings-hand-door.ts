// The real HQ door and repair-cell pass share the review ledger; no shadow implementation.
import { hostname } from 'node:os';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';
import { latestMustFix, loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FINDINGS-HAND-DOOR',
  title: 'Remote hand receives the exact latest review and the repair cell preserves it',
  async run(ctx) {
    const pr = 47777, head = 'a'.repeat(40), old = 'b'.repeat(40);
    const finding = '  First must-fix\nsecond line  ';
    const row = (h: string, must: string[]) => JSON.stringify({ phase: 'result', meta: { pr, head: h, reviewed: true, must } });
    const ledger = [row(head, ['stale finding']), row(old, ['wrong head']), row(head, [finding])].join('\n');
    const read = (h: string, text = ledger) => runHqToolDoor('review_findings', {
      argsB64: Buffer.from(JSON.stringify({ pr, head: h })).toString('base64'),
    }, { env: { ELANOUS_TRACK: 'HAND-17', ELANOUS_REMOTE_HOST: hostname() }, reviewLedger: () => text });
    const door = await read(head);
    const expected = { ok: true, result: { pr, head, findings: [finding] } };
    if (door.exit !== 0 || JSON.stringify(door.answer) !== JSON.stringify(expected))
      return { ok: false, reason: 'remote review findings mismatch', diff: JSON.stringify({ door, expected }) };
    const absent = await read('c'.repeat(40));
    if (absent.exit !== 0 || absent.answer.ok !== false || !('error' in absent.answer) || !String(absent.answer.error).includes('no completed'))
      return { ok: false, reason: 'missing review did not explain its absence', diff: JSON.stringify(absent) };
    const clean = await read(head, `${ledger}\n${row(head, [])}`);
    if (clean.answer.ok !== false) return { ok: false, reason: 'clean latest review returned stale findings', diff: JSON.stringify(clean) };
    const p: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'reviewed change', author: 'gone', files: ['src/a.ts'], headRef: 'sim/review' };
    const decisions: TickResult['decisions'] = [{ pr, head, action: 'refuse', cls: 'review-must-fix', why: 'review failed', next: { owner: 'COS', action: 'repair' } }];
    const cells: ChecklistAddInput[] = [];
    const tick = repairCellPass({ policy: loadRepairCellPolicy, board: () => ({ version: '9.9.9', ids: new Set<string>() }),
      add: (_v, input) => { cells.push(input); }, mustFix: (n, h) => latestMustFix(ledger, n, h),
    }, decisions, new Map([[pr, p]]), [], true);
    if (tick.outcomes[0]?.action !== 'added' || !cells[0]?.body?.includes(`<<< must-fix 1\n${finding}\n>>> must-fix 1`))
      return { ok: false, reason: 'repair cell lost verbatim findings', diff: JSON.stringify({ tick, body: cells[0]?.body }) };
    ctx.recorder.event('review-findings-hand-door', { pr, head, findings: 1, cell: cells[0].id });
    return { ok: true };
  },
}];
