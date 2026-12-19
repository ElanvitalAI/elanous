import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { queuePrRebuild } from '../../../autopilot/runner.js';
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
        { text: 'already fixed', class: 'core', fixed: true }, { text: 'edge only', class: 'edge' }],
    }));
    const review = readTerraReview(dir, 1, head, true);
    assert.deepEqual(review?.mustFix, findings);
    assert.equal(readTerraReview(dir, 1, 'b'.repeat(40), true), null);
    await queuePrRebuild({ number: 1, head, files: ['a.ts'], mustFix: review?.mustFix }, target, policy, root, opts);
    await queuePrRebuild({ number: 2, head: 'empty-head', files: ['a.ts'], mustFix: [] }, target, policy, root, opts);
    const rows = listHarnessQueue({ root });
    assert.equal(rows.length, 2);
    for (const finding of findings) assert.ok(rows[0]!.input.includes(finding));
    assert.ok(rows[0]!.input.includes(head));
    assert.ok(!rows[1]!.input.includes('open core must-fix'));
    assert.ok(!rows[0]!.input.includes('already fixed'));
    assert.ok(!rows[0]!.input.includes('edge only'));
    assert.equal(rows[0]!.launchArgs![2], rows[0]!.input);
    return { ok: true };
  },
}];
