// PROJECT-SPACE-ONBOARD: `els project add <repo>` creates 1 space + 1 eln coordinator + N hands
// with dedicated git worktrees/branches and valid declarative federation.yaml (zero HQ paths).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildProjectSpacePlan,
  defaultProjectHandCount,
  listOnboardedProjects,
  onboardProjectSpace,
} from './project-space-onboard.js';
import { parseWorkspaceConfig } from './workspace-config.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function initTempGitRepo(name: string): string {
  const root = mkdtempSync(join(tmpdir(), `proj-onboard-${name}-`));
  dirs.push(root);
  const repo = join(root, name);
  const run = (cwd: string, args: string[]) => {
    const res = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${new TextDecoder().decode(res.stderr)}`);
  };
  run(root, ['init', '-b', 'main', repo]);
  run(repo, ['config', 'user.email', 'test@example.com']);
  run(repo, ['config', 'user.name', 'Test User']);
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`);
  run(repo, ['add', 'README.md']);
  run(repo, ['commit', '-m', 'init']);
  return repo;
}

describe('PROJECT-SPACE-ONBOARD: els project add <repo>', () => {
  test('plans 1 space + 1 eln coordinator + default 2 hands with worktrees/branches and zero HQ path references', () => {
    const plan = buildProjectSpacePlan({ repoPath: '/tmp/my-todo-app' });
    expect(plan.spaceId).toBe('MY-TODO-APP');
    expect(plan.coordinatorSeat).toBe('MY-TODO-APP-COORD');
    expect(plan.hands).toHaveLength(defaultProjectHandCount());
    expect(plan.hands.map((h) => [h.seatId, h.runtime, h.branch])).toEqual([
      ['MY-TODO-APP-HAND-1', 'eln', 'my-todo-app/hand-1'],
      ['MY-TODO-APP-HAND-2', 'eln', 'my-todo-app/hand-2'],
    ]);
    // Zero HQ path coupling
    expect(plan.configPath).not.toContain('seat-state');
    expect(plan.configPath).not.toContain('elanous-hq');
  });

  test('provisions real git worktrees/branches and merges 3 projects into one valid federation.yaml idempotently', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'proj-fed-'));
    dirs.push(configDir);
    const sharedConfig = join(configDir, 'federation.yaml');

    const repoA = initTempGitRepo('todo-web');
    const repoB = initTempGitRepo('billing-api');
    const repoC = initTempGitRepo('mobile-kit');

    const resA = onboardProjectSpace({ repoPath: repoA, configPath: sharedConfig });
    const resB = onboardProjectSpace({ repoPath: repoB, hands: 3, runtime: 'codex', configPath: sharedConfig });
    const resC = onboardProjectSpace({ repoPath: repoC, handRuntimes: ['claude', 'eln'], configPath: sharedConfig });

    expect(resA.createdWorktrees).toHaveLength(2);
    expect(resB.createdWorktrees).toHaveLength(3);
    expect(resC.createdWorktrees).toHaveLength(2);

    // Every hand worktree exists on disk and points to its own branch
    for (const wt of [...resA.createdWorktrees, ...resB.createdWorktrees, ...resC.createdWorktrees]) {
      expect(existsSync(join(wt, 'README.md'))).toBe(true);
    }

    // Shared federation.yaml validates cleanly with parseWorkspaceConfig
    const yamlText = readFileSync(sharedConfig, 'utf8');
    expect(yamlText).not.toContain('seat-state');
    expect(yamlText).not.toContain('elanous-hq');
    const parsed = parseWorkspaceConfig(yamlText, sharedConfig);
    expect(parsed.errors).toEqual([]);
    expect(Object.keys(parsed.config!.spaces).sort()).toEqual(['BILLING-API', 'MOBILE-KIT', 'TODO-WEB']);
    expect(parsed.config!.seats['BILLING-API-COORD']!.runtime).toBe('eln');
    expect(parsed.config!.seats['BILLING-API-HAND-1']!.runtime).toBe('codex');
    expect(parsed.config!.seats['MOBILE-KIT-HAND-1']!.runtime).toBe('claude');
    expect(parsed.config!.seats['MOBILE-KIT-HAND-2']!.runtime).toBe('eln');

    // Re-running onboard on repoA is idempotent (reuses existing worktrees without error)
    const rerunA = onboardProjectSpace({ repoPath: repoA, configPath: sharedConfig });
    expect(rerunA.createdWorktrees).toEqual([]);
    expect(rerunA.reusedWorktrees).toHaveLength(2);

    // listOnboardedProjects reads back all 3 spaces
    const listed = listOnboardedProjects(sharedConfig);
    expect(listed.map((p) => p.spaceId).sort()).toEqual(['BILLING-API', 'MOBILE-KIT', 'TODO-WEB']);
  });

  test('dryRun validates plan without creating worktrees or writing config; non-git directory fails closed', () => {
    const repo = initTempGitRepo('dry-app');
    const configPath = join(repo, '.elanous', 'federation.yaml');
    const dry = onboardProjectSpace({ repoPath: repo, configPath, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.createdWorktrees).toEqual([]);
    expect(existsSync(configPath)).toBe(false);

    const nonGit = mkdtempSync(join(tmpdir(), 'proj-nongit-'));
    dirs.push(nonGit);
    expect(() => onboardProjectSpace({ repoPath: nonGit })).toThrow(/not a git repository/);
  });
});

test('win32 project plan derives the slug from the last component and honors a relocated worktree root', () => {
  const plan = buildProjectSpacePlan({ repoPath: 'C:/Users/홍길동/OneDrive/문서/Demo.git', worktreeRoot: 'D:/작업' }, 'win32');
  expect(plan.hands[0]!.worktreePath).toBe('D:\\작업\\demo-hand-1');
  expect(plan.configPath).toBe('C:\\Users\\홍길동\\OneDrive\\문서\\Demo.git\\.elanous\\federation.yaml');
});

test('Git cwd limit applies to the repository, not a long worktree destination', () => {
  const deep = 'C:\\Users\\홍길동' + '\\긴 프로젝트 폴더'.repeat(28);
  expect(() => buildProjectSpacePlan({ repoPath: deep }, 'win32')).toThrow(/Git.*(shorter|짧은)/);
  const plan = buildProjectSpacePlan({ repoPath: 'C:\\demo', worktreeRoot: deep }, 'win32');
  expect(plan.hands[0]!.worktreePath).toBe('\\\\?\\' + deep + '\\demo-hand-1');
});
