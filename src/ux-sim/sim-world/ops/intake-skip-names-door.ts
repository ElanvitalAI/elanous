import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { createGreenIntake, type GreenPr } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INTAKE-SKIP-NAMES-DOOR',
  title: 'Green intake records identity verdicts and retries unmeasured receipts',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const runGit = gitAt(repo);
    const git = (...args: string[]) => {
      const result = runGit(args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'user.name', 'SimKit');
    git('config', 'commit.gpgsign', 'false');
    git('commit', '-qm', 'Base', '--allow-empty');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(repo, 'change.txt'), 'Original change\n');
    git('add', 'change.txt');
    git('commit', '-qm', 'Receipt head');
    const old = git('rev-parse', 'HEAD');
    git('commit', '--amend', '-qm', 'Same patch with a new message');
    const same = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'change.txt'), 'Changed patch\n');
    git('commit', '-qam', 'Different patch');
    const changed = git('rev-parse', 'HEAD');

    const dir = join(root, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const rows: Record<string, unknown>[] = [];
    const facts = new Map<number, GreenPr>();
    const policy = loadReceiptIdentityPolicy();
    let recovering = false;
    let now = Date.UTC(2026, 11, 11, 12);
    const gate = createReceiptIdentity({ git: runGit, policy: () => policy });
    const recoveringGate = createReceiptIdentity({ git: runGit, policy: () => {
      if (!recovering) throw new Error('Fixture policy read unavailable');
      return policy;
    } });
    // Synthetic workload at the size of the Dec 11 incident. The historical ledger rows are not fixture inputs.
    for (let pr = 1; pr <= 212; pr++) {
      const name = `${pr}-${old.slice(0, 12)}-replay`;
      writePregateReceipt(join(dir, name), { pr, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, name, 'receipt.json'), now / 1000, now / 1000);
      facts.set(pr, { head: pr <= 100 ? changed : same, state: 'OPEN', draft: false, roundCap: false });
    }
    const intake = createGreenIntake({
      dir, queue, now: () => now, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'),
      facts: async prs => new Map(prs.map(pr => [pr, facts.get(pr)!])),
      readCurrent: pr => ({ ...facts.get(pr)!, draft: pr > 142 }),
      carries: (pr, from, to, recorded) => (pr > 100 && pr <= 142 ? recoveringGate : gate)
        .carries('pregate-green', from, to, recorded),
    }, { cap: 3, windowMs: 60_000, tickMs: 1000 });

    await intake.sweep();
    const skips = rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head');
    assert.equal(skips.length, 212);
    assert.equal(queue.snapshot(), '');
    const distribution: Record<string, number> = {};
    for (const row of skips) {
      const cause = `${row.identity}: ${row.identityReason}`;
      distribution[cause] = (distribution[cause] ?? 0) + 1;
    }
    assert.deepEqual(distribution, {
      'changed: PR-own diff changed': 100,
      'unmeasured: policy unreadable: Error: Fixture policy read unavailable': 42,
      'same: patch-id': 70,
    });

    recovering = true;
    now += 1000;
    rows.length = 0;
    await intake.sweep();
    const boarded = new Set(parseQueue(queue.snapshot()).map(row => row.pr));
    const missing = skips.filter(row => row.identity === 'unmeasured' && !boarded.has(Number(row.pr))).length;
    assert.equal(missing, 0);
    assert.equal(boarded.size, 42);
    assert.equal(rows.filter(row => row.identity === 'changed').length, 0);
    ctx.recorder.event('intake.identity-replay', { rows: 212, distribution, permanentlySeenUnmeasured: missing });
    return { ok: true };
  },
}];
