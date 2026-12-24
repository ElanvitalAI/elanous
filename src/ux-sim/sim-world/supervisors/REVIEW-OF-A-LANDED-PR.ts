import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40), BASE = 'b'.repeat(40), PR = '5503';
const diff = 'diff --git a/own.ts b/own.ts\n--- a/own.ts\n+++ b/own.ts\n@@ -1 +1 @@\n-old\n+landed\n';
const ok = (v: unknown) => ({ status: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
const bad = { status: 1, stdout: '', stderr: 'not found' };

async function review(root: string, kind: 'merged' | 'missing' | 'moved') {
  mkdirSync(root, { recursive: true });
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root);
  const inputs: string[] = [], compares: string[] = []; let branches = 0, diffRead = false;
  const pull = { number: 5503, title: 'landed change', body: '', state: kind === 'moved' ? 'open' : 'closed', merged: kind !== 'moved',
    html_url: 'https://github.com/example/repo/pull/5503', head: { sha: kind === 'missing' ? null : HEAD, ref: 'feature', repo: { name: 'repo', full_name: 'example/repo', owner: { login: 'example' } } },
    base: { sha: BASE, ref: 'main', repo: { full_name: 'example/repo' } } };
  const deps: SelfReviewCliDeps = {
    gh: args => {
      if (args[0] === 'api' && args[1] === `repos/{owner}/{repo}/pulls/${PR}`) return ok(pull);
      if (args[0] === 'api' && args[1]?.includes('/compare/')) { diffRead = true; compares.push(args[1]); return ok(diff); }
      if (args[0] === 'pr' && args[1] === 'diff') return ok(diff);
      if (args[0] === 'pr' && args[1] === 'view') return kind === 'missing' ? bad : ok({ state: kind === 'moved' ? 'OPEN' : 'MERGED', headRefOid: HEAD, headRefName: 'feature', isCrossRepository: false, headRepositoryOwner: { login: 'example' }, headRepository: { name: 'repo' }, url: pull.html_url, baseRefOid: BASE });
      return bad;
    },
    git: args => { if (args[0] === 'ls-remote') { branches++; return kind === 'moved' ? ok(`${diffRead ? 'c'.repeat(40) : HEAD}\trefs/heads/feature\n`) : bad; } return bad; },
    reviewPullRequest: async (input, llm) => { inputs.push(input.prDiff); await llm('review'); return { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [] }; },
    makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
    makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, print: () => {}, error: () => {},
    now: () => Date.now(), envModel: () => catalogRouteModelId('terra'), lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  const result = await runSelfReviewCliCommand([PR], { reviewerMix: null, json: true, noContextPack: true, full: true, save: 'pr' }, deps);
  const dir = join(root, 'review-results');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')) : [];
  const saved = files.map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as { headCommit?: string });
  return { row: result.results[0], inputs, branches, compares, diffRead, saved, judge: contractReviewEvidence(root, Number(PR), HEAD) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-OF-A-LANDED-PR', title: 'A landed pull request can be reviewed after its branch is deleted',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, source = process.env.ELANOUS_STATE_DIR_SOURCE;
    const config = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource();
    try {
      const landed = await review(join(ctx.universeRoot, 'landed'), 'merged');
      if (landed.row?.reviewed !== true || landed.row?.headCommit !== HEAD || landed.inputs[0] !== diff || !landed.compares.some(c => c.endsWith(`/compare/${BASE}...${HEAD}`)) || landed.saved.length !== 1 || landed.saved[0]?.headCommit !== HEAD)
        return simWorldFailure(`C1 expected the landed diff reviewed and saved once at ${HEAD}; observed ${JSON.stringify(landed)}.`);
      const moved = await review(join(ctx.universeRoot, 'moved'), 'moved');
      if (!moved.diffRead || moved.branches < 2 || moved.inputs.length !== 0 || moved.row?.reviewed !== false || moved.row?.refusal !== 'stale-head' || moved.saved.length !== 0)
        return simWorldFailure(`E1 expected moved open head refused without a save; observed ${JSON.stringify(moved)}.`);
      const missing = await review(join(ctx.universeRoot, 'missing'), 'missing');
      if (missing.row?.reviewed !== false || missing.row?.failureReason !== 'current-pr-head-unavailable' || missing.saved.length !== 0)
        return simWorldFailure(`E1 expected unreadable merged head refused as current-pr-head-unavailable without a save; observed ${JSON.stringify(missing)}.`);
      if (landed.row?.verdict !== 'pass' || landed.saved.length !== 1 || landed.saved[0]?.headCommit !== HEAD || landed.judge.reviewCoreClear !== true)
        return simWorldFailure(`U1 expected shipped review verdict pass and judge core clear at ${HEAD}; observed ${JSON.stringify({ row: landed.row, judge: landed.judge })}.`);
      return { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = source;
      if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, configSource);
    }
  },
}];
