import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorld, destroyWorld, executeWorldScenario } from '../../world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-HQ-MOVE-DATE-SPAWN',
  title: 'HQ move uses a real wall clock in the simulated world',
  async run(ctx) {
    const previous = getTestStateRoot();
    const sandbox = process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED;
    const worldFile = join(import.meta.dir, '../../../../scenarios/ux-sim/sim-hq-move-world.yaml');
    const scenario = join(import.meta.dir, '../../../../scenarios/ux-sim/sim-hq-move.yaml');
    const source = readFileSync(worldFile, 'utf8');
    const spec = parse(source) as { hosts: { name: string }[] };
    const changedFile = join(ctx.universeRoot, 'changed-world.yaml');
    writeFileSync(changedFile, source.replace(`name: ${spec.hosts[1]!.name}`, 'name: alternate-target'));
    setTestStateRoot(ctx.universeRoot);
    // The kernel has already isolated this scene; runInWorld also blocks network and process access.
    process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = '1';
    try {
      for (const [path, expected] of [[worldFile, true], [changedFile, false]] as const) {
        const world = await createWorld(path);
        try {
          const result = await executeWorldScenario(world, scenario);
          const transfer = result.observations.find(row => row.event === 'transfer')?.verdict;
          const copy = result.observations.find(row => row.event === 'state-copy')?.verdict;
          const ssh = result.observations.find(row => row.event === 'fake-ssh-configured-hosts')?.verdict;
          const ok = result.pass === expected && (expected
            ? transfer === 'complete' && copy === 'verified:ledger=2,worktree=1,mail=1' && ssh?.split(',').length === 2
            : transfer !== 'complete' && ssh?.split(',').length === 1)
            && world.networkEvents.length === 0;
          ctx.recorder.event('hq-move', { expected, pass: result.pass, transfer, copy, ssh, network: world.networkEvents.length });
          if (!ok) return simWorldFailure(`HQ move expected pass=${expected}, observed ${JSON.stringify(result)}`);
        } finally { await destroyWorld(world); }
      }
      return { ok: true };
    } finally {
      setTestStateRoot(previous ?? null);
      if (sandbox === undefined) delete process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED;
      else process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = sandbox;
    }
  },
}];
