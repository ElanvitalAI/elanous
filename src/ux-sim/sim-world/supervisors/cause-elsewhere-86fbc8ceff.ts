import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-86FBC8CEFF',
  title: 'The announcement scene leaves the uppercase path available',
  async run(ctx) {
    try {
      const names = readdirSync(import.meta.dir);
      assert.deepEqual(names.filter((name) => name.toLowerCase() === 'all-screens-say-one-thing.ts'), [], 'the PR scene path has no case-only occupant');
      const root = resolve(import.meta.dir, '../../../..');
      const pack = parse(readFileSync(resolve(root, 'src/ux-sim/worlds/packs/supervisors/all-screens-say-one-thing.yaml'), 'utf8'));
      assert.equal(pack.scenarios[0].module, 'src/ux-sim/sim-world/supervisors/announcement-on-all-screens.ts');
      const scene = await import(resolve(root, pack.scenarios[0].module));
      assert.equal(scene.simWorldScenarios[0].id, 'ALL-SCREENS-SAY-ONE-THING');
      const result = await scene.simWorldScenarios[0].run(ctx);
      assert.equal(result.ok, true, JSON.stringify(result));
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
