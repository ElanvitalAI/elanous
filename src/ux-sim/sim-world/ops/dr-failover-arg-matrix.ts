import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { runDrFailoverGraph } from '../../../hq/dr-failover.js';
import { createDrSimHarness } from '../../../hq/dr-failover-sim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { DR_FAILOVER_SCENES, judgeDrScene, runDrScene, type DrSceneSpec } from './dr-failover-arg.js';

// The reboot must kill only the synthetic VM. Resume from its persisted world and graph journal.
async function rebootAndResume(scene: DrSceneSpec, root: string) {
  const world = join(root, 'reboot.world.json');
  const child = spawnSync(process.execPath, ['-e', `
    import { createDrSimHarness } from './src/hq/dr-failover-sim.ts';
    import { runDrFailoverGraph } from './src/hq/dr-failover.ts';
    const scene = ${JSON.stringify(scene)};
    const h = createDrSimHarness(scene, ${JSON.stringify(world)}, { allowReboot: true });
    await runDrFailoverGraph({ ports: h.ports, brains: h.brains, runsRoot: ${JSON.stringify(root)}, runId: scene.id });
  `], { cwd: join(import.meta.dir, '../../../..'), timeout: 60_000 });
  if (child.signal !== 'SIGKILL') throw new Error(`${scene.id}: expected VM SIGKILL, got ${child.signal ?? child.status}`);
  const h = createDrSimHarness(scene, world);
  if (!h.world().rebooted || h.world().leaseAcquires !== 1) throw new Error('Expected reboot after one lease acquisition');
  const result = await runDrFailoverGraph({ ports: h.ports, brains: h.brains, runsRoot: root, resumeRunId: scene.id });
  return judgeDrScene(scene, result, h.world());
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-FAILOVER-ARG',
  title: 'Verify unattended cloud failover survival and GUARDIAN ARG ledger',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'dr');
    const passed = new Set<string>();
    const failures: string[] = [];
    for (const scene of DR_FAILOVER_SCENES) {
      const v = scene.rebootAt ? await rebootAndResume(scene, root) : await runDrScene(scene, root);
      const problems = [...v.problems];
      for (const { node, recipe, effect } of scene.expect.heals ?? []) {
        const rows = v.result.argLedger.filter(row => row.node === node && row.recipe === recipe);
        const triage = rows.findIndex(row => row.verb === 'triage');
        if (triage < 0 || !rows.slice(triage + 1).some(row => row.verb === 'apply' && row.effect === effect && row.ok !== false)) {
          problems.push(`Missing triage and successful apply for ${node}/${recipe}`);
        }
      }
      ctx.recorder.event('dr-failover-scene', { id: scene.id, terminal: v.terminal, survived: v.survived, arg: v.argActions, problems });
      if (problems.length) failures.push(`${scene.id}: ${problems.join(', ')}`);
      else passed.add(scene.id);
    }
    // Pin the original 39 even as the matrix grows.
    for (const [group, count] of [['T', 11], ['U', 28]] as const) {
      for (let i = 1; i <= count; i++) {
        const id = `DRF-${group}${String(i).padStart(2, '0')}`;
        if (!passed.has(id)) failures.push(`${id} did not pass`);
      }
    }
    return failures.length ? simWorldFailure(failures.join('\n'), 'Failover matrix incomplete') : { ok: true };
  },
}];
