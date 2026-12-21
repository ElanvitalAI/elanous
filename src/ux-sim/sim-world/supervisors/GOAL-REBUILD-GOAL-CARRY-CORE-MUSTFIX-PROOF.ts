import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REBUILD-GOAL-CARRY-CORE-MUSTFIX-PROOF',
  title: 'Rebuild goal preserves original head open core findings',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = { base: 'main', seat: 'OP' };
    const target = { repo: 'fixture/rebuild', cwd: root };
    const opts = { onBase: (paths: readonly string[]) => paths };
    const findings = ['A regression needs a fix\nincluding its boundary', 'Second core finding'];
    const dir = join(root, 'review-results');
    mkdirSync(dir);
    const head = 'a'.repeat(40);
    writeFileSync(join(dir, `pr-1-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary, securityFindings: [],
      findings: [{ text: findings[0], class: 'core' }, { text: findings[1], class: 'core' },
        { text: findings[0], class: 'core' }, { text: 'already fixed', class: 'core', fixed: true }, { text: 'edge only', class: 'edge' }],
    }));
    const queue = (number: number, sourceHead: string) =>
      queueReviewedPrRebuild(dir, { number, head: sourceHead, files: ['a.ts'] }, target, policy, root, opts);
    await queue(1, head);
    // Same filename prefix, different full head. A stale review must not leak into the goal.
    const stale = head.slice(0, 12) + 'b'.repeat(28);
    writeFileSync(join(dir, `pr-2-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary,
      securityFindings: [], findings: [{ text: 'stale defect', class: 'core' }],
    }));
    await queue(2, stale);
    const rows = listHarnessQueue({ root });
    assert.equal(rows.length, 2);
    for (const finding of findings) assert.equal(rows[0]!.input.split(finding).length - 1, 1, finding);
    assert.ok(rows[0]!.input.includes(head));
    assert.ok(!rows[1]!.input.includes('stale defect'));
    assert.ok(!rows[1]!.input.includes('open core must-fix'));
    assert.ok(!rows[0]!.input.includes('already fixed'));
    assert.ok(!rows[0]!.input.includes('edge only'));
    assert.equal(rows[0]!.launchArgs![2], rows[0]!.input);
    return { ok: true };
  },
}];
