import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { requiresFullReviewAfterMainMerge } from '../../../agent-substrate/review-intent.js';
import { HEAD_B, HEAD_D, HEAD_NORMAL, OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { REVIEW_INTER_ROUND_POLICY_FILE } from '../../../kit/review-loop/inter-round.js';

test('only confirmed main-merge resolution failures select a full review', () => {
  expect(requiresFullReviewAfterMainMerge('main-merge-resolution-unknown')).toBe(true);
  expect(requiresFullReviewAfterMainMerge('main-merge-has-resolution-changes')).toBe(true);
  expect(requiresFullReviewAfterMainMerge('main-merge-tree-mismatch')).toBe(true);
  expect(requiresFullReviewAfterMainMerge('main-merge-tree-unavailable')).toBe(true);
  expect(requiresFullReviewAfterMainMerge('delta-diff-unavailable')).toBe(false);
  expect(requiresFullReviewAfterMainMerge('delta-assessment-incomplete')).toBe(false);
});

const repo = resolve(import.meta.dir, '../../../..');
for (const seed of [1, 2, 3]) {
  test(`merged head full review, seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'delta-review-scene-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'judge', packRoot: join(repo, 'src/ux-sim/worlds'), only: 'DELTA-REVIEW-AFTER-MAIN-MERGE',
        seed, engine: 'both', expectFile: join(repo, 'src/ux-sim/worlds/expect/judge/delta-review-after-main-merge.json'),
        expectBaseFile: null, runDir,
      });
      expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`), JSON.stringify(result.rows)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 60_000);
}

test('test CLI dispatches the merge scene in an isolated config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'delta-review-cli-'));
  try {
    const runId = 'delta-review-cli';
    const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'judge', '--only', 'DELTA-REVIEW-AFTER-MAIN-MERGE',
      '--engine', 'both', '--seed', '1', '--run-id', runId],
    { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
    expect(summary.scenarios.map((row: { engine: string; verdict: string }) => `${row.engine}:${row.verdict}`)).toEqual(['legacy:pass', 'graph:pass']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);

const policyDirs: string[] = [];
let previousPolicy: string | undefined;
function deltaFromR2Policy(on: boolean): void {
  const dir = mkdtempSync(join(tmpdir(), 'delta-review-policy-'));
  policyDirs.push(dir);
  const file = join(dir, 'review-inter-round.yaml');
  // Exercise incomplete assessments under the strict policy. Main's partial
  // assessment policy carries unjudged non-security findings into the next round.
  writeFileSync(file, readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8')
    .replace(/^delta_from_r2: (?:true|false)$/mu, `delta_from_r2: ${on}`)
    .replace(/^(\s*partial_assessment:) (?:true|false)$/mu, '$1 false'));
  previousPolicy = process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
  process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = file;
}
afterEach(() => {
  if (previousPolicy === undefined) delete process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
  else process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = previousPolicy;
  previousPolicy = undefined;
  for (const dir of policyDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

  test('DELTA-REVIEW-AFTER-MAIN-MERGE full fallback with delta-from-r2 enabled', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const MERGE_BASE_SHA = 'f'.repeat(40);
    const PR_OWN_DIFF = 'diff --git a/shared.ts b/shared.ts\n-MAIN line\n+RESOLVED PR+MAIN line\n';
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? 'diff --git a/main-only.ts b/main-only.ts\n+main merge\n' : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      const command = args.join(' ');
      if (command === `rev-list --first-parent ${HEAD_B}`) return { status: 0, stdout: `${HEAD_B}\n${HEAD_NORMAL}\n`, stderr: '' };
      if (command === `rev-list --first-parent --reverse --merges ${HEAD_NORMAL}..${HEAD_B}`) return { status: 0, stdout: `${HEAD_B}\n`, stderr: '' };
      if (command === `rev-list --parents -n 1 ${HEAD_B}`) return { status: 0, stdout: `${HEAD_B} ${HEAD_NORMAL} ${HEAD_D}\n`, stderr: '' };
      if (command.startsWith('rev-parse --verify refs/elanous/review-base/')) return { status: 0, stdout: `${HEAD_D}\n`, stderr: '' };
      if (args[0] === 'show' && args.includes('--remerge-diff')) return { status: 0, stdout: 'diff --git a/shared.ts b/shared.ts\n+resolved\n', stderr: '' };
      if (args[0] === 'diff' || args[0] === 'show') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'rev-parse' || args[0] === 'fetch' || args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'remote') return { status: 1, stdout: '', stderr: '' };
      return { status: 1, stdout: '', stderr: `unexpected git command: ${command}` };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(0);
      expect(h.reviewInputs).toHaveLength(1);
      expect(h.reviewInputs[0]?.prDiff).toContain('RESOLVED PR+MAIN line');
      expect(h.reviewInputs[0]?.prDiff).not.toContain('main-only.ts');
      expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass', headCommit: HEAD_B,
        reviewedDiff: 'merge-base', mergeBase: MERGE_BASE_SHA, mergeBaseReason: 'main-merge-has-resolution-changes',
        deltaOutcome: 'healed-full-review',
        deltaHeal: { cause: 'main-merge-has-resolution-changes', prescription: 'merge-base-review', result: 'verdict-pass' } });
      expect(outcome.results[0]?.refusal).toBeUndefined();
      expect(h.emitted.some(row => row.event === 'review.needs-clean-branch')).toBe(false);
      expect(h.emitted.find(row => row.event === 'review.merge-base-review')?.data)
        .toMatchObject({ pr: '5502', head: HEAD_B, mergeBase: MERGE_BASE_SHA, result: 'admitted' });
    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('DELTA-REVIEW-AFTER-MAIN-MERGE real git merge with delta-from-r2 enabled', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const HEAD_NORMAL = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'shared.ts'), 'main\n');
    git('commit', '-am', 'main');
    const MERGE_BASE_SHA = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    const merge = spawnSync('git', ['-C', repo, 'merge', '--no-edit', 'main'], { encoding: 'utf8' });
    expect(merge.status).not.toBe(0);
    writeFileSync(join(repo, 'shared.ts'), 'RESOLVED PR+MAIN line\n');
    git('add', '.'); git('commit', '-m', 'resolve');
    const HEAD_B = git('rev-parse', 'HEAD');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const PR_OWN_DIFF = 'diff --git a/shared.ts b/shared.ts\n-MAIN line\n+RESOLVED PR+MAIN line\n';
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? 'diff --git a/main-only.ts b/main-only.ts\n+main merge\n' : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(0);
      expect(h.reviewInputs).toHaveLength(1);
      expect(h.reviewInputs[0]?.prDiff).toContain('RESOLVED PR+MAIN line');
      expect(h.reviewInputs[0]?.prDiff).not.toContain('main-only.ts');
      expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass', headCommit: HEAD_B,
        reviewedDiff: 'merge-base', mergeBase: MERGE_BASE_SHA, mergeBaseReason: 'main-merge-has-resolution-changes',
        deltaOutcome: 'healed-full-review',
        deltaHeal: { cause: 'main-merge-has-resolution-changes', prescription: 'merge-base-review', result: 'verdict-pass' } });
      expect(outcome.results[0]?.refusal).toBeUndefined();
      expect(h.emitted.some(row => row.event === 'review.needs-clean-branch')).toBe(false);
      expect(h.emitted.find(row => row.event === 'review.merge-base-review')?.data)
        .toMatchObject({ pr: '5502', head: HEAD_B, mergeBase: MERGE_BASE_SHA, result: 'admitted' });
    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  // origin/main 62a7f198f3a928fc3244defcfc80d6c29fc8cf52 self-review-cli: Expected: 0; Received: 1.
  // Current implementation: the same fixture passes after one automatic full review.
  test('DELTA-REVIEW-AFTER-MAIN-MERGE incomplete delta after clean main merge', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const HEAD_NORMAL = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'main.ts'), 'main\n');
    git('add', '.'); git('commit', '-m', 'main');
    const MERGE_BASE_SHA = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    git('merge', '--no-edit', 'main');
    writeFileSync(join(repo, 'shared.ts'), 'feature continued\n');
    git('commit', '-am', 'continue');
    const HEAD_B = git('rev-parse', 'HEAD');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Missing input validation', 'Incorrect output formatting'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const PR_OWN_DIFF = 'diff --git a/shared.ts b/shared.ts\n-MAIN line\n+RESOLVED PR+MAIN line\n';
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? 'diff --git a/main-only.ts b/main-only.ts\n+main merge\n' : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(0);
      expect(h.reviewInputs).toHaveLength(2);
      expect(h.reviewInputs[1]?.prDiff).toContain('-base\n+feature continued');
      expect(h.reviewInputs[1]?.prDiff).not.toContain('main-only.ts');
      expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass', headCommit: HEAD_B,
        deltaOutcome: 'healed-full-review',
        deltaHeal: { cause: 'delta-assessment-incomplete', prescription: 'full-review-once', result: 'verdict-pass' } });
      expect(outcome.results[0]?.refusal).toBeUndefined();
      expect(h.emitted.some(row => row.event === 'review.needs-clean-branch')).toBe(false);

    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('DELTA-REVIEW-AFTER-MAIN-MERGE incomplete delta without a main merge keeps its refusal', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const HEAD_NORMAL = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'main.ts'), 'main\n');
    git('add', '.'); git('commit', '-m', 'main');
    const MERGE_BASE_SHA = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature continued\n');
    git('commit', '-am', 'continue');
    const HEAD_B = git('rev-parse', 'HEAD');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Missing input validation', 'Incorrect output formatting'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const PR_OWN_DIFF = git('diff', `${MERGE_BASE_SHA}...${HEAD_B}`);
    const DELTA_DIFF = git('diff', `${HEAD_NORMAL}..${HEAD_B}`);
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? DELTA_DIFF : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(1);
      expect(h.reviewInputs).toHaveLength(2);
      expect(h.reviewInputs[1]?.phaseIntent).toContain('Incorrect output formatting');
      expect(outcome.results[0]).toMatchObject({ reviewed: false, deltaOutcome: 'refused', deltaRefusal: 'delta-assessment-incomplete' });
      expect(h.emitted.some(row => row.event === 'review.delta-heal' && row.data.prescription === 'full-review-once')).toBe(false);
    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('DELTA-REVIEW-AFTER-MAIN-MERGE exposes full review failure after incomplete delta', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const HEAD_NORMAL = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'main.ts'), 'main\n');
    git('add', '.'); git('commit', '-m', 'main');
    const MERGE_BASE_SHA = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    git('merge', '--no-edit', 'main');
    writeFileSync(join(repo, 'shared.ts'), 'feature continued\n');
    git('commit', '-am', 'continue');
    const HEAD_B = git('rev-parse', 'HEAD');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Missing input validation', 'Incorrect output formatting'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const PR_OWN_DIFF = 'diff --git a/shared.ts b/shared.ts\n-MAIN line\n+RESOLVED PR+MAIN line\n';
    const h = harness({ reviews: [{ verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] },
      { verdict: 'fail', reviewed: false, mustFix: [], shouldFix: [], failureReason: 'sim transport failure' }] });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? 'diff --git a/main-only.ts b/main-only.ts\n+main merge\n' : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true, model: REVIEW_FIXTURE_MODEL }, h.deps);
      expect(h.reviewInputs).toHaveLength(2);
      expect(outcome.failed).toBe(1);
      expect(outcome.results[0]).toMatchObject({ reviewed: false, verdict: null, failureReason: 'sim transport failure [full-review-once]',
        deltaOutcome: 'refused', deltaHeal: { cause: 'delta-assessment-incomplete', prescription: 'full-review-once',
          result: 'refused-sim transport failure [full-review-once]' } });

    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });

  // origin/main 62a7f198f3a928fc3244defcfc80d6c29fc8cf52 self-review-cli: Expected: 0; Received: 1.
  test('DELTA-REVIEW-AFTER-MAIN-MERGE real merge with unavailable resolution', async () => {
    deltaFromR2Policy(true);
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-merge-main-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Review Test');
    git('config', 'user.email', 'review@example.test');
    writeFileSync(join(repo, 'shared.ts'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'feature');
    writeFileSync(join(repo, 'shared.ts'), 'feature\n');
    git('commit', '-am', 'feature');
    const HEAD_NORMAL = git('rev-parse', 'HEAD');
    git('checkout', 'main');
    writeFileSync(join(repo, 'shared.ts'), 'main\n');
    git('commit', '-am', 'main');
    const MERGE_BASE_SHA = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', repo);
    git('checkout', 'feature');
    const merge = spawnSync('git', ['-C', repo, 'merge', '--no-edit', 'main'], { encoding: 'utf8' });
    expect(merge.status).not.toBe(0);
    writeFileSync(join(repo, 'shared.ts'), 'RESOLVED PR+MAIN line\n');
    git('add', '.'); git('commit', '-m', 'resolve');
    const HEAD_B = git('rev-parse', 'HEAD');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const PR_OWN_DIFF = 'diff --git a/shared.ts b/shared.ts\n-MAIN line\n+RESOLVED PR+MAIN line\n';
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
    const originalGh = h.deps.gh;
    h.deps.gh = (args, timeoutMs) => {
      const url = args[1] ?? '';
      if (args[0] === 'api' && url.includes('/compare/')) {
        const delta = url.includes(`${HEAD_NORMAL}...${HEAD_B}`);
        if (args.includes('Accept: application/vnd.github.diff')) return { status: 0,
          stdout: delta ? 'diff --git a/main-only.ts b/main-only.ts\n+main merge\n' : PR_OWN_DIFF, stderr: '' };
        return { status: 0, stdout: JSON.stringify({ status: 'ahead',
          merge_base_commit: { sha: delta ? HEAD_NORMAL : MERGE_BASE_SHA } }), stderr: '' };
      }
      const result = originalGh(args, timeoutMs);
      if (args[0] === 'pr' && args[1] === 'view' && result.status === 0) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
      }
      return result;
    };
    h.deps.git = (args) => {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
      if (args[0] === 'show' && args.includes('--remerge-diff')) return { status: 1, stdout: '', stderr: 'remerge unavailable' };
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    try {
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(0);
      expect(h.reviewInputs).toHaveLength(1);
      expect(h.reviewInputs[0]?.prDiff).toContain('RESOLVED PR+MAIN line');
      expect(h.reviewInputs[0]?.prDiff).not.toContain('main-only.ts');
      expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass', headCommit: HEAD_B,
        reviewedDiff: 'merge-base', mergeBase: MERGE_BASE_SHA, mergeBaseReason: 'main-merge-resolution-unknown',
        deltaOutcome: 'healed-full-review',
        deltaHeal: { cause: 'main-merge-resolution-unknown', prescription: 'merge-base-review', result: 'verdict-pass' } });
      expect(outcome.results[0]?.refusal).toBeUndefined();
      expect(h.emitted.some(row => row.event === 'review.needs-clean-branch')).toBe(false);
      expect(h.emitted.find(row => row.event === 'review.merge-base-review')?.data)
        .toMatchObject({ pr: '5502', head: HEAD_B, mergeBase: MERGE_BASE_SHA, result: 'admitted' });
    } finally {
      if (typeof previousRoot === 'undefined') delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });
