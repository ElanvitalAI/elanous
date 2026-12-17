import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PrFacts } from '../../../kit/pr-triage/index.js';
import { loadPolicy, missionHome, runPrTriageNode, type Ports } from '../../../kit/pr-triage/node.js';
import { nextLoopWindow } from '../../../loops/schedule-due.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-PR-TRIAGE-MISSION',
  title: 'BRD classifies open PRs A–F in four daily triage windows',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const trigger = readTriggerDecl('graphs/triggers/brd-pr-triage.yaml', resolve(import.meta.dir, '../../../..'));
    const policy = loadPolicy();
    assert.equal(policy.runsPerDay, 4);
    assert.equal(policy.protectRecentMin, 120);
    assert(trigger.cron);
    const end = Date.parse('2026-12-17T23:59:59Z');
    let now = Date.parse('2026-12-16T23:59:59Z');
    const pr = (n: number, extra: Partial<PrFacts>): PrFacts => ({
      pr: n, head: String(n).repeat(40), branch: 'fixture/' + n, title: 'Change ' + n, base: 'main',
      draft: false, body: '', labels: [], pushedAtMs: Date.parse('2026-12-16T12:00:00Z'),
      green: false, olderReceipt: false, review: null, redSteps: [], landRefusals: [],
      inMain: null, held: false, leasedBy: null, cell: 'CELL-' + n, owner: 'TC', ...extra,
    });
    const inMain = 'same patch-id as main commit abc1234';
    const closes: number[] = [];
    const mail: string[] = [];
    const ports: Ports = {
      now: () => now,
      facts: async () => [
        pr(1, { green: true, review: 'pass' }),
        pr(2, { olderReceipt: true }),
        pr(3, { redSteps: ['ratchet'] }),
        pr(4, { landRefusals: ['merge-conflict'] }),
        pr(5, { inMain, olderReceipt: true }), // E takes precedence over B
        pr(6, { draft: true, body: 'TODO:' }),
        pr(7, { inMain, pushedAtMs: now - 119 * 60_000 }),
        pr(8, { title: 'Change 5' }),
        pr(9, { inMain, leasedBy: 'UX', owner: 'UX' }),
      ],
      close(n, comment) {
        assert.match(comment, /same patch-id as main commit abc1234/);
        assert.match(comment, /branch is kept/);
        closes.push(n);
        return { ok: true };
      },
      mail(_root, key, _from, to) {
        if (key.startsWith('brd-pr-triage:D:')) mail.push(to);
        return { fresh: true };
      },
      door: () => ({ ok: true }),
    };
    // Replay the open snapshot across windows to exercise the persistent per-head ledger.
    for (;;) {
      const fire = nextLoopWindow(trigger.cron, now, end, 'UTC');
      if (fire === null) break;
      now = fire;
      for (const operation of ['observe', 'classify', 'judge', 'act']) {
        const result = await runPrTriageNode({ nodeInput: { operation }, input: { vars: { stateRoot } }, outputs: {} }, ports, policy);
        assert.equal(result.outcome, 'ok', operation);
        if (operation === 'act') ctx.recorder.event('triage.act', { at: new Date(now).toISOString(), ...result });
      }
    }
    const rows = (file: string) => readFileSync(join(missionHome(stateRoot), file), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { at: string; pr: number; cls: string; key: string });
    const log = rows('triage.jsonl');
    const windows = [...new Set(log.map(r => r.at))];
    assert.deepEqual(windows, [
      '2026-12-17T00:20:00.000Z', '2026-12-17T06:20:00.000Z',
      '2026-12-17T12:20:00.000Z', '2026-12-17T18:20:00.000Z',
    ]);
    for (const at of windows) {
      assert.deepEqual(log.filter(r => r.at === at).map(r => [r.pr, r.cls]), [
        [1, 'A'], [2, 'B'], [3, 'C'], [4, 'D'], [5, 'E'], [6, 'F'], [7, 'D'], [8, 'D'], [9, 'D'],
      ]);
    }
    assert.deepEqual(rows('outbox.jsonl').filter(r => r.cls !== 'D').map(r => r.key),
      ['A:1:' + '1'.repeat(40), 'B:2:' + '2'.repeat(40), 'C:3:' + '3'.repeat(40), 'E:5:' + '5'.repeat(40)]);
    assert.deepEqual(closes, [5]);
    assert.deepEqual(mail.sort(), ['TC', 'UX']);
    ctx.recorder.event('simkit.metric', { runs: windows.length, rows: log.length });
    return { ok: true };
  },
}];
