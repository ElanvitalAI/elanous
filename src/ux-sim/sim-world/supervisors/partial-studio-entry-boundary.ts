// Partial proof: an isolated studio entry must not resolve outside its directory.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIsolatedStudioPlugin } from '../../../plugins/core/isolated-studio-runtime.js';
import type { PluginManifest } from '../../../plugins/core/manifest.js';
import type { PluginContext } from '../../../plugins/core/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PARTIAL-STUDIO-ENTRY-BOUNDARY',
  title: 'Outside entry paths cannot escape the studio',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'studio-boundary');
    const studio = join(root, 'studio');
    mkdirSync(studio, { recursive: true });
    const outside = join(root, 'outside.ts');
    writeFileSync(outside, 'export default {name: "outside"};');
    const link = join(studio, 'link.ts');
    try { symlinkSync(outside, link); } catch (error: any) { if (error?.code !== 'EEXIST') throw error; }
    const manifest = { id: 'outside', version: '1.0.0' } as PluginManifest;
    for (const entry of [outside, link]) {
      const proxy = createIsolatedStudioPlugin(manifest, studio, entry);
      let message = '';
      try { await proxy.onActivate!({ state: {} } as PluginContext); } catch (error) { message = String(error); }
      if (!message.includes('studio entry is outside its directory')) return { ok: false, diff: 'outside studio entry was not rejected before launch' };
    }
    ctx.recorder.event('studio-entry-refused', { paths: 'direct and symlink' });
    return { ok: true };
  },
}];
