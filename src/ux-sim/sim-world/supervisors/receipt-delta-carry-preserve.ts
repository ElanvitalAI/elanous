import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveReviewCarry } from '../../../cli/review-carry.js';
import { reuseByIdentity } from '../../../cli/land-graph-cli.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-DELTA-CARRY-PRESERVE',
  title: 'Review-only changes preserve receipts without widening carry eligibility',
  async run(ctx) {
    const cwd = mkdtempSync(join(tmpdir(), 'sim-review-carry-'));
    try {
      const git = (...args: string[]) => {
        const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(result.stderr);
        return result.stdout.trim();
      };
      git('init', '-b', 'main');
      git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.test');
      writeFileSync(join(cwd, 'review.md'), '# Review\n');
      git('add', '.'); git('commit', '-m', 'base');
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      writeFileSync(join(cwd, 'feature.ts'), 'export const feature = true;\n');
      git('add', '.'); git('commit', '-m', 'feature');
      const oldHead = git('rev-parse', 'HEAD');
      writeFileSync(join(cwd, 'review.md'), '# Review\nReviewed.\n');
      git('add', '.'); git('commit', '-m', 'review');
      const newHead = git('rev-parse', 'HEAD');
      const review = proveReviewCarry(cwd, oldHead, newHead);
      const identity = createReceiptIdentity({
        git: (args, opts) => {
          const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', input: opts?.input, env: { ...process.env, ...opts?.env } });
          return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
        },
        policy: () => loadReceiptIdentityPolicy(),
      });
      const receipt = { dir: 'prior-receipt', rawDir: 'prior-raw', host: 'test', focused: ['focused'], head: oldHead };
      const identityMatch = identity.carries('pregate-green', oldHead, newHead);
      const carried = reuseByIdentity([receipt], newHead, (old, recorded) => identity.carries('pregate-green', old, newHead, recorded));
      writeFileSync(join(cwd, 'code.ts'), 'export const x = 1;\n');
      git('add', '.'); git('commit', '-m', 'code');
      const code = proveReviewCarry(cwd, oldHead, git('rev-parse', 'HEAD'));
      ctx.recorder.event('review-carry-proof', { review: review.ok, code: code.ok, receiptCarried: carried !== null });
      const ok = review.ok === true && code.ok === false && code.reason === 'carry-not-direct-main-merge'
        && carried?.dir === 'prior-receipt' && carried?.rawDir === 'prior-raw'
        && carried?.head === newHead && carried?.reusedFrom === oldHead;
      const reason = `review=${review.ok} code=${code.ok} receiptCarried=${carried !== null} identity=${identityMatch.same ? 'same' : identityMatch.reason}`;
      return ok ? { ok: true } : { ok: false, diff: reason, reason };
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  },
}];
