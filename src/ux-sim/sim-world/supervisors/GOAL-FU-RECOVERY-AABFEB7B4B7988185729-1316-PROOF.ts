import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { checkShipHead, installCapsulePush } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, 'fu-recovery-1316-'));
  const savedEnv = Object.fromEntries(GIT_LOCATION_ENV_KEYS.map(k => [k, process.env[k]]));
  try {
    const shared = join(root, 'repo.git');
    const dest = join(root, 'destination.git');
    const cwd = join(root, 'tree');
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of GIT_LOCATION_ENV_KEYS) delete cleanEnv[key];
    const git = (at: string, ...args: string[]) =>
      execFileSync('git', args, { cwd: at, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

    git(root, 'init', '-q', '--bare', shared);
    git(root, 'init', '-q', '--bare', dest);
    git(shared, 'config', 'user.name', 'Worker');
    git(shared, 'config', 'user.email', 'worker@example.com');
    git(shared, 'worktree', 'add', '-q', '--orphan', '-b', 'main', cwd);

    mkdirSync(join(cwd, 'scripts/ratchets'), { recursive: true });
    mkdirSync(join(cwd, 'test'));
    writeFileSync(join(cwd, 'test/rules-contract.test.ts'), `
      import { expect, test } from 'bun:test';
      import { mkdtempSync } from 'node:fs';
      test('fixture', () => {
        const at = mkdtempSync(${JSON.stringify(join(root, 'fixture-'))});
        const g = (...args: string[]) => Bun.spawnSync(['git', '-C', at, ...args]).stdout.toString().trim();
        g('init', '-q');
        g('config', 'user.name', 'rules-review-sim');
        g('config', 'user.email', 'rules-review-sim@example.invalid');
        expect(g('config', '--file', at + '/.git/config', '--get', 'user.name')).toBe('rules-review-sim');
      });
    `);
    writeFileSync(join(cwd, 'scripts/ratchets/always-ratchets.test.ts'), "import { test } from 'bun:test';\ntest('ratchets', () => {});\n");
    writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), 'process.exit(0);\n');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'base');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

    const hooks = installCapsulePush(cwd);
    if (!hooks) return { ok: false, reason: 'installCapsulePush returned undefined', diff: '' };

    writeFileSync(join(cwd, 'change.ts'), 'export const fixed = true;\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'change');
    const head = git(cwd, 'rev-parse', 'HEAD');

    const config = join(shared, 'config');
    const before = readFileSync(config, 'utf8');

    // Direct checkShipHead call while GIT_DIR points to the shared bare repository must clear Git location env before running git/tests.
    process.env.GIT_DIR = shared;
    process.env.GIT_COMMON_DIR = shared;
    let shipError = '';
    try {
      checkShipHead(cwd, hooks, head);
    } catch (err) {
      shipError = err instanceof Error ? err.message : String(err);
    } finally {
      for (const key of GIT_LOCATION_ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }

    const pushed = spawnSync('git', ['push', '-q', dest, 'HEAD:refs/heads/change'], { cwd, env: cleanEnv, encoding: 'utf8' });
    const after = readFileSync(config, 'utf8');
    const unchanged = after === before;
    ctx.recorder.event('fu-recovery-1316', { shipError, pushStatus: pushed.status, unchanged });

    if (shipError || pushed.status !== 0 || !unchanged) {
      return {
        ok: false,
        reason: shipError ? `checkShipHead failed with inherited GIT_DIR: ${shipError}` : 'shared git config changed or push failed',
        diff: JSON.stringify({ shipError, pushStatus: pushed.status, pushStderr: pushed.stderr, unchanged }),
      };
    }
    return { ok: true };
  } finally {
    for (const key of GIT_LOCATION_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AABFEB7B4B7988185729-1316-PROOF',
  title: 'Capsule pre-push and checkShipHead clear inherited Git location env and keep shared repo config clean',
  run,
}];
