import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { liveBatchHost, loadFleetBatchPolicy, planFleetBatch, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERSEDE-44364',
  title: 'Fleet batch pins its starting version across an atomic switch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const versionA = join(root, 'versions', 'A', 'node_modules', 'elanous');
    const versionB = join(root, 'versions', 'B', 'node_modules', 'elanous');
    for (const version of [versionA, versionB]) {
      mkdirSync(join(version, 'bin'), { recursive: true });
      writeFileSync(join(version, 'bin', 'elanous.mjs'), '');
    }
    const current = join(root, 'current');
    symlinkSync(join(root, 'versions', 'A'), current);
    const entry = join(current, 'node_modules', 'elanous', 'bin', 'elanous.mjs');
    const goalsFile = join(root, 'goals.json');
    writeFileSync(goalsFile, JSON.stringify([{ goal: 'Verify batch version pin', contract: {
      contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
      core: [{ id: 'C1', claim: 'version remains pinned', security4: 'none', proof: { kind: 'sim', ref: 'fleet/SUPERSEDE-44364', status: 'new', driver: 'real' } }],
      edges: [{ id: 'E1', case: 'current switches', expect: 'pinned', proof: { kind: 'sim', ref: 'fleet/SUPERSEDE-44364', status: 'new', driver: 'real' } }],
      universe: [{ id: 'U1', universe: 'test', event: 'switch current', proof: { kind: 'sim', ref: 'fleet/SUPERSEDE-44364', status: 'new', driver: 'real' } }],
    } }]));
    const args = ['fleet', 'batch', '--goals-file', goalsFile, '--dry-run', '--json'];
    const treeCli = await simCli(args, { mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config') });
    if (treeCli.exitCode !== 0) return { ok: false, reason: `tree fleet CLI: ${treeCli.stderr}`, diff: treeCli.stdout };
    try {
      if (JSON.parse(treeCli.stdout).plan.startVersionRoot !== realpathSync(join(import.meta.dir, '../../../..'))) {
        return { ok: false, reason: 'tree CLI did not expose its starting version', diff: treeCli.stdout };
      }
    } catch { return { ok: false, reason: 'tree fleet CLI returned invalid JSON', diff: treeCli.stdout }; }
    const cli = await simCli(args, {
      allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
      beforeParse: () => { process.argv[1] = entry; },
    });
    if (cli.exitCode !== 0) return { ok: false, reason: `fleet CLI: ${cli.stderr}`, diff: cli.stdout };
    let plan: { startVersionRoot?: string };
    try { plan = JSON.parse(cli.stdout).plan; } catch { return { ok: false, reason: 'fleet CLI returned invalid JSON', diff: cli.stdout }; }
    symlinkSync(join(root, 'versions', 'B'), join(root, 'next'));
    renameSync(join(root, 'next'), current);
    const spawned: unknown[] = [];
    const common = { goals: [{ goal: 'Verify batch version pin' }], kind: 'child-harness', host: { ...liveBatchHost(), cpus: 8, load1: 0, totalRamMb: 32_768, freeRamMb: 32_768 }, policy: loadFleetBatchPolicy(), hqHost: null };
    const result = await runFleetBatch({ ...common, startVersionRoot: plan.startVersionRoot, fleet: {
      spawn: async (request) => { spawned.push(request.params?.startVersionRoot); return { ok: false, refused: 'captured', selection: null }; },
      collect: async () => ({ refused: 'captured' }), stop: async () => ({ ok: false, refused: 'captured' }),
    } });
    const expected = realpathSync(versionA);
    const ok = plan.startVersionRoot === expected && realpathSync(entry).startsWith(realpathSync(versionB))
      && result.plan.startVersionRoot === expected && spawned.length === 1 && spawned[0] === expected
      && !Object.hasOwn(planFleetBatch(common), 'startVersionRoot');
    ctx.recorder.event('fleet.pin', { plan: plan.startVersionRoot, current: realpathSync(entry), spawn: spawned, state: result.envelopes[0]?.state });
    return ok ? { ok: true } : { ok: false, reason: 'batch version pin or optional-field preservation failed', diff: JSON.stringify({ plan, spawn: spawned, result: result.plan }) };
  },
}];
