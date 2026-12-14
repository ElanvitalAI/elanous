import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { gitAt } from '../../../git-fs/smart-run.js';
import { receiptDeltaVerdict } from '../../../kit/pr-facts/worker.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, RECEIPT_IDENTITY_POLICY_FILE } from '../../../kit/receipt-identity/index.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { receiptDeltaFacts } from '../../../kit/smart-merge/delta.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-IDENTITY-ONE-DOOR',
  title: 'Judge and train agree on receipt identity',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'receipt-repo');
    mkdirSync(repo);
    const git = gitAt(repo);
    const g = (...args: string[]) => {
      const result = git(args);
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const commit = (contents: string, message: string) => {
      writeFileSync(join(repo, 'feature.txt'), contents);
      g('add', 'feature.txt');
      g('commit', '-qm', message);
      return g('rev-parse', 'HEAD');
    };

    g('init', '-q', '-b', 'main');
    g('config', 'user.name', 'Sim');
    g('config', 'user.email', 'sim@example.invalid');
    g('config', 'commit.gpgsign', 'false');
    commit('start\nbefore\nfeature off\nafter\nend\n', 'Base');
    g('checkout', '-qb', 'feature');
    const oldHead = commit('start\nbefore\nfeature on\nafter\nend\n', 'Feature');
    const whitespaceHead = commit('start\nbefore\nfeature  on\nafter\nend\n', 'Whitespace');
    g('checkout', '-q', 'main');
    commit('updated start\nbefore\nfeature off\nafter\nend\n', 'Update nearby context');
    g('update-ref', 'refs/remotes/origin/main', 'main');
    g('checkout', '-qb', 'merged', oldHead);
    g('merge', '-q', '--no-edit', 'main');
    const mergedHead = g('rev-parse', 'HEAD');

    const policy = parse(readFileSync(RECEIPT_IDENTITY_POLICY_FILE, 'utf8'));
    const priorPolicy = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
    const failures: string[] = [];
    try {
      for (const row of [
        { name: 'whitespace-counted', head: whitespaceHead, whitespaceCounts: true, valid: false, deltaFiles: 'feature.txt' },
        { name: 'whitespace-ignored', head: whitespaceHead, whitespaceCounts: false, valid: true, deltaFiles: 'feature.txt' },
        { name: 'main-merge', head: mergedHead, whitespaceCounts: true, valid: true, deltaFiles: '' },
      ]) {
        const dir = join(ctx.universeRoot, row.name);
        mkdirSync(dir);
        const policyFile = join(dir, 'policy.yaml');
        writeFileSync(policyFile, stringify({ ...policy, identity: { ...policy.identity, whitespace_counts: row.whitespaceCounts } }));
        process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = policyFile;

        const facts = receiptDeltaFacts(git, oldHead, row.head);
        const judge = receiptDeltaVerdict({ receiptHead: oldHead, head: row.head, ...facts });
        const identity = createReceiptIdentity({ git, policy: () => loadReceiptIdentityPolicy() });
        const greenDir = join(dir, 'green');
        const receiptName = `9-${oldHead.slice(0, 12)}-sim`;
        const receipt = writePregateReceipt(join(greenDir, receiptName), { pr: 9, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE' });
        const now = Date.UTC(2026, 11, 13);
        utimesSync(receipt, now / 1000, now / 1000);
        const queue = fileQueueStore(join(dir, 'queue'));
        const current = { head: row.head, state: 'OPEN', draft: false, roundCap: false } as const;
        const events: Record<string, unknown>[] = [];
        await createGreenIntake({
          dir: greenDir, queue, now: () => now, ledger: event => events.push(event), ledgerFile: join(dir, 'train.jsonl'),
          facts: async () => new Map([[9, current]]), readCurrent: () => current,
          carries: (_pr, from, to, recorded) => identity.carries('pregate-green', from, to, recorded),
        }, { cap: 3, tickMs: 1000, windowMs: 60_000 }).sweep();
        const queued = queue.snapshot();
        const train = queued === `9|p1 green-intake head=${oldHead.slice(0, 12)} receipt=${receiptName}\n` ? true
          : queued === '' && events.some(event => event.event === 'train.green-intake-skip' && event.why === 'stale-head') ? false
          : null;
        const observed = { identity: facts.ownDiffEqual, judge: judge?.valid, train, deltaFiles: facts.ownFilesChanged?.join(',') };
        ctx.recorder.event('receipt-identity', { case: row.name, ...observed });
        if (observed.identity !== row.valid || observed.judge !== row.valid || observed.train !== row.valid || observed.deltaFiles !== row.deltaFiles) {
          failures.push(`${row.name}: expected identity, judge and train to be ${row.valid}, files "${row.deltaFiles}"; observed ${JSON.stringify(observed)}`);
        }
      }
    } finally {
      if (priorPolicy === undefined) delete process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
      else process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = priorPolicy;
    }
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0]! } : { ok: true };
  },
}];
