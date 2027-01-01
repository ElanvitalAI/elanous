import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 60287;
const OLD_HEAD = 'cd3565a639bc924dd9d37b36178058f60117224b';
const REPAIRED_HEAD = '05829f0f4275015c54054b849fa0751dfe22f33d';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60287-PROOF',
  title: 'PR #60287 drops duplicate desktop registration, passes sim-pack ratchets, and lands once on a same-head receipt',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');

    // C1/E1: The duplicate desktop registration must be absent while the ops registration stays green on both engines.
    const dupPack = join(root, 'src/ux-sim/worlds/packs/desktop/ATELIER-EXPORT-PROVENANCE-MATCH.yaml');
    const dupExpect = join(root, 'src/ux-sim/worlds/expect/desktop/ATELIER-EXPORT-PROVENANCE-MATCH.json');
    if (existsSync(dupPack) || existsSync(dupExpect)) {
      return simWorldFailure(
        'Duplicate desktop registration for ATELIER-EXPORT-PROVENANCE-MATCH still exists',
        JSON.stringify({ dupPack: existsSync(dupPack), dupExpect: existsSync(dupExpect) }),
      );
    }

    const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-60287-scene-'));
    try {
      const atelier = await runSimWorlds({
        worldId: 'ops',
        seed: 1,
        engine: 'both',
        only: 'ATELIER-EXPORT-PROVENANCE-MATCH',
        stateRoot,
        runId: 'land-repair-60287-atelier',
        expectBaseFile: null,
        isolate: 'inline',
      });
      if (!atelier.ok || atelier.scenarios.length !== 2 || atelier.scenarios.some(row => row.verdict !== 'pass')) {
        return simWorldFailure(
          'ops/ATELIER-EXPORT-PROVENANCE-MATCH did not pass on both engines',
          JSON.stringify(atelier.scenarios),
        );
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }

    const ratchetCheck = spawnSync(
      process.execPath,
      ['test', '--timeout', '60000', 'scripts/ratchets/sim-pack-no-duplicate-scene.test.ts', 'scripts/ratchets/sim-pack-scene-has-expect.test.ts'],
      { cwd: root, encoding: 'utf8', timeout: 120_000 },
    );
    const output = ratchetCheck.stdout + ratchetCheck.stderr;
    if (ratchetCheck.status !== 0 || !output.includes('0 fail')) {
      return simWorldFailure('The sim-pack ratchet check did not pass', output.slice(-4000));
    }

    // U1: LandWorld refuses stale receipt head and lands once on a same-head green receipt.
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: PR,
        head: REPAIRED_HEAD,
        receiptHead: OLD_HEAD,
        files: ['src/ux-sim/sim-world/ops/atelier-export-provenance-match.ts'],
      });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'a stale receipt head must not land');
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(pr.number) !== 1 || world.violations.length) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'a same-head green receipt must land exactly once');
      }
    } finally {
      world.dispose();
    }

    ctx.recorder.event('land-repair-60287', { pr: PR, atelierEngines: 2, ratchetFiles: 2, status: 'passed' });
    return { ok: true };
  },
}];
