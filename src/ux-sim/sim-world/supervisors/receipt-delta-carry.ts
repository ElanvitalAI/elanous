// RECEIPT-DELTA-CARRY-1 — drive the exported classifier against committed push heads.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { receiptDelta } from '../../../cli/receipt-delta.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-DELTA-CARRY',
  title: 'Review-only push preserves receipt; one-file source push chains affected checks',
  async run(ctx) {
    const repo = mkdtempSync(join(tmpdir(), 'sim-receipt-delta-'));
    try {
      const git = gitAt(repo);
      const g = (...args: string[]) => {
        const out = git(args);
        if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
        return out.stdout.trim();
      };
      const put = (file: string, text: string) => {
        mkdirSync(dirname(join(repo, file)), { recursive: true });
        writeFileSync(join(repo, file), text);
        g('add', file);
        g('commit', '-qm', `update ${file}`);
        return g('rev-parse', 'HEAD');
      };
      g('init', '-q', '-b', 'main');
      g('config', 'user.name', 'Sim');
      g('config', 'user.email', 'sim@example.invalid');
      g('config', 'commit.gpgsign', 'false');
      put('src/core.test.ts', 'test("core", () => {});\n');
      const previousHead = put('.rules/reviews/changes.txt', 'first review\n');
      const reviewHead = put('.rules/reviews/changes.txt', 'first review\nsecond review\n');
      const review = receiptDelta(repo, previousHead, reviewHead);
      const sourceHead = put('src/core.ts', 'export const core = 2;\n');
      const delta = receiptDelta(repo, reviewHead, sourceHead);
      const otherHead = put('docs/guide.md', '# Guide\n');
      const doc = receiptDelta(repo, sourceHead, otherHead);
      const unrelated = receiptDelta(repo, previousHead, sourceHead);
      ctx.recorder.event('receipt-delta', { review: review.verdict, delta: delta.verdict,
        affectedChecks: delta.affectedChecks, parentHead: 'parentHead' in delta ? delta.parentHead : null,
        doc: doc.verdict, unrelated: unrelated.verdict });
      const ok = review.verdict === 'preserve' && review.affectedChecks.length === 0
        && delta.verdict === 'delta' && delta.parentHead === reviewHead
        && JSON.stringify(delta.affectedChecks) === JSON.stringify(['changed-tsc', 'src/core.test.ts'])
        && doc.verdict === 'preserve' && unrelated.verdict === 'full';
      return ok ? { ok: true } : { ok: false, diff: 'receipt classification or parent chain differs from fixed expectations' };
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  },
}];
