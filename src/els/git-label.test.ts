// ELS-GIT-AWARENESS-HERDR (OP #139752) — 판정식 ①④: labels are accurate (branch · ahead/behind · dirty · worktree
// root, against a real synthetic git repo) and a listing NEVER runs or waits for git on the request path: a slow git
// answer may not delay a label read (#39546 lesson — typing latency zero). Synthetic repos are the test universe.
import { describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitLabels, gitLabelRunner, type GitLabelRunner } from './git-label.js';

const tick = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

describe('createGitLabels (event-driven and off the request path)', () => {
  test('idle listings never rerun git; changes invalidate only their worktree', async () => {
    let at = 0;
    const calls: string[] = [];
    const changes = new Map<string, () => void>();
    const closed: string[] = [];
    const labels = createGitLabels(async (root) => {
      calls.push(root);
      return { branch: 'main', root, ahead: 0, behind: 0, dirty: calls.filter((x) => x === root).length > 1 };
    }, () => at, (cwd) => cwd.startsWith('/a/') ? '/a' : cwd,
    (root, changed) => { changes.set(root, changed); return () => { closed.push(root); }; });
    expect(labels.labelFor('/a')).toBeUndefined();
    labels.refresh(['/a', '/a/subdir', '/b']);
    await tick(10);
    expect(calls).toEqual(['/a', '/b']);
    for (at = 3_000; at <= 120_000; at += 3_000) { labels.refresh(['/a', '/a/subdir', '/b']); await tick(0); }
    expect(calls).toEqual(['/a', '/b']);
    changes.get('/a')!(); changes.get('/a')!();
    labels.refresh(['/a', '/a/subdir', '/b']);
    await tick(10);
    expect(calls).toEqual(['/a', '/b', '/a']);
    expect(labels.labelFor('/a/subdir')?.dirty).toBe(true);
    expect(labels.labelFor('/b')?.dirty).toBe(false);
    labels.refresh(['/b']);
    expect(closed).toEqual(['/a']);
  });

  test('change during a running probe is retained for a later refresh', async () => {
    let changed = () => {};
    let calls = 0;
    const first = Promise.withResolvers<{ branch: string; root: string; ahead: number; behind: number; dirty: boolean }>();
    const result = { branch: 'main', root: '/repo', ahead: 0, behind: 0, dirty: false };
    const labels = createGitLabels(() => { calls++; return calls === 1 ? first.promise : Promise.resolve(result); }, undefined, () => '/repo',
      (_root, cb) => { changed = cb; return () => {}; });
    labels.refresh(['/repo']); await tick(10);
    changed(); labels.refresh(['/repo']); await tick(10);
    expect(calls).toBe(1);
    first.resolve(result); await first.promise; await tick(0);
    labels.refresh(['/repo']); await tick(10);
    expect(calls).toBe(2);
  });
});

describe('gitLabelRunner (accuracy against a real synthetic repo — 판정식 ①)', () => {
  const git = (cwd: string, cmd: string): string => execSync(`git -C ${JSON.stringify(cwd)} ${cmd}`, { stdio: 'pipe' }).toString();
  const makeRepo = (dir: string, name: string): string => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    git(path, 'init');
    git(path, 'config user.email probe@elanous.local');
    git(path, 'config user.name probe');
    return path;
  };

  test('branch · dirty · ahead/behind · worktree root all match the repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'herdr-label-'));
    try {
      const upstream = join(dir, 'upstream.git');
      mkdirSync(upstream, { recursive: true });
      git(upstream, 'init --bare');
      const work = makeRepo(dir, 'work');
      git(work, 'checkout -b herdr-probe');
      git(work, `remote add origin ${JSON.stringify(upstream)}`);
      writeFileSync(join(work, 'seed.txt'), 's');
      git(work, 'add .');
      git(work, 'commit -m seed');
      git(work, 'push -u origin herdr-probe');
      const clean = await gitLabelRunner(work);
      expect(clean?.branch).toBe('herdr-probe');
      expect(clean?.dirty).toBe(false);
      expect(clean?.ahead).toBe(0);
      expect(clean?.root).toBe(realpathSync(work));   // macOS: git answers the resolved /private/tmp path
      writeFileSync(join(work, 'untracked.txt'), 'x');
      expect((await gitLabelRunner(work))?.dirty).toBe(false);
      writeFileSync(join(work, 'seed.txt'), 'changed');
      const dirty = await gitLabelRunner(work);
      expect(dirty?.branch).toBe('herdr-probe');
      expect(dirty?.dirty).toBe(true);
      writeFileSync(join(work, 'commit.txt'), 'y');
      git(work, 'add .');
      git(work, 'commit -m ahead');
      const ahead = await gitLabelRunner(work);
      expect(ahead?.dirty).toBe(false);
      expect(ahead?.ahead).toBe(1);
      expect(ahead?.behind).toBe(0);
      // a linked worktree: its root is itself, not the main checkout (herdr #4293 — open must not land on the repo's own ws)
      const linked = join(dir, 'linked');
      git(work, `worktree add ${JSON.stringify(linked)} -b linked-probe`);
      const label = await gitLabelRunner(linked);
      expect(label?.root).toBe(realpathSync(linked));
      expect(label?.branch).toBe('linked-probe');
    } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  test('real filesystem edits invalidate cached status without idle polling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'label-watch-'));
    try {
      const work = makeRepo(dir, 'work');
      writeFileSync(join(work, 'seed.txt'), 'before');
      git(work, 'add .'); git(work, 'commit -m seed');
      let calls = 0;
      const labels = createGitLabels(async (root) => { calls++; return gitLabelRunner(root); });
      const waitFor = async (predicate: () => boolean) => {
        for (let i = 0; i < 100 && !predicate(); i++) { labels.refresh([work]); await tick(20); }
        expect(predicate()).toBe(true);
      };
      await waitFor(() => labels.labelFor(work)?.dirty === false);
      const baseline = calls;
      await tick(150); labels.refresh([work]); await tick(30);
      expect(calls).toBe(baseline);
      writeFileSync(join(work, 'seed.txt'), 'after');
      await waitFor(() => labels.labelFor(work)?.dirty === true);
      expect(calls).toBeGreaterThan(baseline);
      labels.refresh([]);
    } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
  });

  test('a directory outside any repo answers null (no label)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'herdr-norepo-'));
    try { expect(await gitLabelRunner(dir)).toBeNull(); }
    finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
  });
});
