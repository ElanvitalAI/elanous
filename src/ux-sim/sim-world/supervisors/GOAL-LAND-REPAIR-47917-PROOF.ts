import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { failureIds, matchesRunnerBaseline, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mergeFixture, measureFailures } from './SMART-RECEIPT-GAPS-WIN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47917-PROOF',
  title: 'PR #47917 repairs RED scene failure matching, carried baseline waivers past unrelated receipts, and same-head green land ticks',
  async run(ctx) {
    const root = ctx.universeRoot;
    const f = mergeFixture(root);
    const pr = { number: 47917, head: f.oldHead, files: ['setup.ps1'] };
    const policy = runnerPolicy();

    // Core 1: distinct failing runs on the same RED scene ref do not share a failure identifier or carry a baseline waiver.
    assert.equal(failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: ['scene:desktop/s1'] })), undefined);
    const runA = JSON.stringify(['scene', 'desktop/s1', 's1', 1, 'legacy=fail', 'expected A']);
    const runB = JSON.stringify(['scene', 'desktop/s1', 's1', 1, 'legacy=fail', 'expected B']);
    const mainIds = failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: [runA] }));
    const topicIds = failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: [runB] }));
    assert.ok(mainIds && topicIds);
    assert.notDeepEqual(topicIds, mainIds);

    const base = f.git('merge-base', 'main', f.oldHead).trim();
    const journal = runnerJournal(root);
    mkdirSync(join(journal, '..'), { recursive: true });
    // ps1-encoding: not-ps1 fixture journal JSONL
    writeFileSync(journal, JSON.stringify({
      at: new Date().toISOString(),
      pr: pr.number,
      head: f.oldHead,
      attempt: 1,
      reason: 'fail',
      summary: '0 pass · 0 fail · 장면 1 RED',
      pair: {
        writer: 'win-receipt-runner',
        main: { head: base, base, hostKind: policy.host_tag, failures: mainIds },
        topic: { head: f.oldHead, base, hostKind: policy.host_tag, failures: topicIds },
      },
    }) + '\n');
    assert.equal(matchesRunnerBaseline(root, pr.number, f.oldHead, base), false);

    // Core 2: a valid baseline waiver survives an intermediate receipt for another patch across main merge.
    const carryRoot = join(root, 'carry');
    mkdirSync(carryRoot, { recursive: true });
    const cf = mergeFixture(carryRoot);
    await measureFailures(carryRoot, cf, pr.number, ['A']);
    const carryStore = winStore(carryRoot, cf.patch, undefined, cf.repo);
    carryStore.write({ pr: pr.number, head: cf.oldHead, result: 'waived', by: 'OP', baseline: true, reason: '기준선 실패 재현' });
    carryStore.write({ pr: pr.number, head: cf.changed, result: 'fail', host: 'sim', summary: '1 pass · 1 fail' });
    assert.equal(carryStore.decide({ ...pr, head: cf.newHead }), 'waived');
    assert.equal(carryStore.decide({ ...pr, head: cf.overlap }), 'missing');
    // A newer non-baseline waiver on the same head supersedes the earlier baseline waiver across main merge.
    carryStore.write({ pr: pr.number, head: cf.oldHead, result: 'waived', by: 'OP', reason: 'lab offline' });
    assert.equal(carryStore.decide({ ...pr, head: cf.newHead }), 'missing');
    // Exact PASS vs latest FAIL uses exact.patchId when checking forward carry.
    cf.git('checkout', '-q', '--detach', cf.oldHead);
    mkdirSync(join(cf.repo, 'docs/conductor'), { recursive: true });
    const docsHead = cf.commit('docs/conductor/notes.md', 'docs only\\n');
    carryStore.write({ pr: pr.number + 1, head: cf.oldHead, result: 'pass', host: 'sim', summary: '1 pass · 0 fail' });
    carryStore.write({ pr: pr.number + 1, head: cf.changed, result: 'fail', host: 'sim', summary: '1 pass · 1 fail' });
    assert.equal(carryStore.decide({ ...pr, number: pr.number + 1, head: cf.oldHead }), 'receipt-pass');
    carryStore.write({ pr: pr.number + 1, head: docsHead, result: 'fail', host: 'sim', summary: '1 pass · 1 fail' });
    assert.equal(carryStore.decide({ ...pr, number: pr.number + 1, head: cf.oldHead }), 'receipt-fail');

    // U1 & E1: tickLand admits same-head green receipt and refuses merge-conflict or red focused evidence.
    const landHead = 'b'.repeat(40);
    const landPr: PrInfo = {
      number: 47917, head: landHead, title: 'Repair #47917', author: 'OP',
      state: 'OPEN', base: 'main', draft: false, files: ['src/land-graph/win-real-machine.ts'],
    };
    const receipt: Receipt = {
      head: landHead, dir: root, rawDir: root, host: 'fixture',
      focused: ['src/land-graph/win-real-machine.test.ts'],
    };
    const cases = [
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', stored: receipt, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', stored: receipt, fail: 0, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-18T00:00:00Z'),
        stateRoot: join(root, 'tick-' + fixture.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [landPr], prNow: async () => landPr,
        receipt: (number, wanted) => number === landPr.number && fixture.stored.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: fixture.fail }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== fixture.action || decision?.cls !== fixture.cls) {
        return { ok: false, diff: JSON.stringify({ case: fixture.name, decision, error: result.error }) };
      }
      ctx.recorder.event('land.repair.47917', { case: fixture.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
