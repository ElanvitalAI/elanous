// PROMISE-KEPT-TEMPLATE-PROMOTE — Winning ARG variant with full samples opens a promotion PR for the next template revision
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runArgVariantAb } from '../../../graph-runner/arg-variant-ab.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { createFakeGh } from '../../fake-gh.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import { setupWorld } from '../supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TEMPLATE-PROMOTE',
    title: 'Winning ARG variant with full samples opens a promotion PR for the next template revision',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const gitRemote = createTempGitRemote({ parent: ctx.universeRoot, repository: 'acme/elanous' });
      try {
        const gh = createFakeGh({ prs: [], repository: 'acme/elanous' });
        const { target: templateSrc, effect } = setupWorld(join(ctx.universeRoot, 'seed-world'), seed);
        const repoTarget = join(gitRemote.checkout, 'work.yaml');
        copyFileSync(templateSrc, repoTarget);
        writeFileSync(join(gitRemote.checkout, 'recipes.yaml'), '{}\n');
        gitRemote.git(gitRemote.checkout, ['add', 'work.yaml', 'recipes.yaml']);
        gitRemote.git(gitRemote.checkout, ['-c', 'user.name=test', '-c', 'user.email=test@elanous.local', 'commit', '-m', 'chore: initial work template v1']);
        gitRemote.pushCheckoutMain();

        const policyPath = join(ctx.universeRoot, 'ab-policy.yaml');
        writeFileSync(policyPath, 'ab:\n  min_trials: 3\n  max_trials: 5\n  tie_band: 0.1\n  min_throughput_ratio: 1.1\n  trial_timeout_ms: 60000\n');
        const promotionPort = { baseBranch: 'main', gitEnv: gitRemote.gitEnv, runGh: gh.run };

        const winRoot = join(ctx.universeRoot, 'win-run');
        mkdirSync(winRoot, { recursive: true });
        const win = await runArgVariantAb({
          root: winRoot,
          targetGraphPath: repoTarget,
          edits: [effect],
          trials: [1, 2, 3],
          policyPath,
          promotionPr: promotionPort,
          createTrialHandlers: ({ seed: s }) => {
            let count = 0;
            return {
              handlers: {
                dispatch: () => ({ ok: true, outcome: 'ok' }),
                slow: () => { count += s * 1; return { ok: true, outcome: 'ok' }; },
                batch: () => { count += s * 2; return { ok: true, outcome: 'ok' }; },
              },
              readThroughput: () => count,
            };
          },
        });

        assert.equal(win.receipt.verdict, 'b-better');
        assert.equal(win.receipt.promote, true);
        assert.equal(win.receipt.comparison.runs, 3);
        assert.equal(win.receipt.comparison.passA, 3);
        assert.equal(win.receipt.comparison.passB, 3);
        assert.deepEqual(win.receipt.comparison.bNewFailures, []);
        assert.equal(win.receipt.comparison.throughputRatio, 2);

        assert.ok(win.receipt.promotionPr, 'Winning variant with full samples must create a promotion PR');
        assert.equal(win.receipt.promotionPr.number, 1);
        assert.equal(win.receipt.promotionPr.url, 'https://github.com/acme/elanous/pull/1');
        assert.equal(win.receipt.promotionPr.base, 'main');
        assert.equal(win.receipt.promotionPr.nextVersion, 2);
        assert.equal(win.receipt.promotionPr.targetGraphPath, 'work.yaml');
        assert.notEqual(win.receipt.promotionPr.previousGraphHash, win.receipt.promotionPr.promotedGraphHash);

        assert.equal(gh.prs.length, 1);
        assert.equal(gh.prs[0]!.branch, win.receipt.promotionPr.branch);
        assert.match(gh.prs[0]!.title, /promote work template to v2/);

        const pushedYaml = gitRemote.git(gitRemote.checkout, ['show', `origin/${win.receipt.promotionPr.branch}:work.yaml`]);
        const parsedNext = parseGraphTemplateYaml(pushedYaml, 'work.yaml');
        assert.equal(parsedNext.errors.length, 0);
        assert.equal(parsedNext.template?.version, 2);
        assert.ok(parsedNext.template?.nodes.some(n => n.nodeId === effect.nodeId), 'Promoted template revision must include the winning node');

        // The fixture names the winning clone by seed; do not derive the oracle from the edit.
        const winner = `extra-worker-${seed}`;
        const dispatchEdges = parsedNext.template?.edges.filter(e => e.from === 'dispatch' && e.on === 'outcome') ?? [];
        const destinations = dispatchEdges.map(e => e.map?.ok);
        assert.deepEqual(destinations, [winner], `Expected dispatch ok to lead only to ${winner}, observed ${JSON.stringify(destinations)}`);
        assert.ok(!destinations.includes('slow'), `Expected dispatch not to lead to slow, observed ${JSON.stringify(destinations)}`);

        // Run the exact graph read from the PR, not the checkout or a reconstructed candidate.
        const prGraph = join(gitRemote.checkout, 'pr-work.yaml');
        writeFileSync(prGraph, pushedYaml);
        const calls: string[] = [];
        const run = await runGraph(prGraph, { deps: { root: join(ctx.universeRoot, 'pr-run'), inProcessHandlers: {
          dispatch: () => { calls.push('dispatch'); return { ok: true, outcome: 'ok' }; },
          slow: () => { calls.push('slow'); return { ok: true, outcome: 'ok' }; },
          batch: () => { calls.push('batch'); return { ok: true, outcome: 'ok' }; },
        } }, quiet: true });
        assert.equal(run.status, 'done', `Expected PR graph to finish done, observed ${run.status}`);
        assert.deepEqual(run.path, ['dispatch', winner, 'done'], `Expected winning node ${winner} in PR graph path, observed ${JSON.stringify(run.path)}`);
        assert.deepEqual(calls, ['dispatch', 'batch'], `Expected winning batch handler and no slow handler, observed ${JSON.stringify(calls)}`);

        const mainYaml = readFileSync(repoTarget, 'utf8');
        const parsedMain = parseGraphTemplateYaml(mainYaml, repoTarget);
        assert.equal(parsedMain.template?.version, 1, 'Checkout main must remain untouched while promotion goes through PR');

        // Guard 1: Insufficient samples cannot promote or open a PR.
        const few = await runArgVariantAb({
          root: join(ctx.universeRoot, 'few-run'),
          targetGraphPath: repoTarget,
          edits: [effect],
          trials: [1, 2],
          policyPath,
          promotionPr: promotionPort,
          createTrialHandlers: () => ({ handlers: {}, readThroughput: () => 1 }),
        });
        assert.equal(few.receipt.verdict, 'invalid');
        assert.equal(few.receipt.promote, false);
        assert.equal(few.receipt.promotionPr, undefined);
        assert.equal(gh.prs.length, 1);

        // Equal throughput is not a winner, even with enough passing samples.
        const equal = await runArgVariantAb({
          root: join(ctx.universeRoot, 'equal-run'), targetGraphPath: repoTarget,
          edits: [effect], trials: [1, 2, 3], policyPath, promotionPr: promotionPort,
          createTrialHandlers: () => ({ handlers: {
            dispatch: () => ({ ok: true, outcome: 'ok' }),
            slow: () => ({ ok: true, outcome: 'ok' }),
            batch: () => ({ ok: true, outcome: 'ok' }),
          }, readThroughput: () => 1 }),
        });
        assert.equal(equal.receipt.promote, false, `Expected equal variants not to promote, observed ${equal.receipt.promote}`);
        assert.equal(equal.receipt.promotionPr, undefined, `Expected no PR for equal variants, observed ${JSON.stringify(equal.receipt.promotionPr)}`);
        assert.equal(gh.prs.length, 1, `Expected only the winning PR after equal comparison, observed ${gh.prs.length}`);

        // Guard 2: Regressed candidate failing a passing baseline trial cannot promote or open a PR.
        const reg = await runArgVariantAb({
          root: join(ctx.universeRoot, 'reg-run'),
          targetGraphPath: repoTarget,
          edits: [effect],
          trials: [1, 2, 3],
          policyPath,
          promotionPr: promotionPort,
          createTrialHandlers: ({ side, seed: s }) => ({
            handlers: {
              dispatch: () => ({ ok: true, outcome: 'ok' }),
              slow: () => ({ ok: true, outcome: 'ok' }),
              batch: () => side === 'b' && s === 1 ? { ok: false, outcome: 'fail' } : { ok: true, outcome: 'ok' },
            },
            readThroughput: () => side === 'b' ? 10 : 1,
          }),
        });
        assert.equal(reg.receipt.verdict, 'b-regressed');
        assert.equal(reg.receipt.promote, false);
        assert.equal(reg.receipt.promotionPr, undefined);
        assert.deepEqual(reg.receipt.comparison.bNewFailures, [1]);
        assert.equal(gh.prs.length, 1);

        ctx.recorder.event('arg.variant.ab.promoted', {
          abId: win.receipt.abId,
          prNumber: win.receipt.promotionPr.number,
          nextVersion: win.receipt.promotionPr.nextVersion,
          branch: win.receipt.promotionPr.branch,
        });
        return { ok: true };
      } finally {
        gitRemote.cleanup();
      }
    },
  },
];
