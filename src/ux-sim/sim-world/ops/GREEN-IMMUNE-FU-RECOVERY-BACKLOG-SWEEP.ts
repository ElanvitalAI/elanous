import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { sweepRecoveryBacklog } from '../../../kit/failure-inbox/backlog.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { add } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP',
  title: 'Recovery backlog dispositions are written to each cell without closing repairs or duplicates',
  async run(ctx) {
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const version = '0.4.23';
      const now = '2026-12-24T00:00:00.000Z';
      const addCell = (id: string) => add(version, { id, title: id, status: 'yellow', updatedAt: now, updatedBy: 'sim' });
      const expected: Array<{ id: string; verdict: 'resolved' | 'duplicate' | 'repair' }> = [];
      for (const kind of ['resolved', 'duplicate', 'repair'] as const) for (let n = 0; n < 2; n++) {
        const failure = `${kind}-${n}`;
        const id = `FU-RECOVERY-${failure}`;
        addCell(id);
        const canonical = `CANONICAL-${n}`;
        if (kind === 'duplicate') addCell(canonical);
        const row = { id: failure, line: failure, kind: 'loop', ref: failure, count: 1, submitted: 1,
          status: kind === 'resolved' ? 'closed' : 'new',
          ...(kind === 'resolved' ? { closed: 2, proof: 'proof' } : {}),
          ...(kind === 'duplicate' ? { cell: canonical } : { cell: id }) };
        appendFileSync(join(ctx.universeRoot, 'failure-inbox.jsonl'), JSON.stringify(row) + '\n');
        expected.push({ id, verdict: kind });
      }
      const result = sweepRecoveryBacklog(version);
      const cells = listChecklist(version).items;
      for (const { id, verdict } of expected) {
        const found = result.find(row => row.cell === id);
        assert.equal(found?.verdict, verdict, `${id} disposition`);
        assert.notEqual(found?.outcome, 'deferred', `${id} write deferred: ${found?.error}`);
        const cell = cells.find(row => row.id === id)!;
        const lines = (cell.evidence ?? '').split('\n').filter(line => line.startsWith('[recovery-backlog] '));
        assert.equal(lines.length, 1, `${id} stored verdict row`);
        assert.equal(JSON.parse(lines[0]!.slice('[recovery-backlog] '.length)).verdict, verdict, `${id} stored verdict`);
        assert.equal(cell.status, verdict === 'resolved' ? 'done' : 'yellow', `${id} status`);
      }
      ctx.recorder.event('recovery.backlog', { count: expected.length });
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
