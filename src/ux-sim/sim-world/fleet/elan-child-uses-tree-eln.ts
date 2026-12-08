// Done when a test Elan launches its child with the parent tree entry and
// a bare eln call inside that child also reaches the parent tree.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CHILD-USES-TREE-ELN',
  title: 'A test Elan child and its nested eln call use the parent tree',
  async run(ctx) {
    const root = realpathSync(ctx.universeRoot);
    const parentTree = join(root, 'parent-tree');
    const stateRoot = join(root, 'test-state');
    const installedBin = join(root, 'installed', 'bin');
    const repo = join(root, 'repo');
    const entry = join(parentTree, 'bin', 'elanous.mjs');
    const evidence = join(parentTree, 'bin', 'launch.txt');
    mkdirSync(join(parentTree, 'bin'), { recursive: true });
    mkdirSync(installedBin, { recursive: true });
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(installedBin, 'eln'), '#!/bin/sh\necho installed\n', { mode: 0o755 });
    // The synthetic tree entry exercises actual shell command lookup inside the child.
    writeFileSync(entry, `
if [ "$3" = probe-tree-entry ]; then
  printf '%s\\n' "$0"
else
  nested=$(eln probe-tree-entry) || exit
  printf '%s\\n' "$0" "$1" "$2" "$nested" > "${'$'}{0%/*}/launch.txt"
  printf '%s\\n' '{"sessionId":"synthetic","reply":"CHILD_HARNESS_END blocked End of launch probe"}'
fi
`);

    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const workdir = resolveElanWorkdirContract({
      run: 'tree-eln-probe', universe: 'test', prodRoot: join(root, 'prod-state'), stateRoot,
      configDir: stateRoot, stateDirSource: 'explicit',
      runtimeRoot: parentTree, installed: false, execPath: '/bin/sh', installedEln: null,
      repo, worktreeRoot: policy.workspaceDir, salvageRoot: policy.salvageDir,
      parentEnv: { PATH: [installedBin, '/usr/bin', '/bin'].join(delimiter) },
    }, loadElanWorkdirPolicy());
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => {
        if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
        return args[0] === 'rev-parse' ? 'synthetic-base\n' : '';
      },
      start: realChildHarnessHost.start,
      rssBytes: () => null,
    });

    const input = { owner: 'sim', goal: 'Probe the child launcher', params: { repo, workdir } };
    ctx.recorder.step('spawn-test-child');
    ctx.recorder.event('child-harness.parent-path', { first: installedBin });
    const child = await driver.spawn(input, policy, () => {});
    await driver.cleanup!(child.ref, policy);

    const [launchEntry, configFlag, configDir, nestedEntry] = existsSync(evidence)
      ? readFileSync(evidence, 'utf8').trimEnd().split('\n')
      : [];
    const observed = { launchEntry, configFlag, configDir, nestedEntry };
    ctx.recorder.event('child-harness.tree-eln.launch', { observed });
    const direct = launchEntry === entry && configFlag === '--config-dir' && configDir === stateRoot;
    const nested = nestedEntry === entry;
    ctx.recorder.event('child-harness.tree-eln.done-when', { direct, nested });
    return direct && nested ? { ok: true } : {
      ok: false, diff: `Expected the parent tree entry for both launches with test config; observed ${JSON.stringify(observed)}`,
    };
  },
}];
