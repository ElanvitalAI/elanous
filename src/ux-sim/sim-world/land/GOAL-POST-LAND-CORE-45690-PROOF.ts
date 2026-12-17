import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AcpAgent } from '../../../acp/client.js';
import { getAcpBackend } from '../../../acp/backend-registry.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { fileReviewLedgerStore } from '../../../kit/stage-ledger/review.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { exerciseClaudeReviewUpgrade } from '../judge/review-acp-bin-missing.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45690-PROOF',
  title: 'Review adapter resolution and real CLI failure ledger',
  async run(ctx) {
    const launch = await exerciseClaudeReviewUpgrade(join(ctx.universeRoot, 'upgrade'));
    const upgrade = launch.before === 'current adapter / 2.1.325' && launch.after === 'current adapter / 2.1.341' && launch.missing.startsWith('reviewer-bin-missing:');
    const root = join(ctx.universeRoot, 'cli');
    const install = join(root, 'install');
    const checkout = join(root, 'checkout');
    const command = 'sim-review-missing-acp';
    mkdirSync(install, { recursive: true });
    mkdirSync(join(checkout, 'node_modules/.bin'), { recursive: true });
    writeFileSync(join(checkout, 'node_modules/.bin', command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const head = '0123456789abcdef0123456789abcdef01234567';
      const base = 'aaaabbbbccccddddeeeeffff0000111122223333';
      let clock = 1000;
      const deps: SelfReviewCliDeps = {
        gh: args => {
          if (args[1] === 'diff' || (args[0] === 'api' && (args[1] ?? '').includes('/compare/'))) return { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
          const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
          const data: Record<string, unknown> = { title: 'Synthetic PR', body: '', headRefOid: head, headRefName: 'feature/review', baseRefName: 'main', baseRefOid: base, headRepositoryOwner: { login: 'joosung80' }, headRepository: { name: 'elanous-agent' }, url: 'https://github.com/joosung80/elanous-agent/pull/5503' };
          return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in data).map(f => [f, data[f]]))), stderr: '' };
        },
        reviewPullRequest,
        renderReview: () => 'rendered',
        makeApiLlm: () => async () => { throw new Error('unexpected API reviewer'); },
        makeAcpLlm: opts => makeAcpReviewLLM({ ...opts, cwd: checkout, backend: 'claude', backendSpec: { ...getAcpBackend('claude'), command, extraBinCandidates: [] }, env: { HOME: root, PATH: '' }, createAgent: agentOpts => new AcpAgent({ ...agentOpts, packageRoot: install }) }),
        registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
        now: () => (clock += 25), envModel: () => tierModel('best', 'openai-codex'),
        lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const outcomes = [];
      for (const pr of ['5503', '5504', '5505']) outcomes.push(await runSelfReviewCliCommand([pr], { intent: 'Synthetic acceptance', reviewerMix: null, acp: true, acpBackend: 'claude', json: true, placedBrain: { reviewer: 'claude-acp', account: 'default' } }, deps));
      const ledger = fileReviewLedgerStore(root).read();
      if (!ledger.ok) throw new Error('review ledger unreadable');
      const failures = ledger.rows.filter(r => r.phase === 'result' && r.meta?.reviewer === 'claude-acp' && r.meta?.failed === true && String(r.meta?.failureReason).startsWith('reviewer-bin-missing:'));
      const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 1 } };
      const failing = liveReviewFailureBlocks(root, policy);
      const next = decideReviewer({ pr: 5506, policy, signals: { codexLevel: null, claude: { account: 'default', home: null, looked: [], unmeasured: false }, grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: null, failing } });
      const cli = outcomes.every(o => o.results[0]?.reviewErrorCode === 'reviewer-bin-missing') && failures.length === 3 && failing['claude-acp'] === 'reviewer-bin-missing' && next.primary === 'claude-acp' && next.reviewer === 'gemini-acp';
      ctx.recorder.event('post-land-core-45690.proof', { upgrade, cli, failures: failures.length, reviewer: next.reviewer });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: Number(upgrade) + Number(cli) });
      return upgrade && cli ? { ok: true } : { ok: false, diff: `upgrade=${upgrade}; cli=${cli}; failures=${failures.length}; results=${JSON.stringify(outcomes.map(o => o.results))}; failing=${JSON.stringify(failing)}; reviewer=${next.reviewer}` };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
