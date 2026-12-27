import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupResource, liveFlowPorts } from './live.js';

const tempRoots: string[] = [];
const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function makeCase(files: (folder: string) => void, ignored = ['.env', 'node_modules', 'dist/', 'dist-keys/*.key', 'logs/*.log']) {
  const root = mkdtempSync(join('/tmp', 'ended-folder-scene-')), repo = join(root, 'repo'), state = join(root, 'state'), folder = join(repo, 'ended');
  tempRoots.push(root);
  mkdirSync(repo); mkdirSync(join(state, 'loop-agents', 'fleet-conductor'), { recursive: true });
  mkdirSync(join(repo, 'dist-keys')); mkdirSync(join(repo, 'logs'));
  writeFileSync(join(repo, 'dist-keys', '.gitkeep'), ''); writeFileSync(join(repo, 'logs', '.gitkeep'), '');
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.email', 'scene@example.test']); git(repo, ['config', 'user.name', 'scene']);
  writeFileSync(join(repo, 'tracked.txt'), 'tracked\n');
  writeFileSync(join(repo, '.gitignore'), `${ignored.join('\n')}\n`);
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), 'schema: 1\ncleanup:\n  rebuildable_ignored_path_parts:\n    - node_modules\n    - dist\n    - .cache\n    - .next\n    - apps/pwa/out\n');
  git(repo, ['add', '.']); git(repo, ['commit', '-m', 'base']);
  git(repo, ['worktree', 'add', '-b', 'ended', folder]);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
  writeFileSync(join(state, 'loop-agents', 'fleet-conductor', 'pr-terminal.json'), JSON.stringify({ 57063: { state: 'MERGED', at: 1 } }));
  files(folder);
  const head = git(folder, ['rev-parse', 'HEAD']);
  writeFileSync(join(state, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
    goals: { scene: { id: 'scene', pr: 57063, status: 'done', batch: 'batch', worktree: folder } },
    batches: { batch: { state: 'harvested' } },
  }));
  return { root: state, repo, folder, head };
}

const clean = () => { for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true }); };
afterEach(clean);

async function cleanup(folderSetup: ReturnType<typeof makeCase>) {
  return liveFlowPorts(folderSetup.root, folderSetup.repo, { pr: 57063 }, 'ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES').cleanup!({ pr: 57063, head: folderSetup.head }, 'folder');
}

describe('fleet/ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES', () => {
  test('keeps another goal folder at the same head when the recorded folder is absent', async () => {
    const setup = makeCase(() => {});
    const ledger = join(setup.root, 'loop-agents', 'fleet-conductor', 'ledger.json');
    writeFileSync(ledger, JSON.stringify({ goals: {
      ended: { pr: 57063, status: 'done', batch: 'batch', worktree: join(setup.repo, 'missing') },
      active: { pr: 57064, status: 'placed', batch: 'batch', worktree: setup.folder },
    }, batches: { batch: { state: 'harvested' } } }));
    const receipt = await cleanup(setup);
    expect(receipt.outcome).toBe('retained');
    expect(existsSync(setup.folder)).toBe(true);
  });

  test('resolves parent symlinks before comparing a recorded worktree to Git', async () => {
    const setup = makeCase(folder => { mkdirSync(join(folder, 'node_modules')); });
    const alias = join(setup.repo, 'parent-link');
    symlinkSync(setup.repo, alias, 'dir');
    const ledger = join(setup.root, 'loop-agents', 'fleet-conductor', 'ledger.json');
    const data = JSON.parse(readFileSync(ledger, 'utf8'));
    data.goals.scene.worktree = join(alias, 'ended');
    writeFileSync(ledger, JSON.stringify(data));
    expect(await cleanup(setup)).toMatchObject({ outcome: 'cleaned', code: 'folder-removed' });
    expect(existsSync(setup.folder)).toBe(false);
  });

  test('removes a folder whose only ignored files are rebuildable', async () => {
    const setup = makeCase(folder => { mkdirSync(join(folder, 'node_modules')); mkdirSync(join(folder, 'dist')); });
    const receipt = await cleanup(setup);
    expect(receipt).toMatchObject({ outcome: 'cleaned', code: 'folder-removed' });
    expect(() => git(setup.repo, ['worktree', 'list', '--porcelain'])).not.toThrow();
    expect(existsSync(setup.folder)).toBe(false);
  });

  test.each([
    ['.env beside node_modules', (folder: string) => { writeFileSync(join(folder, '.env'), 'secret'); mkdirSync(join(folder, 'node_modules')); }, '.env'],
    ['key inside dist-keys', (folder: string) => { mkdirSync(join(folder, 'dist-keys'), { recursive: true }); writeFileSync(join(folder, 'dist-keys', 'key.key'), 'key'); mkdirSync(join(folder, 'node_modules')); }, 'dist-keys/key.key'],
    ['log with data', (folder: string) => { mkdirSync(join(folder, 'logs'), { recursive: true }); writeFileSync(join(folder, 'logs', 'data.log'), 'data'); mkdirSync(join(folder, 'node_modules')); }, 'logs/data.log'],
  ])('keeps %s and names the ignored path', async (_name, files, expectedPath) => {
    const setup = makeCase(files);
    const receipt = await cleanup(setup);
    expect(receipt).toMatchObject({ outcome: 'retained', code: 'folder-holds-files' });
    expect(receipt.paths).toContain(expectedPath);
    expect(existsSync(setup.folder)).toBe(true);
  });

  test('keeps an untracked file even beside rebuildable ignored files', async () => {
    const setup = makeCase(folder => { mkdirSync(join(folder, 'node_modules')); writeFileSync(join(folder, 'untracked.txt'), 'keep'); });
    const receipt = await cleanup(setup);
    expect(receipt).toMatchObject({ outcome: 'retained', code: 'folder-holds-files', paths: ['untracked.txt'] });
    expect(existsSync(join(setup.folder, 'untracked.txt'))).toBe(true);
  });

  test('a read that takes too long, or processes that cannot be read, keep the folder', () => {
    const setup = makeCase(folder => { mkdirSync(join(folder, 'dist')); }), work = { pr: 57063, head: setup.head };
    let now = 0;
    expect(cleanupResource(setup.root, setup.repo, work, 'folder', { clock: () => (now += 200_000) })).toMatchObject({ outcome: 'retained', code: 'folder-unreadable' });
    expect(cleanupResource(setup.root, setup.repo, work, 'folder', { liveFolders: () => undefined })).toMatchObject({ outcome: 'retained', code: 'process-unknown' });
    expect(existsSync(setup.folder)).toBe(true);
  });

  test('removes only a rebuildable symlink and leaves its outside target', async () => {
    const setup = makeCase(folder => {
      const outside = join(folder, '..', 'outside-target');
      mkdirSync(outside); writeFileSync(join(outside, 'keep.txt'), 'keep');
      symlinkSync(outside, join(folder, 'node_modules'), 'dir');
    });
    const receipt = await cleanup(setup);
    expect(receipt).toMatchObject({ outcome: 'cleaned', code: 'folder-removed' });
    expect(existsSync(join(setup.folder, '..', 'outside-target', 'keep.txt'))).toBe(true);
  });
});




import { tmpdir } from 'node:os';



const gitOriginal = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

function setupRepoAndWorktree(root: string, name: string, branch: string): { repo: string; worktree: string } {
  const repo = join(root, 'repo');
  const worktree = join(root, name);
  mkdirSync(repo, { recursive: true });
  gitOriginal(repo, 'init', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), '*.local\nignored-dir/\n');
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), 'cleanup:\n  rebuildable_ignored_path_parts:\n    - node_modules\n    - dist\n');
  gitOriginal(repo, 'add', '.gitignore', 'graphs');
  gitOriginal(repo, 'commit', '-m', 'init');
  gitOriginal(repo, 'worktree', 'add', '-q', '-b', branch, worktree, 'main');
  gitOriginal(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  mkdirSync(join(root, 'loop-agents', 'fleet-conductor'), { recursive: true });
  writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'pr-terminal.json'), JSON.stringify({ 7: { state: 'MERGED', at: 1 } }));
  writeFileSync(
    join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'),
    JSON.stringify({
      goals: { goal: { id: 'goal', pr: 7, status: 'done', batch: 'batch', worktree } },
      batches: { batch: { state: 'harvested' } },
    }),
  );
  return { repo, worktree };
}

describe('cleanupResource', () => {
  test('retains a completed worktree containing a Git-ignored local file so it survives cleanup', () => {
    const root = mkdtempSync(join(tmpdir(), 'goal-flow-ignored-'));
    try {
      const { repo, worktree } = setupRepoAndWorktree(root, 'wt-ignored', 'goal-ignored');
      const ignoredFile = join(worktree, 'secret.local');
      writeFileSync(ignoredFile, 'local-secret-value\n');

      const receipt = cleanupResource(root, repo, { pr: 7, head: 'a'.repeat(40) }, 'folder');

      expect(receipt.outcome).toBe('retained');
      expect(receipt.code).toBe('folder-holds-files');
      expect(receipt.paths).toContain('secret.local');
      expect(existsSync(worktree)).toBe(true);
      expect(existsSync(ignoredFile)).toBe(true);
      expect(readFileSync(ignoredFile, 'utf8')).toBe('local-secret-value\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('removes a clean owned worktree and is idempotent on replay', () => {
    const root = mkdtempSync(join(tmpdir(), 'goal-flow-clean-'));
    try {
      const { repo, worktree } = setupRepoAndWorktree(root, 'wt-clean', 'goal-clean');

      const first = cleanupResource(root, repo, { pr: 7, head: 'a'.repeat(40) }, 'folder');
      expect(first.outcome).toBe('cleaned');
      expect(existsSync(worktree)).toBe(false);

      const replay = cleanupResource(root, repo, { pr: 7, head: 'a'.repeat(40) }, 'folder');
      expect(replay.outcome).toBe('retained');
      expect(replay.code).toBe('folder-not-owned');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
