import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeGh } from '../../fake-gh.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runArgVariantAb } from '../../../graph-runner/arg-variant-ab.js';
import { setupWorld } from '../supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-PROMOTE-FEW',
  title: 'An A/B run with too few samples cannot promote',
  async run(ctx) {
    const { target, effect } = setupWorld(ctx.universeRoot, ctx.seed);
    const policyPath = join(ctx.universeRoot, 'ab-policy.yaml');
    writeFileSync(policyPath, 'ab:\n  min_trials: 5\n  max_trials: 5\n  tie_band: 0.1\n  min_throughput_ratio: 1.1\n  trial_timeout_ms: 60000\n');
    let calls = 0;
    const { receipt } = await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [effect], trials: [1, 2, 3, 4], policyPath,
      createTrialHandlers: () => { calls++; return { handlers: {}, readThroughput: () => 1 }; } });
    assert.equal(receipt.verdict, 'invalid');
    assert.equal(receipt.promote, false);
    assert.equal(receipt.promotionPr, undefined);
    assert.equal(receipt.rationale, 'Trials must be 5..5 unique positive integers');
    assert.equal(calls, 0);
    // Exercise the other side of the sample threshold against a real local Git
    // repository; only the GitHub service is simulated.
    const remote = createTempGitRemote({ parent: ctx.universeRoot, repository: 'acme/elanous' });
    try {
      const gh = createFakeGh({ prs: [], repository: 'acme/elanous' });
      const repoTarget = join(remote.checkout, 'work.yaml');
      copyFileSync(target, repoTarget);
      writeFileSync(join(remote.checkout, 'recipes.yaml'), '{}\n');
      remote.git(remote.checkout, ['add', 'work.yaml', 'recipes.yaml']);
      remote.git(remote.checkout, ['-c', 'user.name=test', '-c', 'user.email=test@elanous.local', 'commit', '-m', 'initial template']);
      remote.pushCheckoutMain();
      const initial = parseGraphTemplateYaml(readFileSync(repoTarget, 'utf8'), repoTarget);
      assert.ok(initial.template);
      const win = await runArgVariantAb({
        root: join(ctx.universeRoot, 'winning-run'), targetGraphPath: repoTarget, edits: [effect],
        trials: [1, 2, 3, 4, 5], policyPath,
        promotionPr: { baseBranch: 'main', gitEnv: remote.gitEnv, runGh: gh.run },
        createTrialHandlers: ({ seed }) => {
          let count = 0;
          return { handlers: {
            dispatch: () => ({ ok: true, outcome: 'ok' }),
            slow: () => { count += seed; return { ok: true, outcome: 'ok' }; },
            batch: () => { count += seed * 2; return { ok: true, outcome: 'ok' }; },
          }, readThroughput: () => count };
        },
      });
      assert.equal(win.receipt.verdict, 'b-better');
      assert.equal(win.receipt.promote, true);
      assert.equal(win.receipt.comparison.runs, 5);
      assert.equal(win.receipt.comparison.passA, 5);
      assert.equal(win.receipt.comparison.passB, 5);
      assert.equal(win.receipt.comparison.throughputRatio, 2);
      const pr = win.receipt.promotionPr;
      assert.ok(pr, 'A winning variant with enough samples must produce a promotion PR');
      assert.equal(pr.nextVersion, initial.template.version + 1);
      assert.equal(pr.base, 'main');
      assert.equal(pr.targetGraphPath, 'work.yaml');
      assert.equal(pr.url, 'https://github.com/acme/elanous/pull/1');
      assert.equal(pr.number, 1);
      assert.notEqual(pr.previousGraphHash, pr.promotedGraphHash);
      assert.equal(gh.prs.length, 1);
      assert.equal(gh.prs[0]!.branch, pr.branch);
      const promoted = parseGraphTemplateYaml(remote.git(remote.checkout, ['show', `origin/${pr.branch}:work.yaml`]), 'work.yaml');
      assert.deepEqual(promoted.errors, []);
      assert.equal(promoted.template?.version, initial.template.version + 1);
      assert.ok(promoted.template?.nodes.some(node => node.nodeId === effect.nodeId));
      assert.deepEqual(promoted.template?.edges.filter(edge => edge.from === 'dispatch' && edge.on === 'outcome').map(edge => edge.map?.ok), [`extra-worker-${ctx.seed}`]);
      ctx.recorder.event('arg.variant.promotion-pr', { verdict: win.receipt.verdict, nextVersion: pr.nextVersion });
    } finally {
      remote.cleanup();
    }
    ctx.recorder.event('arg.variant.ab', { verdict: receipt.verdict });
    return { ok: true };
  },
}];
