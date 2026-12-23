import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { mergeFixture } from '../land/smart-receipt-common.js';
import type { SimWorldScenario } from '../types.js';

export async function replay(root: string) {
  const f = mergeFixture(root);
  const store = () => winStore(root, f.patch, undefined, f.repo);
  const host = winPolicy().public_hosts[0]!;
  const policy = runnerPolicy();

  // Case 1: Normal path — gate calls decide(), gets 'missing', records hold, then runOnce() executes on Windows.
  const prPass = 483431;
  store().write({ pr: prPass, head: f.oldHead, result: 'pass', host, summary: '1 pass · 0 fail' });
  const candidatePass = { number: prPass, head: f.changed, files: ['setup.ps1'] };
  assert.equal(store().decide(candidatePass), 'missing');
  appendLedger(root, { pr: prPass, head: f.changed, mode: 'live', event: 'decision', action: 'hold',
    at: new Date().toISOString(), why: 'win-real-machine-missing' });

  let passCalls = 0;
  const passOutcome = await runOnce({
    root,
    repo: f.repo,
    pr: prPass,
    store: store(),
    open: () => [{ ...candidatePass, title: 'native', author: policy.host_role, base: 'main', draft: false, state: 'OPEN' }],
    hosts: () => [{ host, tags: [policy.host_tag, 'role:' + policy.host_role], roles: [], hq: false,
      paid: false, paidApproved: false, health: 'healthy' }],
    remote(cmd, args, timeout) {
      assert.ok(timeout > 0 && timeout <= policy.timeout_sec * 1000);
      if (cmd === 'ssh' && Buffer.from(args.at(-1)!, 'base64').toString('utf16le').includes('run.ps1')) {
        passCalls++;
        return { status: 0, stdout: JSON.stringify({ pass: 1, fail: 0, green: 0, red: 0, byFile: { 'setup.test.ts': 1 } }) };
      }
      return { status: 0, stdout: '' };
    },
  });
  assert.equal(passCalls, 1, 'gate decide() must not prevent runOnce() from executing on Windows');
  assert.equal(passOutcome.reason, 'pass');
  assert.equal(store().inspect(candidatePass), 'receipt-pass');

  // Case 2: Runner still suppresses duplicate executions across ticks even after gate decide().
  const prRetry = 483432;
  store().write({ pr: prRetry, head: f.oldHead, result: 'pass', host, summary: '1 pass · 0 fail' });
  const candidateRetry = { number: prRetry, head: f.changed, files: ['setup.ps1'] };
  assert.equal(store().decide(candidateRetry), 'missing');
  appendLedger(root, { pr: prRetry, head: f.changed, mode: 'live', event: 'decision', action: 'hold',
    at: new Date().toISOString(), why: 'win-real-machine-missing' });

  let retryCalls = 0;
  for (let tick = 0; tick < 3; tick++) {
    const now = Date.now() + tick * (policy.backoff_sec + 1) * 1000;
    await runOnce({
      root,
      repo: f.repo,
      pr: prRetry,
      store: store(),
      now: () => now,
      open: () => [{ ...candidateRetry, title: 'native', author: policy.host_role, base: 'main', draft: false, state: 'OPEN' }],
      hosts: () => [{ host, tags: [policy.host_tag, 'role:' + policy.host_role], roles: [], hq: false,
        paid: false, paidApproved: false, health: 'healthy' }],
      remote(cmd, args) {
        if (cmd === 'ssh' && Buffer.from(args.at(-1)!, 'base64').toString('utf16le').includes('run.ps1')) {
          retryCalls++;
          return { status: null, stdout: '', error: Object.assign(Error(), { code: 'ENOENT' }) };
        }
        return { status: 0, stdout: '' };
      },
    });
  }
  assert.equal(retryCalls, 1, 'runner must execute once and suppress duplicate retries');
  const attempts = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(attempts.filter(r => r.pr === prRetry).map(r => r.reason), ['ssh']);

  return { passCalls, retryCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48343-1',
  title: 'Gate decide() before runOnce() does not suppress Windows execution',
  async run(ctx) {
    ctx.recorder.event('corefix.48343.1', await replay(ctx.universeRoot));
    return { ok: true };
  },
}];
