import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createCustomSystemFromPalette } from '../../../design/custom-system-create.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESIGN-PALETTE-ROLE-MAP',
  title: 'Invalid palette authoring leaves the custom system library untouched',
  async run(ctx) {
    const library = join(ctx.universeRoot, 'palette-role-map');
    for (const { colors, detail } of [
      { colors: [], detail: 'Palette is empty.' },
      { colors: ['#fff', 'red'], detail: 'Invalid opaque HEX at palette position 2.' },
    ]) {
      const result = await createCustomSystemFromPalette(
        { id: 'invalid-palette', colors },
        { libraryDirectory: () => library },
      );
      const libraryExists = existsSync(library);
      if (result.ok || result.reason !== 'no-colors' || result.detail !== detail || libraryExists) {
        return { ok: false, reason: 'palette-refusal-contract', diff: JSON.stringify({ result, libraryExists }) };
      }
      ctx.recorder.event('sup:palette-refused', { detail: result.detail, libraryExists });
    }
    return { ok: true };
  },
}];
