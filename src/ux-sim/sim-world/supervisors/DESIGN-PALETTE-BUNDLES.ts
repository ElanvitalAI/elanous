import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { loadPublicPaletteBundles } from '../../../design/design-tokens.js';
import type { SimWorldScenario } from '../types.js';

const shard = new URL('../../worlds/packs/supervisors/DESIGN-PALETTE-BUNDLES.yaml', import.meta.url);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESIGN-PALETTE-BUNDLES',
  title: 'A public palette with a missing license notice is refused',
  async run(ctx) {
    const { fixture } = parse(readFileSync(shard, 'utf8')) as {
      fixture: { manifestFile: string; expectedError: string; plugin: unknown };
    };
    const manifest = pathToFileURL(join(ctx.universeRoot, fixture.manifestFile));
    writeFileSync(manifest, JSON.stringify(fixture.plugin));
    try {
      loadPublicPaletteBundles(manifest);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (detail !== fixture.expectedError) return { ok: false, reason: 'unexpected-palette-error', diff: detail };
      ctx.recorder.event('sup:palette-bundle-refused', { detail });
      return { ok: true };
    }
    return { ok: false, reason: 'unlicensed-palette-loaded', diff: 'Loaded a palette with no license notice.' };
  },
}];
