// Prove the merged registration still reaches the real desktop relocation and recovery scene.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/win-policy-path-baked.js';
import { simPackCollisions } from '../pack-loader.js';

export function hasDesktopCollision(worldsRoot: string): boolean {
  return simPackCollisions(worldsRoot).some((collision) => collision.id === 'WIN-POLICY-PATH-BAKED');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47551-PROOF',
  title: 'The desktop policy relocation and recovery scene retains one registration after merging main',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const packRoot = resolve(root, 'src/ux-sim/worlds/packs');
    const pack = parse(readFileSync(resolve(packRoot, 'desktop/WIN-POLICY-PATH-BAKED.yaml'), 'utf8'));
    const entry = pack.scenarios?.find((scene: { id: string }) => scene.id === 'WIN-POLICY-PATH-BAKED');
    const expected = JSON.parse(readFileSync(resolve(root, 'src/ux-sim/worlds/expect/desktop/WIN-POLICY-PATH-BAKED.json'), 'utf8'));
    if (pack.world !== 'desktop' || entry?.module !== 'src/ux-sim/sim-world/desktop/win-policy-path-baked.ts' ||
        hasDesktopCollision(resolve(root, 'src/ux-sim/worlds')) ||
        expected.entries?.['desktop/WIN-POLICY-PATH-BAKED']?.expect !== 'green') {
      return simWorldFailure('registration-invalid', 'Desktop scene registration or expectation is invalid');
    }
    const scene = desktopScenarios.find((candidate) => candidate.id === 'WIN-POLICY-PATH-BAKED');
    if (!scene) return simWorldFailure('scene-missing', 'Registered desktop scene is missing');
    const outcome = await scene.run(ctx);
    ctx.recorder.event('land-repair-47551-proof', { ok: outcome.ok, owner: 'desktop/WIN-POLICY-PATH-BAKED' });
    return outcome;
  },
}];
