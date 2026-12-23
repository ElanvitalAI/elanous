// Eight synthetic hand outcomes with real desk jobs and pregate receipts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { compareHandSystem, registerHandVerdict, wholeDeskVerdict } from '../../../land-graph/train/hand-compare.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COMPARE-READS-THE-WHOLE-VERDICT', title: 'Compare the complete same-head system verdict',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'compare'); mkdirSync(root, { recursive: true });
    const store = liveDeskStore(root), kinds = loadJobKinds(), now = new Date('2026-12-23T12:00:00Z');
    const main = 'a'.repeat(40);
    const cases = [[50843, '1', 'red'], [50834, '2', 'red'], [50859, '3', 'red'],
      [51256, '4', 'pending'], [51256, '5', 'pending'], [51261, '6', 'pending'], [51261, '7', 'pending'], [51221, '8', 'green']] as const;
    const rows: Record<string, unknown>[] = [];
    for (const [pr, digit, verdict] of cases) {
      const head = digit.repeat(40);
      const row = registerHandVerdict({ pr, head, main, verdict: 'red', source: 'hand', now, samplePct: 100 }, () => ({ store, kinds, submit }));
      rows.push(row as unknown as Record<string, unknown>);
      const cheap = store.read(row.job!)!, path = join(root, `cheap-${digit}.json`);
      writeFileSync(path, JSON.stringify({ key: cheap.key, attempt: cheap.attempt, head, main, rc: 0, verdict: 'GREEN', failures: [] }));
      store.write({ ...cheap, status: 'done', result: { rc: 0, receiptPath: path } });
      const pregate = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: String(pr), head } }, now.getTime()).job;
      if (verdict !== 'pending') {
        const receipt = join(root, `pregate-${digit}.json`), rc = verdict === 'red' ? 1 : 0;
        writeFileSync(receipt, JSON.stringify({ pr, head, measuredMain: main, status: rc ? 'RED' : 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'changed-tsc', exit: rc }] }));
        store.write({ ...pregate, status: 'done', result: { rc, receiptPath: receipt } });
      }
    }
    const report = compareHandSystem(rows, (pr, head, base) => wholeDeskVerdict(store, pr, head, base));
    const actual = { disagreement: report.systemGreenHandRed.map(p => p.pr), pending: report.pending, pairs: report.pairs, agree: report.agree };
    const expected = { disagreement: [51221], pending: 4, pairs: 4, agree: 3 };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'whole verdict mismatch', diff: JSON.stringify(actual) };
    return { ok: true };
  },
}];
