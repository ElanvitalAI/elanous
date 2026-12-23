import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { mergeFixture } from '../land/smart-receipt-common.js';
import type { SimWorldScenario } from '../types.js';

export async function replay(root: string) {
  const f = mergeFixture(root);
  const store = () => winStore(root, f.patch, undefined, f.repo);
  const host = winPolicy().public_hosts[0]!;
  const pr = 47932;
  const candidate = { number: pr, head: f.changed, files: ['setup.ps1'] };
  const seed = (number: number) => store().write({ pr: number, head: f.oldHead, result: 'pass', host, summary: '1 pass · 0 fail' });
  const rows = (number: number) => readReceiptRows(receiptLedgerPath(root)).filter(r => r.pr === number && r.kind === 'carry');
  const requests = () => rows(pr).filter(r => r.status === 'rerun');
  seed(pr);
  const policy = runnerPolicy();
  async function dispatch(head: string, ticks: number, respond: boolean) {
    appendLedger(root, { pr, head, mode: 'live', event: 'decision', action: 'hold',
      at: new Date().toISOString(), why: 'win-real-machine-missing' });
    let calls = 0;
    for (let tick = 0; tick < ticks; tick++) {
      const now = Date.now() + tick * (policy.backoff_sec + 1) * 1000;
      await runOnce({ root, repo: f.repo, pr, store: store(), now: () => now,
        open: () => [{ ...candidate, head, title: 'native', author: policy.host_role, base: 'main', draft: false, state: 'OPEN' }],
        hosts: () => [{ host, tags: [policy.host_tag, 'role:' + policy.host_role], roles: [], hq: false,
          paid: false, paidApproved: false, health: 'healthy' }],
        remote(cmd, args, timeout) {
          assert.ok(timeout > 0 && timeout <= policy.timeout_sec * 1000);
          if (cmd === 'ssh' && Buffer.from(args.at(-1)!, 'base64').toString('utf16le').includes('run.ps1')) {
            calls++;
            if (!respond) return { status: null, stdout: '', error: Object.assign(Error(), { code: 'ENOENT' }) };
            return { status: 0, stdout: JSON.stringify({ pass: 1, fail: 0, green: 0, red: 0, byFile: { 'setup.test.ts': 1 } }) };
          }
          return { status: 0, stdout: '' };
        },
      });
    }
    assert.equal(calls, 1, 'Windows topic executions at SSH boundary');
    const attempts = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(attempts.filter(r => r.head === head).map(r => r.reason), [respond ? 'pass' : 'ssh']);
    return calls;
  }
  const firstHead = await dispatch(f.changed, 10, false);
  assert.match(String(requests()[0]?.why), /win · own change differs/);
  assert.deepEqual(rows(pr).map(r => r.status), ['rerun', 'rerun-same-head-suppressed']);
  assert.match(String(rows(pr)[1]?.why), /prior=rerun/);
  const head = f.commit('setup.ps1', 'echo next\n');
  const nextHead = await dispatch(head, 2, true);
  assert.equal(store().decide({ ...candidate, head }), 'receipt-pass');
  assert.deepEqual(requests().map(r => r.head), [f.changed, head]);
  assert.equal(store().decide({ ...candidate, check: 'independent' }), 'missing');
  assert.equal(requests().length, 3);

  for (const result of ['fail', 'pass'] as const) {
    const number = result === 'fail' ? 48075 : 47933;
    seed(number);
    const input = { ...candidate, number };
    assert.equal(store().decide(input), 'missing');
    assert.equal(store().decide(input), 'suppressed');
    const pending = rows(number)[1]!;
    assert.match(String(pending.why), /prior=rerun/);
    store().write({ pr: number, head: input.head, result, host, summary: result === 'pass' ? '1 pass · 0 fail' : '0 pass · 1 fail' });
    // A fresh process must find both the request and the exact result without memory from this scene.
    const modulePath = join(import.meta.dir, '../../../land-graph/win-real-machine.ts');
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { winStore } from ${JSON.stringify(modulePath)};
      console.log(winStore(${JSON.stringify(root)}, () => null, undefined, ${JSON.stringify(f.repo)}).decide(${JSON.stringify(input)}));
    `], { timeout: policy.timeout_sec * 1000 });
    assert.equal(child.exitCode, 0, child.stderr.toString());
    assert.equal(child.stdout.toString().trim(), `receipt-${result}`);
    for (let tick = 0; tick < 9; tick++) assert.equal(store().decide(input), `receipt-${result}`);
    assert.deepEqual(rows(number).map(r => r.status), ['rerun', 'rerun-same-head-suppressed']);
    assert.equal(rows(number)[1]?.id, pending.id);
    assert.ok(String(rows(number)[1]?.why).includes(`prior=${result} · win · own change differs`));
  }
  return { firstHead, nextHead };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RECEIPT-CARRY-WIN-RERUN-LOOP-PROOF',
  title: 'Windows reruns once per changed head and check across restarts',
  async run(ctx) {
    ctx.recorder.event('receipt-carry.reruns', await replay(ctx.universeRoot));
    return { ok: true };
  },
}];
