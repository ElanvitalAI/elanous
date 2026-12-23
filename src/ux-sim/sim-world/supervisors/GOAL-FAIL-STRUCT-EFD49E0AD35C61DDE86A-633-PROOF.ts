// GOAL-FAIL-STRUCT-EFD49E0AD35C61DDE86A-633-PROOF — train.intake-skip rows never become an unclassified refusal.
//
// Failure EFD49E0AD35C61DDE86A-633 (x3 -> STRUCTURAL): resolveCars emitted skipped entries without `reason`
// (e.g. `{ pr, why: 'state MERGED' }`, `{ pr, why: 'state CLOSED' }`, `{ pr, why: 'draft' }`, or `{ pr, why, lane: 'receipt' }`),
// and `refusals.ts` fell back to `code = ev = 'train.intake-skip'`, creating an unclassified refusal to TRAIN-MANAGER
// (`train.intake-skip (207x/62PR): state MERGED`).
//
// This scene drives the real entry points (managerLedgerTick, runAudit) over the exact failure shape from the board
// and asserts `train.intake-skip` can no longer be born as an unclassified refusal.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { AuditRow } from '../../../kit/landing-audit/index.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';

const NOW = Date.parse('2026-12-23T08:00:00Z');
const at = (min: number, now = NOW) => new Date(now - min * 60_000).toISOString();
const head = (n: number) => (1000 + n).toString(16).padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-EFD49E0AD35C61DDE86A-633-PROOF',
    title: 'train.intake-skip rows are classified by their real cause or ignored when merged/closed, never unclassified-refusal train.intake-skip',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'intake-skip-633-'));
      const prev = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root;
      const mail: string[][] = [];
      const escalated: string[] = [];
      const executed: string[] = [];
      try {
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        for (const f of ['ledger.jsonl', 'train.jsonl']) writeFileSync(join(root, 'land-graph', f), '');
        const write = (file: 'ledger' | 'train', ...rows: object[]) =>
          appendFileSync(join(root, 'land-graph', file + '.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''));

        // Exact PRs from the board failure evidence, skipped with `state MERGED` (and no `reason`) across 18 sweeps (216 rows > 207).
        const mergedPrs = [43317, 48921, 49043, 49278, 49444, 49462, 49464, 49475, 49499, 49500, 49501, 49504];
        const sweeps = Array.from({ length: 18 }, (_, i) => ({
          at: at(50 - i * 2),
          event: 'train.intake-skip',
          skipped: mergedPrs.map(pr => ({ pr, why: 'state MERGED' })),
        }));
        // Also include `state CLOSED`, `draft` (without `reason`), and a real `lane: 'receipt'` skip (without `reason`).
        const extraSweeps = [
          { at: at(10), event: 'train.intake-skip', skipped: [{ pr: 49510, why: 'state CLOSED' }, { pr: 49511, why: 'draft' }] },
          { at: at(8), event: 'train.intake-skip', skipped: [{ pr: 49512, why: `no same-head GREEN receipt @${head(49512).slice(0, 12)}`, lane: 'receipt' }] },
        ];
        write('train', ...sweeps, ...extraSweeps);

        const row = runAudit({
          stateRoot: root,
          nowMs: NOW,
          branchOf: () => null,
          run: argv => { mail.push([...argv]); return { rc: 0, out: '' }; },
        }) as AuditRow;

        const tick = await managerLedgerTick(root, new Date(NOW), {
          async execute(task) { executed.push(`${task.reason}:${task.owner}`); return `req:${task.reason}`; },
          escalate(key, to) { escalated.push(`${key}:${to}`); return `esc:${key}`; },
        });

        ctx.recorder.event('intake-skip-classified', {
          auditTotal: row.total,
          counts: tick.counts.map(c => [c.code, c.count]),
          decisions: tick.decisions.map(d => [d.code, d.category, d.to]),
          waits: tick.waits.map(w => [w.id, w.count]),
        });

        // 1. Neither `train.intake-skip` nor any `unclassified-refusal` may appear.
        assert.equal(tick.counts.some(c => c.code === 'train.intake-skip'), false, 'train.intake-skip must not be counted as a refusal');
        assert.deepEqual(tick.decisions.filter(d => d.category === 'unclassified-refusal'), [], 'no unclassified-refusal decisions');

        // 2. `state MERGED` / `state CLOSED` / `draft` are not counted as refusals; only the real `lane: 'receipt'` skip is classified as `no-receipt` -> GATE-DESK.
        assert.deepEqual(tick.counts.map(c => [c.code, c.count]), [['no-receipt', 1]]);
        assert.deepEqual(tick.decisions.map(d => [d.code, d.category, d.to]), [['no-receipt', 'receipt', 'GATE-DESK']]);

        // 3. No prescription was written for `train.intake-skip`.
        const rxFile = join(root, 'land-graph', 'manager-prescriptions.jsonl');
        const rxText = existsSync(rxFile) ? readFileSync(rxFile, 'utf8') : '';
        assert.equal(rxText.includes('train.intake-skip'), false, 'no prescription for train.intake-skip');
        assert.deepEqual(escalated, []);
        assert.deepEqual(mail, []);
        assert.equal(row.total, 0);

        return { ok: true };
      } catch (err) {
        return simWorldFailure(String(err), 'train.intake-skip must not become an unclassified refusal');
      } finally {
        if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
