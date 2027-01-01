// FU-MAIN-4B818E222241A3EFF33B: exercise the actual readiness shell probe and identity judge on isolated Git repositories.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { loadReadinessContract, PROBES } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, parseProbe, probeScript } from '../../../kit/host-readiness/index.js';
import type { SimWorldScenario } from '../types.js';

const expected = [
  { ok: true, value: 'Worker <worker@example.com>' },
  { ok: true, value: 'Worker <worker@example.com>' },
  { ok: false, value: 'shared git config polluted: core.bare' },
  { ok: true, value: 'Worker <worker@example.com>' },
];

// The disabled version removes the real stray-config probe, as before its introduction in #50578.
export function measure(root: string, disable = false) {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'global-config') };
  for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const repo = join(root, 'repo'), tree = join(root, 'tree'), hub = join(root, 'hub.git'), hubTree = join(root, 'hub-tree');
  git('init', '-q', repo);
  git('-C', repo, '-c', 'user.name=Worker', '-c', 'user.email=worker@example.com', 'commit', '--allow-empty', '-qm', 'base');
  git('-C', repo, 'config', 'user.name', 'Worker');
  git('-C', repo, 'config', 'user.email', 'worker@example.com');
  git('-C', repo, 'worktree', 'add', '-q', '--detach', tree);
  git('clone', '-q', '--bare', repo, hub);
  git('-C', hub, 'config', 'user.name', 'Worker');
  git('-C', hub, 'config', 'user.email', 'worker@example.com');
  git('-C', hub, 'worktree', 'add', '-q', '--detach', hubTree);
  const lines = probeScript(loadReadinessPolicy()).split('\n').filter(line => line.includes('echo "git_name=') || (!disable && line.includes('git_shared_stray='))).join('\n');
  const identity = (path: string) => {
    const probe = parseProbe(execFileSync('sh', ['-c', 'R="$1"\n' + lines, 'probe', path], { env, encoding: 'utf8' }));
    const judge = PROBES.probeGitIdentity;
    if (typeof judge !== 'function') throw new Error('git identity probe is not registered');
    const { ok, value } = judge(probe, { hqVersion: null, maxPatchLag: loadReadinessContract().maxPatchLag });
    return { ok, value };
  };
  const cleanTree = identity(tree), cleanHub = identity(hubTree);
  git('-C', repo, 'config', 'core.bare', 'true');
  return [cleanTree, cleanHub, identity(tree), identity(hubTree)];
}
export const matchesContract = (actual: unknown) => JSON.stringify(actual) === JSON.stringify(expected);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4B818E222241A3EFF33B-PROOF',
  title: 'Shared bare pollution is detected without flagging a bare hub',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'shared-bare-'));
    try {
      const actual = measure(root);
      ctx.recorder.event('shared-bare.readiness', { actual });
      if (!matchesContract(actual)) return { ok: false, reason: 'C1 shared bare readiness differs', diff: JSON.stringify({ expected, actual }) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
