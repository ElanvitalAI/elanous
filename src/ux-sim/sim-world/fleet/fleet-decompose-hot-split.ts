import { readFileSync } from 'node:fs';
import { simWorldScenarios as decomposeScenarios } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-DECOMPOSE-F04439',
  title: 'Fleet decomposition keeps its large and small goal routes after the core split',
  async run(ctx) {
    for (const id of ['DECOMPOSE-BIG-FIVE', 'DECOMPOSE-TINY-UNTOUCHED']) {
      const scenario = decomposeScenarios.find(scene => scene.id === id);
      if (!scenario) throw new Error(`Missing fleet decomposition fixture: ${id}`);
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }

    const source = readFileSync(new URL('../../../worker/fleet-decompose.ts', import.meta.url), 'utf8');
    const modules = new Set(Array.from(
      source.matchAll(/^export (?:\*|\{[^}]*\}) from '(\.\/fleet-decompose-[^']+)'/gm),
      match => match[1],
    ));
    return modules.size >= 2 ? { ok: true } : {
      ok: false,
      reason: 'Fleet decomposition core must re-export separate responsibility modules',
      diff: `Found ${modules.size} responsibility modules behind the public entry point`,
    };
  },
}];
