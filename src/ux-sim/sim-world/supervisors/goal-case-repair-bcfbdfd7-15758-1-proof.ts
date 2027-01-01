import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { guardSubagentResult, installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

export function reviewHookFixture(root: string, assertion = "expect(['.rules/reviews/fragment.md: .rules/30-harness/testing-gates.md']).toEqual([])", security = false) {
  const repo = join(root, 'repo'); mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  mkdirSync(join(repo, 'src/kit/gate-desk'), { recursive: true });
  for (const path of ['scripts/ci-isolation-hardcode-gate.ts', 'scripts/isolation-hardcode-baseline.txt', 'src/kit/gate-desk/failure-compare.ts']) copyFileSync(resolve(path), join(repo, path));
  const testFile = join(repo, 'scripts/ratchets/always-ratchets.test.ts');
  writeFileSync(testFile, "import { test, expect } from 'bun:test'; test('source review', () => expect([]).toEqual([]));\n");
  mkdirSync(join(repo, 'test')); copyFileSync(testFile, join(repo, 'test/rules-contract.test.ts'));
  git('add', '.'); const baseTree = git('write-tree'); const base = git('commit-tree', baseTree, '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', base);
  writeFileSync(testFile, `import { test, expect } from 'bun:test';\ntest('passing noise', () => expect(true).toBe(true));\ntest('source review missing', () => ${assertion});\n`);
  copyFileSync(testFile, join(repo, 'test/rules-contract.test.ts'));
  if (security) {
    mkdirSync(join(repo, 'src/auth'), { recursive: true });
    writeFileSync(join(repo, 'src/auth/entry.ts'), 'export const fixture = true;\n');
  }
  git('add', '.'); const tree = git('write-tree'); const head = git('commit-tree', tree, '-p', base, '-m', 'head');
  git('update-ref', 'refs/heads/main', head); git('symbolic-ref', 'HEAD', 'refs/heads/main'); git('reset', '--mixed', '-q', head);
  writeFileSync(join(repo, '.git/info/exclude'), 'node_modules\n');
  symlinkSync(resolve('node_modules'), join(repo, 'node_modules'), 'dir');
  const dir = installCapsulePush(repo)!;
  if (security) guardSubagentResult(dir, base, resolve('graphs/policies/security4-paths.yaml'));
  const run = (extraEnv: Record<string, string> = {}) => spawnSync(process.execPath, [join(dir, 'check.ts'), 'origin', ''], { cwd: repo, env: { ...env, ...extraEnv }, encoding: 'utf8', input: `HEAD ${head} refs/heads/ship ${'0'.repeat(40)}\n` });
  const runAsync = () => new Promise<number | null>((resolveRun, reject) => {
    const child = spawn(process.execPath, [join(dir, 'check.ts'), 'origin', ''], { cwd: repo, env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', reject); child.on('close', resolveRun);
    child.stdin.end(`HEAD ${head} refs/heads/ship ${'0'.repeat(40)}\n`);
  });
  return { run, runAsync, dir };
}

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Sim',
  GIT_AUTHOR_EMAIL: 'sim@example.invalid',
  GIT_COMMITTER_NAME: 'Sim',
  GIT_COMMITTER_EMAIL: 'sim@example.invalid',
};

export function exerciseHarvestFeedback(root: string): void {
  const repo = join(root, 'capsule-review');
  mkdirSync(join(repo, 'scripts', 'ratchets'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: gitEnv }).trim();
  git('init', '-q');
  git('config', 'user.email', 'sim@example.invalid');
  git('config', 'user.name', 'Sim');
  writeFileSync(join(repo, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
  writeFileSync(join(repo, 'scripts', 'ci-isolation-hardcode-gate.ts'), 'process.exit(0);\n');
  writeFileSync(join(repo, 'scripts', 'ratchets', 'before-push-check.ts'), `
    // source: #66521 — one fixture file and no omitted failures.
    console.log('BEFORE_PUSH_RATCHETS ' + JSON.stringify({ state: 'red', files: 1, more: 0, reds: [{
      test: 'source review assertion',
      said: '(fail) source review assertion\\nerror: expect(received).toEqual(expected)\\n- Expected  - 2\\n+ Received  + 2\\n-   reviewFragment: "received review fragment"\\n+   reviewFragment: "expected review fragment"\\n-   rulePath: ".rules/missing.md"\\n+   rulePath: ".rules/source-review.md"',
    }, {
      test: 'ordinary failure',
      said: '(fail) ordinary failure\\nerror: ordinary command failed',
    }] }));
  `);
  git('add', '.'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  writeFileSync(join(repo, 'source-change.ts'), 'export const changed = true;\n');
  git('add', '.'); git('commit', '-qm', 'source change');
  const head = git('rev-parse', 'HEAD');
  const dir = installCapsulePush(repo);
  assert.ok(dir, 'the real capsule installer must create the hook');
  const run = spawnSync(process.execPath, [join(dir!, 'check.ts'), 'origin'], {
    cwd: repo,
    input: `HEAD ${head} refs/heads/source-change ${'0'.repeat(40)}\n`,
    encoding: 'utf8',
    env: gitEnv,
  });
  assert.equal(run.status, 1, 'the failed source-review assertion must refuse the push');
  const feedback = pushFeedback(dir);
  assert.ok(feedback);
  assert.match(feedback.message, /\(fail\) source review assertion/);
  assert.match(feedback.message, /reviewFragment: "received review fragment"/);
  assert.match(feedback.message, /rulePath: "\.rules\/missing\.md"/);
  assert.match(feedback.message, /Fix these errors, commit and retry the push\./);
  assert.ok(feedback.message.split('\n').length <= 10, 'feedback remains bounded by the hook policy');
  assert.ok(!feedback.message.includes('(pass) unrelated passing test'), 'passing-test noise stays suppressed');
  writeFileSync(join(repo, 'scripts', 'ratchets', 'before-push-check.ts'), `
    // source: #66521 — one fixture file and no omitted failures.
    console.log('BEFORE_PUSH_RATCHETS ' + JSON.stringify({ state: 'red', files: 1, more: 0, reds: [{
      test: 'ordinary failure', said: '(fail) ordinary failure\\nerror: ordinary command failed',
    }] }));
  `);
  git('add', 'scripts/ratchets/before-push-check.ts'); git('commit', '-qm', 'ordinary failure fixture');
  const ordinaryHead = git('rev-parse', 'HEAD');
  const ordinary = spawnSync(process.execPath, [join(dir, 'check.ts'), 'origin'], {
    cwd: repo,
    input: `HEAD ${ordinaryHead} refs/heads/source-change ${head}\n`,
    encoding: 'utf8',
    env: gitEnv,
  });
  assert.equal(ordinary.status, 1);
  const ordinaryFeedback = pushFeedback(dir);
  assert.ok(ordinaryFeedback);
  assert.match(ordinaryFeedback.message, /\(fail\) ordinary failure/);
  assert.match(ordinaryFeedback.message, /error: ordinary command failed/);
  assert.ok(ordinaryFeedback.message.split('\n').length <= 10);
  rmSync(repo, { recursive: true, force: true });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-BCFBDFD7-15758-1-PROOF',
  title: 'Push feedback preserves review assertion details',
  async run(ctx) {
    exerciseHarvestFeedback(ctx.universeRoot);
    const { run, dir } = reviewHookFixture(ctx.universeRoot);
    const result = run();
    const feedback = JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8')).message as string;
    const security = reviewHookFixture(join(ctx.universeRoot, 'security'), undefined, true).run();
    const checks = {
      securityRefusal: security.status === 1 && security.stderr.includes('security-result-refused — push refused.'),
      refused: result.status === 1 && result.stderr.includes('harvest-autopsy — push refused.'),
      test: result.stderr.includes('source review missing') && feedback.includes('source review missing'),
      diff: result.stderr.includes('- []') && feedback.includes('+ ['),
      fragment: result.stderr.includes('.rules/reviews/fragment.md') && feedback.includes('.rules/reviews/fragment.md'),
      rule: result.stderr.includes('.rules/30-harness/testing-gates.md') && feedback.includes('.rules/30-harness/testing-gates.md'),
      noPassingNoise: !result.stderr.includes('passing noise') && !feedback.includes('passing noise'),
    };
    ctx.recorder.event('review-diagnostics', { checks });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'Review diagnostics missing', diff: JSON.stringify(checks) };
  },
}];
