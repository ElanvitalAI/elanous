// Exercise the real acceptance command and enqueue gate with isolated review files and fake external devices.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadReviewMixPolicy, reviewerModel } from '../../../kit/review-mix/index.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47030-PROOF',
  title: 'Landing accepts only policy reviewers',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reviewer-gate');
    const repo = join(dir, 'repo');
    for (const d of [repo, join(dir, 'reviews'), join(dir, 'seat'), join(dir, 'ev'), join(dir, 'gates')]) mkdirSync(d, { recursive: true });
    const run = (cmd: string, args: string[], cwd = repo, env: NodeJS.ProcessEnv = process.env) => {
      const p = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
      return { rc: p.status, text: (p.stdout || '') + (p.stderr || '') };
    };
    const git = (...args: string[]) => {
      const p = run('git', args);
      if (p.rc !== 0) throw new Error(`git ${args.join(' ')}: ${p.text}`);
      return p.text.trim();
    };
    git('init', '-q', '--initial-branch=main');
    git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    writeFileSync(join(repo, 'readme.txt'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD'); git('switch', '-qc', 'feature/land-test');
    mkdirSync(join(repo, 'src')); mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'src/change.ts'), 'change\n'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
    const gh = join(dir, 'fake-gh'); const product = join(dir, 'fake-product');
    writeFileSync(gh, '#!/bin/sh\ncat "$GH_FIXTURE"\n', { mode: 0o755 });
    writeFileSync(product, '#!/bin/sh\nprintf "✓ overlap: fixture pass\\n"\n', { mode: 0o755 });
    const pr = join(dir, 'pr.json');
    writeFileSync(pr, JSON.stringify({ headRefOid: head, headRefName: 'feature/land-test', isDraft: false, state: 'OPEN', body: '' }));
    const env = { ...process.env, GH_STUB: gh, GH_FIXTURE: pr, LAND_PRODUCT_STUB: product,
      LAND_Q: join(dir, 'seat/land-queue.tsv'), LAND_EVDIR: join(dir, 'ev'), LAND_RR_DIR: join(dir, 'reviews'),
      LAND_SEAT_TREE: repo, LAND_GATE_ROOT: join(dir, 'gates'), LAND_NO_FETCH: '1',
      LAND_TIER_CLASSIFIER: join(root, 'seat-state/OP/tools/gate-tier.py') };
    const policy = loadReviewMixPolicy();
    const cases = [
      { pr: 47030, reviewer: 'gemini-acp', model: `acp:agy/${reviewerModel('gemini-acp', policy)}`, rc: 0, prefix: 'ok gemini-acp mix-reviewer', gate: 'OK #47030' },
      { pr: 9002, reviewer: 'gemini-acp', model: `fixture/${policy.forbid[0]}-model`, rc: 1, prefix: 'refuse review-reviewer-forbidden:', gate: 'REFUSE refuse review-reviewer-forbidden:' },
      { pr: 9003, reviewer: 'unknown', model: 'unknown-model', rc: 1, prefix: 'refuse review-reviewer-unknown:', gate: 'REFUSE refuse review-reviewer-unknown:' },
    ];
    for (const c of cases) {
      const file = join(dir, `reviews/card-${c.pr}-${head.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify({ pr: c.pr, headCommit: head, reviewed: true, verdict: 'pass', mustFix: [], reviewer: c.reviewer, model: c.model }));
      const accept = run('bun', [join(root, 'scripts/land-review-accept.ts'), file]);
      const gate = run('zsh', [join(root, 'land-enqueue.sh'), String(c.pr), repo, '--expected-head', head], repo, env);
      ctx.recorder.event('land.reviewer', { pr: c.pr, accept, gate });
      if (accept.rc !== c.rc || !accept.text.startsWith(c.prefix) || gate.rc !== c.rc || !gate.text.startsWith(c.gate))
        return simWorldFailure(JSON.stringify({ c, accept, gate }));
    }
    // The train must ignore a green receipt from before the repair.
    const prNumber = 47030;
    const green = join(dir, 'GREEN');
    const queue = fileQueueStore(join(dir, 'train.queue'));
    const current = { head, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({
      dir: green, queue, ledger: row => ctx.recorder.event('train.intake', row),
      ledgerFile: join(dir, 'train.jsonl'), now: Date.now,
      readCurrent: () => current, facts: async () => new Map([[prNumber, current]]),
    }, { cap: 2, tickMs: 1_000, windowMs: 60_000 });
    for (const sha of [base, head]) {
      writePregateReceipt(join(green, `47030-${sha.slice(0, 12)}-fixture`), {
        pr: prNumber, head: sha, status: 'LIGHT_PASS_NOT_FULL_GATE',
      });
      await intake.sweep();
      const expected = sha === base ? '' : `47030|p1 green-intake head=${head.slice(0, 12)} receipt=47030-${head.slice(0, 12)}-fixture\n`;
      if (queue.snapshot() !== expected) return simWorldFailure(JSON.stringify({ sha, expected, actual: queue.snapshot() }));
    }
    return { ok: true };
  },
}];
