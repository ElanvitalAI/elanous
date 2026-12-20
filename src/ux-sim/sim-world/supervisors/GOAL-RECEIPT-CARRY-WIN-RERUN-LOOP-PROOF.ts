import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { mergeFixture } from '../land/smart-receipt-common.js';
import type { SimWorldScenario } from '../types.js';

export function replay(root: string) {
  const f = mergeFixture(root);
  const store = () => winStore(root, f.patch, undefined, f.repo);
  const host = winPolicy().public_hosts[0]!;
  const pr = 47932;
  const candidate = { number: pr, head: f.changed, files: ['setup.ps1'] };
  const seed = (number: number) => store().write({ pr: number, head: f.oldHead, result: 'pass', host, summary: '1 pass · 0 fail' });
  const rows = (number: number) => readReceiptRows(receiptLedgerPath(root)).filter(r => r.pr === number && r.kind === 'carry');
  const requests = () => rows(pr).filter(r => r.status === 'rerun');
  seed(pr);
  for (let tick = 0; tick < 10; tick++) assert.equal(store().decide(candidate), 'missing');
  assert.equal(requests().length, 1, `#47932: ${requests().length} reruns in ten ticks`);
  assert.match(String(requests()[0]?.why), /win · own change differs/);
  assert.deepEqual(rows(pr).map(r => r.status), ['rerun', 'rerun-same-head-suppressed']);
  assert.match(String(rows(pr)[1]?.why), /prior=rerun/);
  const head = f.commit('setup.ps1', 'echo next\n');
  for (let tick = 0; tick < 2; tick++) assert.equal(store().decide({ ...candidate, head }), 'missing');
  assert.deepEqual(requests().map(r => r.head), [f.changed, head]);
  assert.equal(store().decide({ ...candidate, check: 'independent' }), 'missing');
  assert.equal(requests().length, 3);

  for (const result of ['fail', 'pass'] as const) {
    const number = result === 'fail' ? 48075 : 47933;
    seed(number);
    const input = { ...candidate, number };
    assert.equal(store().decide(input), 'missing');
    store().write({ pr: number, head: input.head, result, host, summary: result === 'pass' ? '1 pass · 0 fail' : '0 pass · 1 fail' });
    // A fresh process must find both the request and the exact result without memory from this scene.
    const modulePath = join(import.meta.dir, '../../../land-graph/win-real-machine.ts');
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { winStore } from ${JSON.stringify(modulePath)};
      console.log(winStore(${JSON.stringify(root)}, () => null, undefined, ${JSON.stringify(f.repo)}).decide(${JSON.stringify(input)}));
    `]);
    assert.equal(child.exitCode, 0, child.stderr.toString());
    assert.equal(child.stdout.toString().trim(), `receipt-${result}`);
    for (let tick = 0; tick < 9; tick++) assert.equal(store().decide(input), `receipt-${result}`);
    assert.deepEqual(rows(number).map(r => r.status), ['rerun', 'rerun-same-head-suppressed']);
    assert.ok(String(rows(number)[1]?.why).includes(`prior=${result} · win · own change differs`));
  }
  return { firstHead: requests().filter(r => r.head === f.changed && r.odi === requests()[0]?.odi).length,
    nextHead: requests().filter(r => r.head === head).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RECEIPT-CARRY-WIN-RERUN-LOOP-PROOF',
  title: 'Windows reruns once per changed head and check across restarts',
  async run(ctx) {
    ctx.recorder.event('receipt-carry.reruns', replay(ctx.universeRoot));
    return { ok: true };
  },
}];
