// GOAL-FAIL-STRUCT-CF1EA53FA7FC3771F696-684-PROOF — in-queue waits are classified, not unclassified refusals.
//
// Failure CF1EA53F (2026-12-22, x3 → STRUCTURAL): TRAIN-MANAGER answered back-pressure with `in-queue`
// (121 rows / 30 PRs; #48838 #48872 #48873 #49510 #49769 #49778 #49786 #49789 #49831 #49855 #49856 #49859),
// and both landing organs counted that line as the #1 unclassified-refusal class, re-entering the failure
// inbox as a repeated failure. The cause removal is #50284 (LANDING-WAITS-NOT-REFUSALS, merged
// 2026-12-22T04:01:06Z, canon reroot #50839): one WaitRule for the audit and the train manager, with a
// train-queue wait owned by TRAIN-MANAGER matching `in-queue`.
//
// This scene drives both real entry points (runAudit, managerLedgerTick) over the ledger shapes of that
// day and asserts the failure line can no longer be born: no refusal class, no counts, no decisions, no
// escalation, and a named train-queue wait line instead.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { AuditRow } from '../../../kit/landing-audit/index.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';

const NOW = Date.parse('2026-12-22T03:06:00Z');
const at = (min: number, now = NOW) => new Date(now - min * 60_000).toISOString();
const head = (n: number) => (1000 + n).toString(16).padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-CF1EA53FA7FC3771F696-684-PROOF',
    title: 'in-queue lines are a train-queue wait owned by TRAIN-MANAGER, never an unclassified refusal',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'waits-684-'));
      const prev = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root;
      const mail: string[][] = [];
      try {
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        for (const f of ['ledger.jsonl', 'train.jsonl']) writeFileSync(join(root, 'land-graph', f), '');
        const write = (file: 'ledger' | 'train', ...rows: object[]) =>
          appendFileSync(join(root, 'land-graph', file + '.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''));
        const queued = (pr: number, min: number) => ({ at: at(min), event: 'train.parked', pr, head: head(pr), jobKey: 'cheap-check-4b51c724cad0952b', why: 'hold: cheap-check-4b51c724cad0952b queued' });
        const inQueue = (pr: number, min: number) => ({ at: at(min), event: 'train.green-intake-skip', pr, head: head(pr), why: 'in-queue' });
        // The CF1EA53F shape: the twelve PRs the snapshot named, each answered in-queue twice that day.
        const prs = [48838, 48872, 48873, 49510, 49769, 49778, 49786, 49789, 49831, 49855, 49856, 49859];
        write('train', ...prs.flatMap(pr => [inQueue(pr, 25), inQueue(pr, 3)]), queued(1, 20));

        const audit = () => runAudit({ stateRoot: root, nowMs: NOW, branchOf: () => null, run: argv => { mail.push([...argv]); return { rc: 0, out: '' }; } }) as AuditRow;
        const row = audit();
        const acted: string[] = [];
        const tick = await managerLedgerTick(root, new Date(NOW), new Proxy({}, { get: (_, door) => async () => { acted.push(String(door)); return 'recorded'; } }) as never);
        ctx.recorder.event('waits-classified', {
          total: row.total,
          waits: row.waits?.map(w => [w.id, w.owner, w.count, w.oldest.pr, w.oldest.min, w.over]),
        });

        // Check each shipped reader independently before comparing their results: agreement alone
        // could hide the same regression in both readers.
        assert.equal(row.total, 0, `audit expected 0 refusals for in-queue, observed ${row.total}`);
        assert.deepEqual(tick.counts, [], `train manager expected no refusal counts for in-queue, observed ${JSON.stringify(tick.counts)}`);
        const managerLine = tick.waits?.find(w => w.id === 'train-queue');
        assert.equal(managerLine?.count, prs.length, `train manager expected ${prs.length} train-queue waits, observed ${managerLine?.count ?? 'no train-queue line'}`);
        assert.equal(managerLine?.owner, 'TRAIN-MANAGER', `train-queue owner expected TRAIN-MANAGER, observed ${managerLine?.owner ?? 'none'}`);
        assert.deepEqual(acted, [], `train manager expected no actions, observed ${JSON.stringify(acted)}`);

        // No refusal anywhere: neither organ sees a first class, counts, decisions or escalation from in-queue lines.
        assert.equal(row.total, 0);
        assert.equal(row.first, null);
        assert.equal(row.escalate, null);
        assert.deepEqual(row.acts, []);
        assert.deepEqual(tick.counts, []);
        assert.deepEqual(tick.decisions, []);

        // Both organs name it one wait line, owned by TRAIN-MANAGER — so no unclassified-refusal re-entry to the failure inbox.
        const line = row.waits?.find(w => w.id === 'train-queue');
        assert.ok(line, 'train-queue wait line exists');
        assert.equal(line!.owner, 'TRAIN-MANAGER');
        // Wait counts are unique PRs (the landed parent scene counts 2 rows/draft as 3), so twelve PRs = 12.
        assert.equal(line!.count, prs.length);
        assert.equal(line!.oldest.pr, 48838);
        assert.equal(line!.oldest.min, 25);
        assert.equal(line!.over, 0);
        assert.deepEqual(tick.waits, row.waits!);

        // Nothing over target while the queue is healthy back-pressure: no owner mail.
        assert.deepEqual(mail, []);
        return { ok: true };
      } catch (err) {
        return simWorldFailure(String(err), 'in-queue must stay a train-queue wait, not an unclassified refusal');
      } finally {
        if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
