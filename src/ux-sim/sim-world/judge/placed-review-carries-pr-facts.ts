import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { readPrViews, seedOutboxTar } from '../../../agent-substrate/review-placement.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLACED-REVIEW-CARRIES-PR-FACTS',
  title: 'Placed reviews use HQ facts and check the remote head',
  async run(ctx) {
    const priorPlaced = process.env.ELANOUS_REVIEW_PLACED;
    const priorOutbox = process.env.ELANOUS_REVIEW_OUTBOX;
    const priorConfig = getElanousConfigDirOverride();
    const priorSource = getElanousConfigDirOverrideSource();
    try {
      for (const mode of ['matching', 'fork', 'moved', 'mid-review', 'missing', 'unreadable', 'incomplete'] as const) {
        const outbox = join(ctx.universeRoot, mode, 'outbox');
        mkdirSync(outbox, { recursive: true });
        setElanousConfigDir(join(ctx.universeRoot, mode, 'hq'));
        const views = await readPrViews([5502], async () => JSON.stringify({
          number: 5502, title: 'HQ title', body: 'HQ body', state: 'OPEN',
          headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', baseRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          headRefName: 'feature/review', baseRefName: 'main', isCrossRepository: mode === 'fork',
          headRepository: { name: 'widgets' }, headRepositoryOwner: { login: 'acme' },
          url: 'https://github.com/acme/widgets/pull/5502', mergeCommit: null,
        }));
        const tar = seedOutboxTar(join(ctx.universeRoot, mode, 'hq'), [5502], views);
        assert.ok(tar);
        if (mode !== 'missing') execFileSync('tar', ['-C', outbox, '-xf', '-'], { input: tar });
        if (mode === 'unreadable') writeFileSync(join(outbox, 'pr-view', '5502.json'), '{broken');
        if (mode === 'incomplete') writeFileSync(join(outbox, 'pr-view', '5502.json'), JSON.stringify({ at: Date.now(), view: { headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } }));
        if (mode === 'matching') {
          const file = JSON.parse(readFileSync(join(outbox, 'pr-view', '5502.json'), 'utf8'));
          assert.deepEqual([file.view.title, file.view.body, file.view.headRefOid, file.view.baseRefOid, file.view.headRefName, file.view.baseRefName, file.view.state],
            ['HQ title', 'HQ body', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'feature/review', 'main', 'OPEN']);
        }
        process.env.ELANOUS_REVIEW_PLACED = '1';
        process.env.ELANOUS_REVIEW_OUTBOX = outbox;
        const h = harness({ headOwner: 'acme', headRepoName: 'widgets', prUrl: 'https://github.com/acme/widgets/pull/5502' });
        const calls: string[][] = [], gitCalls: string[][] = [];
        const original = h.deps.gh;
        h.deps.gh = (args, timeout) => {
          calls.push(args);
          if (args[0] === 'api' && args[1]?.includes('/pulls/')) return { status: 1, stdout: '', stderr: 'simulated REST outage' };
          return original(args, timeout);
        };
        h.deps.git = args => {
          gitCalls.push(args);
          if (args[0] === 'ls-remote') return { status: 0, stdout: `${mode === 'moved' || (mode === 'mid-review' && h.reviewInputs.length > 0) ? 'cccccccccccccccccccccccccccccccccccccccc' : 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'}\trefs/heads/feature/review\n`, stderr: '' };
          return { status: 1, stdout: '', stderr: 'not available in simulation' };
        };
        const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, save: 'fresh', noContextPack: true }, h.deps);
        ctx.recorder.event('placed-read', { mode, calls, gitCalls, result, emitted: h.emitted, inputs: h.reviewInputs });
        assert.equal(calls.filter(args => args[0] === 'pr' && args[1] === 'view').length, 0, 'placed review must not fall back to GraphQL');
        if (mode === 'matching' || mode === 'fork') {
          assert.ok(h.emitted.some(e => e.event === 'review.pr-view-handed'));
          assert.ok(gitCalls.some(args => args[0] === 'ls-remote' && args[1] === 'https://github.com/acme/widgets.git' && args[2] === 'refs/heads/feature/review'));
          assert.equal(calls.filter(args => args[0] === 'api' && args[1]?.includes('/git/ref/')).length, 0);
          assert.equal(result.failed, 0, JSON.stringify(result));
          assert.equal(h.reviewInputs.length, 1);
          assert.ok(h.reviewInputs[0]!.phaseIntent.includes('HQ body'));
          assert.equal(result.results[0]?.headCommit, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
          assert.equal(result.results[0]?.diffBaseCommit, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
          assert.equal(calls.filter(args => args[0] === 'api' && args[1]?.includes('/pulls/')).length, 0);
        } else if (mode === 'moved') {
          assert.ok(h.emitted.some(e => e.event === 'review.head-unconfirmed'));
          assert.equal(h.reviewInputs.length, 0, 'moved head must not reach reviewer');
          assert.ok(result.failed > 0, 'moved head must not save');
        } else if (mode === 'mid-review') {
          assert.equal(h.reviewInputs.length, 1);
          assert.ok(result.failed > 0, 'a head moved during review must not be saved');
        } else {
          assert.ok(h.emitted.some(e => e.event === 'review.pr-view-handed-unavailable'));
          assert.ok(calls.some(args => args[0] === 'api' && args[1]?.includes('/pulls/')));
          assert.ok(h.emitted.some(e => e.event === 'review.pr-view-rest-unavailable'));
        }
      }
      return { ok: true };
    } finally {
      if (priorPlaced === undefined) delete process.env.ELANOUS_REVIEW_PLACED; else process.env.ELANOUS_REVIEW_PLACED = priorPlaced;
      if (priorOutbox === undefined) delete process.env.ELANOUS_REVIEW_OUTBOX; else process.env.ELANOUS_REVIEW_OUTBOX = priorOutbox;
      if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig, priorSource);
    }
  },
}];
