import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scheduledProductLimit } from '../../../loops/scheduled-product-limit.js';
import { fixtureProductLimit } from '../../../loops/scheduled-product-limit.fixture.js';
import { tickProductStoryboards } from '../../../loops/scheduled-product-storyboard.js';
import { knownPackIds } from '../../../plugins/core/known-packs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// These source-shape checks pin the existing repairs, not a TypeScript diagnostic.
// The parent pregate must independently type-check the actual project.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-56CCA5918D21-PROOF',
  title: 'Scheduled product type repair evidence',
  async run(ctx) {
    const checks: [string, RegExp][] = [
      ['src/loops/scheduled-product-limit.ts', /show:\s*\(id:\s*string\)/],
      ['src/loops/scheduled-product-storyboard.test.ts', /const devices:\s*ProductStoryboardDevices\s*=/],
      ['src/loops/scheduled-product-storyboard.ts', /regen_max\?:\s*number/],
      ['src/plugins/core/known-packs.ts', /\(pack:\s*\{\s*id:\s*string\s*\}\)/],
    ];
    for (const [file, pattern] of checks) {
      const source = readFileSync(file, 'utf8');
      if (!pattern.test(source)) return simWorldFailure(`Missing existing type repair: ${file}`, 'type-repair-missing');
    }
    const state = join(ctx.universeRoot, 'state');
    fixtureProductLimit(state, 'owner');
    if (scheduledProductLimit(state, 2, '111') !== 2 || scheduledProductLimit(state, 3, '111') !== undefined)
      return simWorldFailure('Scheduled approval did not match exact owner and amount', 'limit');
    const packs = join(ctx.universeRoot, 'packs');
    mkdirSync(join(packs, 'fixture-pack'), { recursive: true });
    writeFileSync(join(packs, 'fixture-pack', 'plugin.json'), '{}');
    if (!knownPackIds(packs, state).includes('fixture-pack')) return simWorldFailure('Installed pack missing', 'pack');
    const root = join(ctx.universeRoot, 'product');
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'policies', 'atelier-storyboard.yaml'), '{}\n');
    const result = await tickProductStoryboards(root, state);
    if (result.length !== 0) return simWorldFailure('Empty product policy must dispatch nothing', 'storyboard');
    ctx.recorder.event('type-repair-shape-and-product-paths', { files: 4, approved: 2, rejected: true, pack: 'fixture-pack', dispatches: 0 });
    return { ok: true };
  },
}];
