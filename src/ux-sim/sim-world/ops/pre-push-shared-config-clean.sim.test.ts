import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { loadReadinessContract, PROBES } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, parseProbe, probeScript } from '../../../kit/host-readiness/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pre-push-shared-config-clean.js';

test('shared bare pollution is named in linked worktrees without flagging a bare hub', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'shared-config-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('shared bare pollution is named in linked worktrees without flagging a bare hub', () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-config-test-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const repo = join(root, 'repo');
    const tree = join(root, 'tree');
    const hub = join(root, 'hub.git');
    const hubTree = join(root, 'hub-tree');
    git('init', '-q', repo);
    git('-C', repo, '-c', 'user.name=Worker', '-c', 'user.email=worker@example.com', 'commit', '--allow-empty', '-qm', 'base');
    git('-C', repo, 'config', 'user.name', 'Worker');
    git('-C', repo, 'config', 'user.email', 'worker@example.com');
    git('-C', repo, 'worktree', 'add', '-q', '--detach', tree);
    git('clone', '-q', '--bare', repo, hub);
    git('-C', hub, 'config', 'user.name', 'Worker');
    git('-C', hub, 'config', 'user.email', 'worker@example.com');
    git('-C', hub, 'worktree', 'add', '-q', '--detach', hubTree);
    const lines = probeScript(loadReadinessPolicy()).split('\n').filter(line => line.includes('echo "git_name=') || line.includes('git_shared_stray=')).join('\n');
    const identity = (path: string) => {
      const probe = parseProbe(execFileSync('sh', ['-c', 'R="$1"\n' + lines, 'probe', path], { env, encoding: 'utf8' }));
      const judge = PROBES.probeGitIdentity;
      if (typeof judge !== 'function') throw new Error('git identity probe is not registered');
      return judge(probe, { hqVersion: null, maxPatchLag: loadReadinessContract().maxPatchLag });
    };
    expect(identity(tree)).toMatchObject({ ok: true, value: 'Worker <worker@example.com>' });
    expect(identity(hubTree)).toMatchObject({ ok: true, value: 'Worker <worker@example.com>' });
    git('-C', repo, 'config', 'core.bare', 'true');
    expect(identity(tree)).toMatchObject({ ok: false, value: 'shared git config polluted: core.bare' });
    expect(identity(hubTree)).toMatchObject({ ok: true, value: 'Worker <worker@example.com>' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
