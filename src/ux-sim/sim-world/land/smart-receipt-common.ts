import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { runOnce, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import { appendLedger, readLedger } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';

// The scene's clock lies inside an absence delegation; it states that window itself (scenes read no wall-clock window).
const sceneWindowPolicy = () => ({ ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW });
import { winStore } from '../../../land-graph/win-real-machine.js';
import type { SimWorldScenario } from '../types.js';

export function mergeFixture(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file: string, text: string) => {
    if (file.toLowerCase().endsWith('.ps1')) writePs1File(join(repo, file), text);
    // ps1-encoding: not-ps1 the other fixture paths are not PowerShell scripts
    else writeFileSync(join(repo, file), text);
    git('add', file);
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  const merge = () => {
    git('update-ref', 'refs/remotes/origin/main', 'main');
    git('checkout', '-q', 'topic');
    git('merge', '--no-edit', 'main');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  commit('setup.test.ts', 'test');
  commit('context.txt', 'before\nkeep\noriginal\n');
  git('checkout', '-qb', 'topic');
  commit('setup.ps1', 'echo ok\n');
  const oldHead = commit('context.txt', 'before\nkeep\nown\n');
  git('checkout', '-q', 'main');
  commit('context.txt', 'after\nkeep\noriginal\n');
  const newHead = merge();
  git('checkout', '-q', 'main');
  commit('other.ps1', 'echo main\n');
  const overlap = merge();
  git('checkout', '-q', '--detach', newHead);
  const changed = commit('setup.ps1', 'echo changed\n');
  const patch = (head: string) => {
    const id = ownIdentity(gitAt(repo), head, loadReceiptIdentityPolicy());
    return id.ok ? id.patchId : null;
  };
  return { repo, oldHead, newHead, overlap, changed, patch, git, commit };
}

// Only SSH/SCP are simulated. The runner selects the tests, archives both commits and writes its journal.
export async function measureFailures(root: string, f: ReturnType<typeof mergeFixture>, pr: number, failures: string[]) {
  const { repo, oldHead: head, patch } = f;
  const policy = runnerPolicy();
  appendLedger(root, { pr, head, mode: 'live', event: 'decision', action: 'hold',
    at: new Date().toISOString(), why: 'win-real-machine-missing' });
  let runs = 0;
  const result = await runOnce({ root, repo, pr, store: winStore(root, patch, undefined, repo),
    open: () => [{ number: pr, head, files: ['setup.ps1'], title: 'native', author: 'OP', base: 'main', draft: false, state: 'OPEN' }],
    hosts: () => [{ host: head.slice(0, 12), tags: [policy.host_tag, 'role:' + policy.host_role], roles: [], hq: false,
      paid: false, paidApproved: false, health: 'healthy' }],
    remote(cmd, args) {
      const body = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
      if (cmd === 'ssh' && body.includes('run.ps1')) {
        const names = runs++ ? ['A', 'B'] : failures;
        return { status: 0, stdout: JSON.stringify({ pass: 0, fail: names.length, failures: names,
          green: 0, red: 0, byFile: { 'setup.test.ts': names.length } }) };
      }
      return { status: 0, stdout: '' };
    },
  });
  assert.equal(result.reason, 'fail');
  assert.equal(runs, 2);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMART-RECEIPT-COMMON',
  title: 'Windows receipt and OP baseline waiver across train merges',
  async run(ctx) {
    const root = ctx.universeRoot;
    const fixture = mergeFixture(root);
    const { repo, oldHead, newHead, overlap, changed, patch } = fixture;
    assert.notEqual(patch(oldHead), patch(newHead));
    const store = winStore(root, patch, undefined, repo);
    const reason = '기준선 실패 재현';
    store.write({ pr: 1, head: oldHead, result: 'pass', host: 'sim', summary: '1 pass · 0 fail' });
    const cli = new Command('land');
    registerWinReceiptCommands(cli, { root, repo }, () => {});
    const waive = (pr: string, text: string) => cli.parse(
      ['win-receipt', 'waive', pr, '--head', oldHead, '--by', 'OP', '--reason', text], { from: 'user' });
    const check = 'win-real-machine';
    await measureFailures(root, fixture, 2, ['A']);
    const declaration = JSON.stringify({ baseline: true, reason });
    waive('2', declaration);
    waive('3', declaration);
    const candidate = (number: number, head = newHead) => ({ number, head, check, title: 'native', files: ['setup.ps1'] });
    const decisions = [store.decide(candidate(1)), store.decide(candidate(2))];
    assert.deepEqual(decisions, ['receipt-pass', 'waived']);
    const rows = readReceiptRows(receiptLedgerPath(root));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => [r.kind, r.pr, r.ref, r.head, r.status]), [
      ['carry', 1, oldHead, newHead, 'carry'], ['carry', 2, oldHead, newHead, 'carry'],
    ]);
    assert.ok(String(rows[1]?.why).includes(reason));
    assert.equal(readLedger(root).filter(r => r.event === 'receipt.carried').length, 2);
    const gate = createLiveReviewHold({ policy: sceneWindowPolicy, stateRoot: root, configRoot: root, winRepo: repo, winPatchId: patch,
      accept: () => true, postLand: () => true, nowIso: () => '2026-12-15T13:25:00Z',
      carries: () => ({ same: false, unmeasured: false, reason: 'fixture' }) });
    const holds = [1, 2].filter(n => !gate.admission(candidate(n), null, null).admit);
    assert.deepEqual(holds, []);
    const missing = [store.decide(candidate(3)), store.decide(candidate(1, overlap)), store.decide(candidate(2, overlap)),
      store.decide(candidate(1, changed)), winStore(root, patch, undefined, join(root, 'absent')).decide(candidate(1))];
    assert.deepEqual(missing, ['missing', 'missing', 'missing', 'missing', 'missing']);
    assert.equal(carryReceipt({ repo, stateRoot: root, pr: 1, oldHead, newHead, kind: 'undeclared' }).verdict, 'rerun');
    ctx.recorder.event('land.smart-receipt-common', { decisions, holds, missing });
    return { ok: true };
  },
}];
