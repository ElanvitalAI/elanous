import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const id = 'TEST-UNIVERSE-WORKTREE-UNDER-PROD';
const worktreeModule = new URL('../../../harness/harness-worktree-add.ts', import.meta.url).href;

export function runTestUniverseWorktree(
  root: string,
  recorder: Pick<SimWorldRecorder, 'event'>,
): SimWorldScenarioOutcome {
  const home = join(root, 'home');
  const stateRoot = join(root, 'test-state');
  const repoRoot = join(root, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(repoRoot, { recursive: true });

  const env = { ...process.env, HOME: home, USERPROFILE: home, ELANOUS_STATE_DIR: stateRoot,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') };
  const script = `
    import { addHarnessWorktree } from ${JSON.stringify(worktreeModule)};
    import { prodInstanceRoot } from ${JSON.stringify(new URL('../../../instance/resolve.ts', import.meta.url).href)};
    const repoRoot = process.argv[1];
    const branch = process.argv[2];
    const result = addHarnessWorktree({ repoRoot, branch, base: 'HEAD' });
    console.log(JSON.stringify({ path: result.path, prodRoot: prodInstanceRoot() }));
  `;
  for (const args of [
    ['init', '-q'],
    ['-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', 'commit', '-qm', 'Fixture', '--allow-empty'],
  ]) {
    const git = spawnSync('git', args, { cwd: repoRoot, env, encoding: 'utf8' });
    if (git.status !== 0) throw new Error(git.error?.message ?? git.stderr);
  }

  const customRoot = join(home, 'configured-worktrees');
  for (const mode of ['default', 'configured']) {
    writeFileSync(join(stateRoot, 'config.json'), JSON.stringify(mode === 'default'
      ? {}
      : { tools: { selfImplement: { worktreeRoot: customRoot } } }));
    recorder.event('test-worktree-requested', { mode });
    const child = spawnSync(process.execPath, ['-e', script, repoRoot, `sim/${mode}`], { env, encoding: 'utf8' });
    if (child.status !== 0) throw new Error(child.error?.message ?? child.stderr);
    const { path, prodRoot } = JSON.parse(child.stdout.trim()) as { path: string; prodRoot: string };
    const location = relative(realpathSync(stateRoot), realpathSync(path));
    const insideState = location !== '' && location !== '..' && !location.startsWith(`..${sep}`) && !isAbsolute(location);
    const outsideStateTouched = existsSync(join(prodRoot, 'worktrees')) || existsSync(customRoot);
    recorder.event('test-worktree-observed', { mode, insideState, outsideStateTouched });
    if (!insideState || outsideStateTouched) {
      return { ok: false, diff: `${mode}: worktree escaped the test state root (${location})` };
    }
  }

  const prodRoot = prodInstanceRoot(home);
  mkdirSync(prodRoot, { recursive: true });
  writeFileSync(join(prodRoot, 'config.json'), JSON.stringify({
    tools: { selfImplement: { worktreeRoot: customRoot } },
  }));
  const production = spawnSync(process.execPath, ['-e', script, repoRoot, 'sim/production'], {
    env: { ...env, ELANOUS_STATE_DIR: prodRoot }, encoding: 'utf8',
  });
  if (production.status !== 0) throw new Error(production.error?.message ?? production.stderr);
  const { path: productionPath } = JSON.parse(production.stdout.trim()) as { path: string };
  const location = relative(realpathSync(home), realpathSync(productionPath));
  const insideConfiguredPool = location.startsWith(`configured-worktrees${sep}`);
  recorder.event('production-worktree-observed', { insideConfiguredPool });
  if (!insideConfiguredPool) return { ok: false, diff: `Production worktree missed its configured pool (${location})` };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Test harness worktrees stay under their universe state root',
  async run(ctx) {
    return runTestUniverseWorktree(ctx.universeRoot, ctx.recorder);
  },
}];
