import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios as pack } from '../supervisors/GOAL-M5-UNION-ONE-MACHINE-PACK-PROOF.js';
import { simWorldScenarios as canary } from '../supervisors/elan-canary-mission.js';
import { simWorldScenarios as quota } from '../supervisors/GOAL-M5-UNION-QUOTA-RESET-RESUME-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-UNION-ONE-MACHINE-PACK',
  title: 'The local union pack and mission recovery',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const registration = parse(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/union-one-machine.yaml'), 'utf8'));
      const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/union-one-machine.json'), 'utf8'));
      assert.equal(registration.world, 'supervisors');
      assert.ok(registration.scenarios.some((row: { id: string; module: string }) => row.id === pack[0]!.id && row.module === 'src/ux-sim/sim-world/supervisors/GOAL-M5-UNION-ONE-MACHINE-PACK-PROOF.ts'));
      assert.equal(expected.entries[`supervisors/${pack[0]!.id}`].expect, 'green');
      for (const [name, scene] of [['pack', pack[0]], ['canary', canary[0]], ['quota', quota[0]]] as const) {
        const universeRoot = join(ctx.universeRoot, name);
        mkdirSync(universeRoot, { recursive: true });
        const result = await scene!.run({ ...ctx, universeRoot });
        if (!result.ok) return result;
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Local union proof failed', diff: String(error) };
    }
  },
}];
