import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import { simPackCollisions } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'CAPTURE-SEND-LIST-HOLDS-DESIGN-AND-NOTES';
const slug = 'capture-send-list-holds-design-and-notes';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-75DC12DDC7BDE4802150-24858-PROOF',
  title: 'Capture destinations and scene registration survive the recovery',
  async run(ctx) {
    const repo = join(import.meta.dir, '../../../..');
    const dirs = [join(repo, 'src/ux-sim/sim-world/desktop'), join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/desktop'), join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect/desktop')];
    for (const dir of dirs) {
      const matching = readdirSync(dir).filter(name => name.toLowerCase() === `${slug}${dir.includes('sim-world/desktop') ? '.ts' : dir.includes('packs/desktop') ? '.yaml' : '.json'}`);
      assert.deepEqual(matching, [`${slug}${dir.includes('sim-world/desktop') ? '.ts' : dir.includes('packs/desktop') ? '.yaml' : '.json'}`], `case-only duplicate in ${dir}`);
    }
    assert.deepEqual(simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(row => row.id === id), []);

    // Recreate the reported second registration in an isolated pack tree, then remove it.
    const root = join(ctx.universeRoot, 'packs');
    const desktop = join(root, 'packs/desktop');
    const supervisors = join(root, 'packs/supervisors');
    mkdirSync(desktop, { recursive: true }); mkdirSync(supervisors, { recursive: true });
    const pack = readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs/desktop', `${slug}.yaml`), 'utf8');
    const owner = join(desktop, `${slug}.yaml`), duplicate = join(supervisors, `${slug}.yaml`);
    writeFileSync(owner, pack);
    writeFileSync(duplicate, pack.replace('world: desktop', 'world: supervisors'));
    assert.deepEqual(resolveDupScenes(root, new Set([duplicate])).map(row => [row.id, row.verdict]), [[id, 'drop-registration']]);
    unlinkSync(duplicate);
    assert.deepEqual(resolveDupScenes(root, new Set([owner])), []);
    ctx.recorder.event('capture-registration', { duplicate: 'drop-registration', repaired: 'single-owner' });

    // The existing scene drives the real picker, vault and design store in this universe.
    const { simWorldScenarios: capture } = await import('../desktop/capture-send-list-holds-design-and-notes.js');
    const result = await capture[0]!.run(ctx);
    assert.equal(result.ok, true, 'capture design and note destinations must work');
    return { ok: true };
  },
}];
