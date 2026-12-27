// A normal review reuses non-head PR facts; live head reads remain separate for freshness.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { BASE_NORMAL, HEAD_NORMAL, OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ONE-READ-PER-PR-FACT',
  title: 'A review reuses its PR facts',
  async run(ctx) {
    const root = join(ctx.universeRoot, `review-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const h = harness();
      const original = h.deps.gh;
      const contentReads: string[] = [];
      const duplicateDiff = 'diff --git a/x b/x\n+1\ndiff --git a/x b/x\n+2\n';
      const calls: string[] = [];
      h.deps.gh = (args, timeout) => {
        if (args[0] === 'api' && args[1]?.includes('/compare/')) return { status: 0, stdout: duplicateDiff, stderr: '' };
        if (args[0] === 'api' && args[1]?.includes('/contents/')) { contentReads.push(args[1]); return { status: 1, stdout: '', stderr: 'HTTP 404' }; }
        if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/pulls/5502') {
          calls.push(args[1]);
          return { status: 0, stderr: '', stdout: JSON.stringify({ number: 5502, title: 'Test', body: '', state: 'open', html_url: 'https://github.com/joosung80/elanous-agent/pull/5502', head: { sha: HEAD_NORMAL, ref: 'feature/review', repo: { name: 'elanous-agent', full_name: 'joosung80/elanous-agent', owner: { login: 'joosung80' } } }, base: { sha: BASE_NORMAL, ref: 'main', repo: { full_name: 'joosung80/elanous-agent' } } }) };
        }
        return original(args, timeout);
      };
      const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true, model: REVIEW_FIXTURE_MODEL }, h.deps);
      ctx.recorder.event('pr-fact-reads', { count: calls.length, reviewed: result.results[0]?.reviewed });
      if (JSON.stringify(contentReads) !== JSON.stringify(['repos/joosung80/elanous-agent/contents/x?ref=0123456789abcdef0123456789abcdef01234567']) || result.results[0]?.reviewerContextFailed !== 1) return { ok: false, reason: 'a repeated missing path must be read once and remain failed', diff: JSON.stringify({ contentReads, result }) };
      if (result.results[0]?.reviewed !== true || calls.length > 2 || calls.length < 1) return { ok: false, reason: 'expected a review with at most two PR fact reads', diff: JSON.stringify({ calls, result }) };
      // A fork's own branch is checked live via git rather than repeatedly querying its GitHub ref URL.
      const fork = harness();
      const fallback = fork.deps.gh;
      const refReads: string[] = [], branchReads: string[][] = [], forkRequests: string[] = [];
      fork.deps.git = args => {
        if (args[0] === 'ls-remote') {
          branchReads.push(args);
          return { status: 0, stdout: `${HEAD_NORMAL}\trefs/heads/feature/review\n`, stderr: '' };
        }
        return { status: 1, stdout: '', stderr: '' };
      };
      fork.deps.gh = (args, timeout) => {
        if (args[0] === 'api' && args[1]) forkRequests.push(args[1]);
        if (args[0] === 'api' && args[1]?.includes('/git/ref/')) refReads.push(args[1]);
        if (args[0] === 'api' && args[1] === 'repos/{owner}/{repo}/pulls/5503') return { status: 0, stderr: '', stdout: JSON.stringify({ number: 5503, title: 'Fork', body: '', state: 'open', html_url: 'https://github.com/joosung80/elanous-agent/pull/5503', head: { sha: HEAD_NORMAL, ref: 'feature/review', repo: { name: 'elanous-agent', full_name: 'forker/elanous-agent', owner: { login: 'forker' } } }, base: { sha: BASE_NORMAL, ref: 'main', repo: { full_name: 'joosung80/elanous-agent' } } }) };
        return fallback(args, timeout);
      };
      const forkResult = await runSelfReviewCliCommand(['5503'], { ...OPTS, json: true, noContextPack: true, model: REVIEW_FIXTURE_MODEL }, fork.deps);
      if (forkRequests.filter(url => url === 'repos/{owner}/{repo}/pulls/5503').length !== 1) return { ok: false, reason: 'a SHA-pinned fork review reads the PR facts once', diff: JSON.stringify(forkRequests) };
      if (forkResult.results[0]?.reviewed !== true || refReads.length !== 0 || branchReads.length < 2 || branchReads.some(args => args[1] !== 'https://github.com/forker/elanous-agent.git' || args[2] !== 'refs/heads/feature/review')) return { ok: false, reason: 'fork freshness must use its own live branch without REST ref reads', diff: JSON.stringify({ refReads, branchReads, forkResult }) };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
