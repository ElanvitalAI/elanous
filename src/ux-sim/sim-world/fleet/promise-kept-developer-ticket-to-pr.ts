// Exercise the orchestrator on an external repository; only the coding brain and PR server are simulated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldScenarios as existing } from './developer-ticket-to-pr.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-DEVELOPER-TICKET-TO-PR',
  title: 'An external issue becomes a checked pull request',
  async run(ctx) {
    const prior = await existing[0]!.run(ctx);
    assert.equal(prior.ok, true);
    const repo = join(ctx.universeRoot, 'other-repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
    writeFileSync(join(repo, 'check.cjs'), "if (require('node:fs').readFileSync('answer.txt', 'utf8') !== 'fixed\\n') process.exit(1);\n");
    writeFileSync(join(repo, 'answer.txt'), 'broken\n');
    git('add', '.'); git('commit', '-qm', 'initial');
    const gate = defaultSeams({ repoRoot: repo }).gate;
    const before = await gate(repo);
    assert.equal(before.passed, false);
    let opened: { title: string; body: string; head: string } | undefined;
    const issue = 'Issue #17: fix the answer';
    const result = await runSelfImplement({ feature: issue, completion: 'pr', memory: false, maxReworkRounds: 0,
      seams: seams({
        createWorktree: async ({ branch, base }) => { git('switch', '-qc', branch); return { path: repo, branch, base, resolvedBase: git('rev-parse', 'HEAD'), invokedHead: git('rev-parse', 'HEAD') }; },
        implement: async ({ cwd, feature }) => { assert.ok(feature.includes(issue)); writeFileSync(join(cwd, 'answer.txt'), 'fixed\n'); git('add', 'answer.txt'); git('commit', '-qm', 'fix issue'); return { ok: true, summary: 'Fix issue #17' }; },
        gate,
        openPr: async ({ title, body, head }) => { opened = { title, body, head }; return { url: 'https://github.com/other/repository/pull/17', number: 17 }; },
      }),
    });
    assert.equal(result.stage, 'pr-opened');
    assert.equal(result.prNumber, 17);
    assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'fixed\n');
    assert.ok(opened?.title.includes('Issue #17'));
    assert.ok(opened?.body.includes('- npm test: test=PASS · exit 0'));
    ctx.recorder.event('external-issue-pr', { stage: result.stage, pr: result.prNumber, checked: true });
    return { ok: true };
  },
}];
