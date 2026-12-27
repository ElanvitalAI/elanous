import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { outsideStore, simWorldScenarios as original } from './bot-one-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-BOT-ONE-CONTRACT', title: 'Bot copies remain in the persona store',
  async run(ctx) {
    const result = await original[0]!.run(ctx);
    if (!result.ok) return result;
    try {
      // Copy the real module into an isolated package with a missing shipped preset.
      // The remaining source and dependencies are read-only links to the checkout.
      const repo = join(import.meta.dir, '../../../..');
      const root = join(ctx.universeRoot, 'missing-preset-package');
      mkdirSync(join(root, 'src'), { recursive: true });
      for (const name of readdirSync(join(repo, 'src'))) {
        if (name !== 'persona') symlinkSync(join(repo, 'src', name), join(root, 'src', name));
      }
      cpSync(join(repo, 'src/persona'), join(root, 'src/persona'), { recursive: true });
      for (const name of ['apps', 'node_modules', 'personas']) symlinkSync(join(repo, name), join(root, name));
      cpSync(join(repo, 'persona-presets'), join(root, 'persona-presets'), { recursive: true });
      unlinkSync(join(root, 'persona-presets/secretary.yaml'));
      const dir = join(root, 'state/personas');
      const { clonePreset } = await import(join(root, 'src/persona/presets.ts'));
      const before = outsideStore(root, join(root, 'no-exclusions'));
      let failure: unknown;
      try { clonePreset('secretary', 'Missing file', { dir }); } catch (error) { failure = error; }
      if (!(failure instanceof Error) || !failure.message.includes('preset not found')) throw new Error('missing preset file must be refused');
      if (outsideStore(root, join(root, 'no-exclusions')) !== before) throw new Error('missing preset file wrote a file');
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
