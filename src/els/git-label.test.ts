// ELS-GIT-AWARENESS-HERDR (OP #139752) — 판정식 ①④: labels are accurate (branch · ahead/behind · dirty · worktree
// root, against a real synthetic git repo) and a listing NEVER runs or waits for git on the request path: a slow git
// answer may not delay a label read (#39546 lesson — typing latency zero). Synthetic repos are the test universe.
import { describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
      (_root, cb) => { changed = cb; return () => {}; }, 0);
    labels.refresh(['/repo']); await tick(10);
    changed(); labels.refresh(['/repo']); await tick(10);
    expect(calls).toBe(1);
    first.resolve(result); await first.promise; await tick(0);
    labels.refresh(['/repo']); await tick(10);
    expect(calls).toBe(2);
  });
});

describe('SIDE-GIT-LABEL-STORM', () => {
  test('a change right after a probe waits for the gap, then is answered', async () => {
    let at = 0, calls = 0, changed = () => {};
    const labels = createGitLabels(async (root) => { calls++; return { branch: `b${calls}`, root, ahead: 0, behind: 0, dirty: false }; }, () => at, () => '/repo',
      (_root, cb) => { changed = cb; return () => {}; }, 100);
    labels.refresh(['/repo']); await tick(5);
    for (at = 10; at < 100; at += 10) { changed(); labels.refresh(['/repo']); await tick(1); }
    expect(calls).toBe(1);
    at = 100; labels.refresh(['/repo']); await tick(5);
    expect(calls).toBe(2);
    expect(labels.labelFor('/repo')?.branch).toBe('b2');
  });

  test('one listing is enough: a change inside the gap is looked at when the gap ends', async () => {
    let calls = 0, changed = () => {};
    const labels = createGitLabels(async (root) => { calls++; return { branch: `b${calls}`, root, ahead: 0, behind: 0, dirty: false }; }, undefined, () => '/repo',
      (_root, cb) => { changed = cb; return () => {}; }, 400);
    labels.refresh(['/repo']); await tick(10);
    changed(); labels.refresh(['/repo']); labels.refresh(['/repo']); await tick(10);
    expect(calls).toBe(1);
    for (let i = 0; i < 200 && calls < 2; i++) await tick(20);
    await tick(20);
    expect(calls).toBe(2);
    expect(labels.labelFor('/repo')?.branch).toBe('b2');
  });

  test('real folders: another checkout, objects and audit refs do not touch a label · its own index, a first remote ref and the config do', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'label-storm-')));
    try {
      const sh = (cwd: string, cmd: string) => execSync(`git -C ${JSON.stringify(cwd)} ${cmd}`, { stdio: 'pipe' }).toString().trim();
      const work = join(dir, 'work'), linked = join(dir, 'linked'), other = join(dir, 'other');
      mkdirSync(work); sh(work, 'init -b main'); sh(work, 'config user.email probe@elanous.local'); sh(work, 'config user.name probe');
      writeFileSync(join(work, 'seed.txt'), 's'); sh(work, 'add .'); sh(work, 'commit -m seed');
      sh(work, `worktree add ${JSON.stringify(linked)} -b linked`); sh(work, `worktree add ${JSON.stringify(other)} -b other`);
      const head = sh(work, 'rev-parse HEAD');
      const calls: string[] = [];
      const labels = createGitLabels(async (root) => { calls.push(root); return gitLabelRunner(root); }, undefined, undefined, undefined, 0);
      const look = async () => { await tick(400); labels.refresh([work, linked]); await tick(200); return calls.splice(0).sort(); };
      await look(); await look(); await look();   // the watch of a new folder may still report how it was made
      expect(await look()).toEqual([]);
      writeFileSync(join(other, 'seed.txt'), 'other'); sh(other, 'add .'); sh(work, `update-ref refs/op-audit/x ${head}`);
      expect(await look()).toEqual([]);
      sh(work, `update-ref refs/remotes/origin/main ${head}`);
      expect(await look()).toEqual([linked, work]);
      sh(linked, 'config branch.linked.remote origin');
      expect(await look()).toEqual([linked, work]);
      await look();
      sh(work, 'pack-refs --all');
      expect(await look()).toEqual([linked, work]);
      await look();
      writeFileSync(join(work, '.git', 'packed-refs'), readFileSync(join(work, '.git', 'packed-refs'), 'utf8').replaceAll(' refs/remotes/origin/main', ' refs/remotes/origin/next'));
      expect(await look()).toEqual([linked, work]);   // only packed-refs changed
      writeFileSync(join(linked, 'seed.txt'), 'mine'); sh(linked, 'add .');
      expect(await look()).toEqual([linked]);
      labels.refresh([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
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
      // no gap: this case is about the watcher, the gap has its own case above
      const labels = createGitLabels(async (root) => { calls++; return gitLabelRunner(root); }, undefined, undefined, undefined, 0);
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

  test('a `.git` folder without a HEAD makes no checkout of what is around it; a real one above it still counts', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'label-false-git-')));
    try {
      const inner = join(dir, 'inner');
      mkdirSync(join(inner, '.git', 'left-behind'), { recursive: true });
      expect(await gitLabelRunner(inner)).toBeNull();
      const watched: string[] = [];
      const labels = createGitLabels(async () => null, undefined, undefined, (root) => { watched.push(root); return () => {}; });
      labels.refresh([inner]); await tick(50);
      expect(watched).toEqual([]);
      execSync(`git -C ${JSON.stringify(dir)} init -b main`, { stdio: 'pipe' });
      expect((await gitLabelRunner(inner))?.root).toBe(dir);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
