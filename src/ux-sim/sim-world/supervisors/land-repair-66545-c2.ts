import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../land/main-repair-named-fixture.js';
import { simWorldScenarios as landing } from '../land/main-repair-named-change-lands.js';
import { simWorldScenarios as previous } from '../land/elan-ask-run-dfba2ad2-934e-40e4-8805-f65f68b34f04-c2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-66545-C2',
  title: "The repaired named change lands beside main's newer result",
  async run(ctx) {
    const repaired = world(join(ctx.universeRoot, 'repaired'));
    const refusal = repaired.refuse('Behaviour changed by: #42 — product.ts — export const number = 2;');
    const newer = readFileSync(join(repaired.cwd, 'other.ts'), 'utf8');
    const old = await previous[0]!.run(ctx);
    const land = await landing[0]!.run(ctx);
    return refusal === null && newer === 'export const other = 2;\n' && old.ok && land.ok
      ? { ok: true }
      : { ok: false, reason: 'repair admission, newer result, or existing scene failed', diff: JSON.stringify({ refusal, newer, old, land }) };
  },
}];
