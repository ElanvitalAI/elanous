import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { generateDesktopLicenseManifest, type DesktopLicenseManifest } from '../../../../apps/desktop/scripts/bundled-licenses.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sdk = '@anthropic-ai/claude-agent-sdk';

function sdkEntries(manifest: DesktopLicenseManifest): number {
  return manifest.packages.filter(row => row.name === sdk).length
    + manifest.declaredDependencies.filter(name => name === sdk).length;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OSS-DESKTOP-DEPS-LICENSE-2',
  title: 'Desktop bundle manifest excludes the optional Claude Agent SDK',
  async run(ctx) {
    const desktop = await generateDesktopLicenseManifest(resolve(import.meta.dir, '../../../../apps/desktop'));
    const count = sdkEntries(desktop);
    ctx.recorder.event('desktop.manifest', { sdkEntries: count, packages: desktop.packages.length });
    if (count !== 0) return simWorldFailure(`Found ${count} Claude Agent SDK entries`);
    if (!desktop.packages.some(row => row.name === 'yaml') || !desktop.declaredDependencies.includes('electron-updater')) {
      return simWorldFailure('Missing bundled yaml or declared electron-updater');
    }

    // Positive control: a separate desktop project declares and bundles a local SDK stand-in.
    const root = join(ctx.universeRoot, 'desktop');
    function write(path: string, body: string) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body);
    }
    write('package.json', JSON.stringify({ dependencies: { [sdk]: '1.0.0' } }));
    write(`node_modules/${sdk}/package.json`, JSON.stringify({ name: sdk, main: 'index.js' }));
    write(`node_modules/${sdk}/index.js`, 'export const marker = 1;');
    for (const entry of desktop.entrypoints) write(entry, 'export {};');
    write('src/main.ts', `export { marker } from '${sdk}';`);
    const control = sdkEntries(await generateDesktopLicenseManifest(root));
    ctx.recorder.event('desktop.control', { sdkEntries: control });
    return control === 2 ? { ok: true } : simWorldFailure(`Expected two SDK control entries, got ${control}`);
  },
}];
