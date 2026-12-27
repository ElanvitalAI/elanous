import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as priorScenarios } from './goal-main-types-7dcd9f156d1b-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-AA1C2B9F8080-REST-REMAINING-REST-REMAINING',
  title: 'Scenario contexts retain product readers',
  async run(ctx) {
    // The prior scene checks all six actual context expressions against the real interface.
    // This is not a replacement for the parent full-project compiler gate.
    const prior = priorScenarios[0];
    if (!prior) return simWorldFailure('prior scenario is missing');
    const result = await prior.run(ctx);
    if (!result.ok) return result;

    const root = join(ctx.universeRoot, 'independent-checkout');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/input.ts'), 'export const sample = 42;\n');
    const seen = new Set<string>();
    const read = productReader(root, ctx.recorder, seen);
    if (read('src/input.ts') !== 'export const sample = 42;\n') return simWorldFailure('synthetic product content differs');
    let refused = false;
    try { read('src/not-present.ts'); } catch { refused = true; }
    if (!refused) return simWorldFailure('missing product read was not refused');
    if (JSON.stringify([...seen]) !== '["src/input.ts"]') return simWorldFailure('failed read was recorded as successful');
    ctx.recorder.event('scenario-contexts.checked', { fixtures: 6, missingRefused: true });
    return { ok: true };
  },
}];
