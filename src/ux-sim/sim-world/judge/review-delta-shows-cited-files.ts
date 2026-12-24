import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-SHOWS-CITED-FILES',
  title: 'Delta review delivers prior finding files within the reviewer input cap',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'cited-repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.test');
    writeFileSync(join(repo, 'src', 'prior.ts'), 'export const priorMarker = "cited-file-content";\n');
    writeFileSync(join(repo, 'src', 'own.ts'), 'export const ownMarker = "pr-code-content";\n');
    writeFileSync(join(repo, 'src', 'changed.ts'), 'export const version = 0;\n');
    git('add', '.'); git('commit', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo); git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'src', 'own.ts'), 'export const ownMarker = "pr-code-content";\nexport const version = 1;\n');
    git('commit', '-am', 'first');
    const previous = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src', 'changed.ts'), 'export const version = 2;\n');
    git('commit', '-am', 'fix');
    const head = git('rev-parse', 'HEAD');
    const fullDiff = git('diff', `${base}..${head}`);
    const deltaDiff = git('diff', `${previous}..${head}`);
    const oldState = process.env.ELANOUS_STATE_DIR;
    const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    try {
      const problems: string[] = [];
      for (const [row, finding, expected] of [
        ['C1-range', 'Fix `src/prior.ts:2-8` before merging', 'export const priorMarker = "cited-file-content";'],
        ['C1-section', 'Fix `src/prior.ts §handler` before merging', 'export const priorMarker = "cited-file-content";'],
        ['C1-no-file', 'Fix the broken handler before merging', 'export const ownMarker = "pr-code-content";'],
        ['E1-range', 'Fix `src/prior.ts:2-8` before merging', 'export const priorMarker = "cited-file-content";'],
        ['E1-section', 'Fix `src/prior.ts §handler` before merging', 'export const priorMarker = "cited-file-content";'],
        ['E1-no-file', 'Fix the broken handler before merging', 'export const ownMarker = "pr-code-content";'],
        ['U1', 'Fix `src/prior.ts:2-8` before merging', 'export const priorMarker = "cited-file-content";'],
      ] as const) {
        const state = join(ctx.universeRoot, `state-${row}`);
        mkdirSync(join(state, 'review-results'), { recursive: true });
        writeFileSync(join(state, 'review-results', `baseline-5502-${previous.slice(0, 12)}.json`), JSON.stringify({
          pr: '5502', headCommit: previous, reviewed: true, verdict: 'fail', mustFix: [finding], reviewInputChars: 3000, reviewDurationMs: 3000,
        }));
        process.env.ELANOUS_STATE_DIR = state;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        let prompt = ''; let cap: number | undefined; let delta = false;
        const deps: SelfReviewCliDeps = {
          gh(args) {
            const url = args[1] ?? '';
            if (args[0] === 'api' && url.includes('/compare/')) {
              const isDelta = url.includes(`${previous}...${head}`);
              return { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? (isDelta ? deltaDiff : fullDiff)
                : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: isDelta ? previous : base } }) };
            }
            if (args[1] === 'diff') return { status: 0, stdout: fullDiff, stderr: '' };
            const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
            const all: Record<string, unknown> = { title: 'Review fixture', body: '', headRefOid: head, isCrossRepository: false, headRefName: 'feature', baseRefName: 'main', baseRefOid: base, headRepositoryOwner: { login: 'fixture' }, headRepository: { name: 'fixture' }, url: 'https://github.com/fixture/fixture/pull/5502' };
            return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in all).map(f => [f, all[f]]))), stderr: '' };
          },
          git(args) {
            if (args[0] === 'ls-remote') return { status: 0, stdout: `${head}\trefs/heads/feature\n`, stderr: '' };
            const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
            return { status: r.status, stdout: r.stdout, stderr: r.stderr };
          },
          reviewRepositoryPath: repo,
          reviewPullRequest: (input, llm) => { cap = input.inputCapBytes; delta = !!input.deltaReview; return reviewPullRequest(input, async text => { prompt = text; await llm(text); return 'VERDICT: PASS\nMUST-FIX:\nSHOULD-FIX:\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED\n'; }); },
          renderReview: () => '',
          makeApiLlm: (model, options) => async () => { options?.onResolved?.('sim', model); return 'ok'; },
          makeAcpLlm: () => async () => 'ok', registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
          now: () => Date.now(), envModel: () => 'sim-model-a', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
        };
        const result = await runSelfReviewCliCommand(['5502'], { intent: 'Review the change', reviewerMix: null, json: true, noContextPack: true }, deps);
        const bytes = Buffer.byteLength(prompt);
        ctx.recorder.event('cited-review', { row, delta, bytes, cap, delivered: prompt.includes(expected) });
        if (!delta || !prompt.includes(expected) || cap === undefined || bytes > cap) {
          const reason = `${row}: expected delta reviewer input containing ${JSON.stringify(expected)} within its cap, observed delta=${delta}, present=${prompt.includes(expected)}, bytes=${bytes}, cap=${cap}, failed=${result.failed}`;
          problems.push(reason);
        }
      }
      if (problems.length) return { ok: false, reason: problems[0], diff: problems.join('\n') };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    }
  },
}];
