import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { identityAt, ownIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runnerJournal } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario } from '../types.js';

const file = 'src/platform/win-stacked.ts';
function store(root: string, repo: string) {
  return winStore(root, head => {
    const id = ownIdentity(gitAt(repo), head, loadReceiptIdentityPolicy());
    return id.ok ? id.patchId : null;
  }, undefined, repo);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-651',
  title: 'A stored stacked receipt keeps its original measuring base across a runner restart',
  async run() {
    const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', [file]: 'export const child = 0;\n' });
    const exitCode = process.exitCode;
    try {
      const parent = w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent', 'main');
      const oldHead = w.onBranch('child', { [file]: 'export const child = 1;\n' }, 'child', 'origin/parent');
      w.l(['fetch', 'origin']);
      async function record(result: 'pass' | 'fail') {
        const command = new Command();
        registerWinReceiptCommands(command.command('land'), { root: w.root, repo: w.land }, () => {});
        await command.parseAsync(['node', 'eln', 'land', 'win-receipt', 'record', '102', '--head', oldHead,
          '--host', 'sim', '--result', result, '--summary', result === 'pass' ? '1 pass · 0 fail' : '0 pass · 1 fail']);
        assert.equal(process.exitCode ?? 0, exitCode ?? 0);
      }
      await record('pass');
      const receipt = store(w.root, w.land).show(102)[0]!;
      assert.equal(receipt.result, 'pass');
      assert.ok('patchId' in receipt);
      const child = identityAt(w.landRun, oldHead, parent, loadReceiptIdentityPolicy());
      assert.ok(child.ok);
      assert.notEqual(receipt.patchId, child.patchId, 'receipt includes parent; child identity does not');
      w.squashLand('parent', 'parent landed (#101)');
      const newHead = w.mergeMainInto('child');
      w.l(['fetch', 'origin']);
      const pr: PrInfo = { number: 102, head: newHead, files: [file], title: 'stacked', author: 'OP', base: 'main', draft: false, state: 'OPEN' };
      appendLedger(w.root, { at: new Date().toISOString(), mode: 'live', event: 'decision', pr: pr.number,
        head: newHead, action: 'hold', why: 'win-real-machine-missing' });
      // Stop after persistence, then run twice in this same folder, each in a new process.
      for (const turn of [1, 2]) {
        const script = `
          import { runOnce } from ${JSON.stringify(import.meta.resolve('../../../land-graph/win-receipt-runner.js'))};
          import { winStore } from ${JSON.stringify(import.meta.resolve('../../../land-graph/win-real-machine.js'))};
          const [root, repo, raw] = process.argv.slice(1);
          const outcome = await runOnce({ root, repo, store: winStore(root, () => null, undefined, repo),
            open: () => [JSON.parse(raw)],
            hosts: () => { throw Error('carried receipt must not select a machine'); },
            remote: () => { throw Error('carried receipt must not execute twice'); } });
          console.log(JSON.stringify(outcome));`;
        const result = spawnSync(process.execPath, ['-e', script, w.root, w.land, JSON.stringify(pr)], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).reason, 'idle', `restart ${turn}: no repeat measurement`);
        assert.equal(store(w.root, w.land).decide(pr), 'receipt-pass');
        assert.deepEqual(store(w.root, w.land).show(102), [receipt], 'original receipt neither lost nor duplicated');
        assert.equal(existsSync(runnerJournal(w.root)), false, 'no new machine attempt');
      }
      // A child-only ID must not authenticate a receipt originally measured with its parent.
      winStore(w.root, () => child.patchId).write({ pr: 103, head: oldHead, host: 'sim', result: 'pass', summary: '1 pass · 0 fail' });
      assert.equal(store(w.root, w.land).decide({ ...pr, number: 103 }), 'missing');
      assert.match(String(readReceiptRows(receiptLedgerPath(w.root)).at(-1)?.why), /receipt patch mismatch/);
      await record('fail');
      assert.equal(store(w.root, w.land).decide(pr), 'receipt-fail', 'a newer failure never exposes the older pass');
      winStore(w.root, () => receipt.patchId).write({ pr: 102, head: 'f'.repeat(40), host: 'sim', result: 'fail', summary: '0 pass · 1 fail' });
      assert.equal(store(w.root, w.land).decide(pr), 'missing');
      assert.match(String(readReceiptRows(receiptLedgerPath(w.root)).at(-1)?.why), /unmeasured/);
      // A valid original ID still cannot carry an edited child.
      const changed = w.onBranch('child', { [file]: 'export const child = 2;\n' }, 'child edited');
      w.l(['fetch', 'origin']);
      winStore(w.root, () => receipt.patchId).write({ pr: 104, head: oldHead, host: 'sim', result: 'pass', summary: '1 pass · 0 fail' });
      assert.equal(store(w.root, w.land).decide({ ...pr, number: 104, head: changed }), 'missing');
      assert.match(String(readReceiptRows(receiptLedgerPath(w.root)).at(-1)?.why), /own change differs or unproven/);
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'stacked receipt provenance or restart failed', diff: String(error) }; }
    finally { process.exitCode = exitCode ?? 0; w.dispose(); }
  },
}];
