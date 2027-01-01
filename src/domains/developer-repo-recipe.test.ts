import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findConnectedRecipeForCheckout, runDeveloperRepoRecipe } from './developer-repo-recipe.js';

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeWorkspace(): { stateRoot: string; repoDir: string } {
  const base = mkdtempSync(join(tmpdir(), 'dev-recipe-unit-'));
  tempRoots.push(base);
  const stateRoot = join(base, 'state');
  const repoDir = join(base, 'repo');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  return { stateRoot, repoDir };
}

function writeBunRepo(repoDir: string, passing = true): void {
  writeFileSync(join(repoDir, 'package.json'), JSON.stringify({
    name: 'unit-repo',
    version: '1.0.0',
    scripts: { test: 'bun test' },
  }));
  writeFileSync(join(repoDir, 'unit.test.ts'), passing
    ? "import { expect, test } from 'bun:test'; test('ok', () => expect(1).toBe(1));\n"
    : "import { expect, test } from 'bun:test'; test('fail', () => expect(1).toBe(2));\n");
}

describe('developer-repo-recipe', () => {
  test('resolves the train checkout to exactly one connected recipe without creating state', () => {
    const { stateRoot, repoDir } = makeWorkspace();
    expect(findConnectedRecipeForCheckout(stateRoot, repoDir)).toBeNull();
    expect(existsSync(join(stateRoot, 'developer'))).toBe(false);
    writeBunRepo(repoDir);
    runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'connected', repoPath: repoDir, recipePath: 'custom/recipe.yaml' });
    const alias = join(stateRoot, '..', 'alias');
    symlinkSync(repoDir, alias);
    expect(findConnectedRecipeForCheckout(stateRoot, alias)).toEqual({ repoId: 'connected', recipePath: 'custom/recipe.yaml' });
    const other = join(stateRoot, '..', 'other');
    mkdirSync(other);
    expect(findConnectedRecipeForCheckout(stateRoot, other)).toBeNull();
    runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'duplicate', repoPath: repoDir });
    expect(() => findConnectedRecipeForCheckout(stateRoot, repoDir)).toThrow('Multiple recipe connections');
  });

  test('repeated connect and approve are idempotent and survive concurrent two-process calls', async () => {
    const { stateRoot, repoDir } = makeWorkspace();
    writeBunRepo(repoDir, true);

    const first = runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'repo-1', repoPath: repoDir });
    expect(first.ok).toBe(true);
    expect(first.status).toBe('pending-approval');
    expect(first.replayed).toBe(false);

    const second = runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'repo-1', repoPath: repoDir });
    expect(second.ok).toBe(true);
    expect(second.status).toBe('pending-approval');
    expect(second.replayed).toBe(true);
    expect(second.recipeSha256).toBe(first.recipeSha256);

    // Two concurrent processes connecting a second repository at once.
    const repo2Dir = join(stateRoot, '..', 'repo-2');
    mkdirSync(repo2Dir, { recursive: true });
    writeBunRepo(repo2Dir, true);
    const script = join(stateRoot, '..', 'concurrent-connect.ts');
    writeFileSync(script, `import { runDeveloperRepoRecipe } from ${JSON.stringify(join(import.meta.dir, 'developer-repo-recipe.ts'))};
console.log(JSON.stringify(runDeveloperRepoRecipe(process.argv[2], { action: 'connect', repoId: 'repo-2', repoPath: process.argv[3] })));`);
    const runChild = () => new Promise<{ code: number; stdout: string }>((resolve, reject) => {
      const child = spawn('bun', [script, stateRoot, repo2Dir], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      child.stdout.on('data', chunk => { stdout += String(chunk); });
      child.on('error', reject);
      child.on('close', code => resolve({ code: code ?? 1, stdout }));
    });
    const [a, b] = await Promise.all([runChild(), runChild()]);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    const resA = JSON.parse(a.stdout) as { ok: boolean; replayed: boolean; recipeSha256: string };
    const resB = JSON.parse(b.stdout) as { ok: boolean; replayed: boolean; recipeSha256: string };
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    expect(resA.recipeSha256).toBe(resB.recipeSha256);
    expect([resA.replayed, resB.replayed].sort()).toEqual([false, true]);
  });

  test('failures never become offered, approved, or allowed', () => {
    const { stateRoot, repoDir } = makeWorkspace();
    writeBunRepo(repoDir, false);

    const failed = runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'bad-repo', repoPath: repoDir });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe('verification-failed');
    expect(failed.offeredForApproval).toBe(false);
    expect(failed.approved).toBe(false);
    expect(existsSync(join(repoDir, '.elanous/repo-recipe.yaml'))).toBe(false);

    expect(() => runDeveloperRepoRecipe(stateRoot, {
      action: 'approve',
      repoId: 'bad-repo',
      approver: 'alice@example.com',
    })).toThrow('did not pass clean-folder verification');

    const emptyDir = join(stateRoot, '..', 'empty-repo');
    mkdirSync(emptyDir, { recursive: true });
    expect(() => runDeveloperRepoRecipe(stateRoot, {
      action: 'connect',
      repoId: 'empty-repo',
      repoPath: emptyDir,
    })).toThrow('Could not detect install and check commands');

    expect(() => runDeveloperRepoRecipe(stateRoot, {
      action: 'check-pr',
      repoId: 'bad-repo',
      prNumber: 1,
      changedFiles: null,
    })).toThrow('changedFiles must be an array');
  });

  test('edges: path normalization, multi-repo isolation, and PR gate before/after human approval', () => {
    const { stateRoot, repoDir } = makeWorkspace();
    writeBunRepo(repoDir, true);

    const connected = runDeveloperRepoRecipe(stateRoot, { action: 'connect', repoId: 'repo-a', repoPath: repoDir });
    expect(connected.ok).toBe(true);

    // Before approval, even a PR with empty changedFiles is blocked.
    const blockedBeforeApprove = runDeveloperRepoRecipe(stateRoot, {
      action: 'check-pr',
      repoId: 'repo-a',
      prNumber: 1,
      changedFiles: [],
    });
    expect(blockedBeforeApprove.allowed).toBe(false);
    expect(blockedBeforeApprove.status).toBe('blocked');

    runDeveloperRepoRecipe(stateRoot, {
      action: 'approve',
      repoId: 'repo-a',
      approver: 'alice@example.com',
    });

    // Multi-repo isolation: repo-b is still unapproved.
    const repoB = runDeveloperRepoRecipe(stateRoot, {
      action: 'check-pr',
      repoId: 'repo-b',
      prNumber: 1,
      changedFiles: ['README.md'],
    });
    expect(repoB.allowed).toBe(false);

    // Windows backslash or ./ prefix still triggers the PR human approval gate.
    const prWin = runDeveloperRepoRecipe(stateRoot, {
      action: 'check-pr',
      repoId: 'repo-a',
      prNumber: 2,
      changedFiles: ['.\\' + '.elanous\\repo-recipe.yaml'],
      recipeContent: 'version: 1\nrepo: repo-a\ninstall: []\nchecks:\n  - bun test --bail\n',
    });
    expect(prWin.allowed).toBe(false);
    expect(prWin.waitingForHuman).toBe(true);
    expect(prWin.reason).toBe('recipe-change-requires-human-approval');

    // Path traversal is rejected.
    expect(() => runDeveloperRepoRecipe(stateRoot, {
      action: 'check-pr',
      repoId: 'repo-a',
      prNumber: 3,
      changedFiles: ['../outside.yaml'],
    })).toThrow('stay within the repository');
  });
});
