// DEVELOPER-TICKET-TO-PR — partial evidence: the real PR body retains observed checks beyond the log excerpt.
import assert from 'node:assert/strict';
import { prBody } from '../../../self-implement/orchestrator.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOpenPullRequest } from '../../../tool-runtime/git-pr-runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEVELOPER-TICKET-TO-PR',
  title: 'Preserve check results in pull request descriptions',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'external-repo');
    mkdirSync(repo, { recursive: true });
    const gate = defaultSeams({ repoRoot: repo }).gate;
    const absent = await gate(repo);
    assert.equal(absent.passed, false);
    assert.equal(absent.testStepExecuted, false);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
    const checked = await gate(repo);
    assert.equal(checked.passed, true);
    assert.equal(checked.testStepExecuted, true);
    assert.ok(prBody('External issue', 'Implement change', checked.log).includes('- npm test: test=PASS · exit 0'));
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(2)"' } }));
    const failed = await gate(repo);
    assert.equal(failed.passed, false);
    assert.equal(failed.testStepExecuted, true);
    assert.ok(prBody('External issue', 'Implement change', failed.log).includes('- npm test: test=FAIL · exit 2'));
    const log = `${'x'.repeat(4000)}\n[test] PASS bun test test/widget.test.ts — 3 pass | 0 fail\n[test] FAIL bun test test/other.test.ts — 1 fail`;
    const body = prBody('External issue', 'Implement change', log);
    assert.ok(body.includes('- bun test test/widget.test.ts: test=PASS · 3 pass | 0 fail'));
    assert.ok(body.includes('- bun test test/other.test.ts: test=FAIL · 1 fail'));
    assert.ok(!prBody('External issue', 'Implement change', 'unknown').includes('## Checks run'));
    assert.throws(() => dispatchOpenPullRequest({ title: 'Fix issue', body }, {
      cwd: ctx.universeRoot, runner: () => ({ stdout: 'unknown', stderr: '', status: 0 }),
    }), /did not contain a pull request URL/);
    const result = dispatchOpenPullRequest({ title: 'Fix issue', body }, {
      cwd: ctx.universeRoot, runner: () => ({ stdout: 'https://github.com/other/repository/pull/17\n', stderr: '', status: 0 }),
    });
    assert.equal(result.url, 'https://github.com/other/repository/pull/17');
    ctx.recorder.event('partial-evidence', { checks: 'PR description preserves observed gate results; creation response is verified', remaining: 'external issue workflow and clarification' });
    return { ok: true };
  },
}];
