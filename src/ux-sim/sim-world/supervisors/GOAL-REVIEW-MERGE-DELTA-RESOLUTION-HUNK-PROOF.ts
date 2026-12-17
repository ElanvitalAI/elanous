import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { mergeResolutionEvidence } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-MERGE-DELTA-RESOLUTION-HUNK-PROOF',
  title: 'A merge resolution reaches review without silent truncation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'resolution'); mkdirSync(root, { recursive: true });
    const local = gitAt(root);
    const git = (args: string[]) => local([...SMART_MERGE_IDENTITY, ...args], { env: {} });
    const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const put = (body: string) => writeFileSync(join(root, 'x'), body);
    run('init', '-q', '-b', 'main'); put('base\n'); run('add', 'x'); run('commit', '-qm', 'base');
    run('checkout', '-qb', 'feature'); put('feature\n'); run('commit', '-qam', 'feature');
    const old = run('rev-parse', 'HEAD'); run('checkout', '-q', 'main'); put('main\n'); run('commit', '-qam', 'main');
    run('checkout', '-q', 'feature'); if (git(['merge', '--no-commit', 'main']).status === 0) throw new Error('expected conflict');
    put('resolved\n'); run('add', 'x'); run('commit', '-qm', 'resolution');
    const head = run('rev-parse', 'HEAD');
    const evidence = mergeResolutionEvidence(old, head, git);
    if (!evidence.includes('해소 변경') || !evidence.includes('resolved') || mergeResolutionEvidence(head, head, git))
      return { ok: false, diff: 'resolution evidence missing or clean range nonempty' };
    const prompts: string[] = [];
    const text = evidence + '+resolution-line\n'.repeat(10000) + '+resolution-end\n';
    const review = await reviewPullRequest({ prDiff: text, phaseIntent: 'resolution', deltaReview: true }, async prompt => {
      prompts.push(prompt); return 'VERDICT: PASS';
    });
    if (!review.reviewed || prompts.length < 2 || (prompts.join('').match(/\+resolution-line/g) ?? []).length !== 10000 || !prompts.join('').includes('resolution-end'))
      return { ok: false, diff: 'resolution split lost content' };
    return { ok: true };
  },
}];
