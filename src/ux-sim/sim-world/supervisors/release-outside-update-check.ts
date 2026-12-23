// Partial evidence: the real desktop packaging hook rejects a mismatched bundled CLI before signing.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const config = createRequire(import.meta.url)('../../../../apps/desktop/electron-builder.config.cjs');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-OUTSIDE-UPDATE-CHECK',
  title: 'Packaged CLI version guard',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'packaged-cli');
    const resources = join(root, 'resources');
    try {
      for (const dir of ['cli', 'studio-mcp', 'app.asar.unpacked/node_modules/sharp/lib', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib', '../package']) mkdirSync(join(resources, dir), { recursive: true });
      for (const f of ['studio-mcp/entry.cjs', 'app.asar.unpacked/node_modules/sharp/lib/index.js', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/package.json', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-1.dll', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-cpp-1.dll']) writeFileSync(join(resources, f), 'x');
      const context = { electronPlatformName: 'win32', arch: 1, appOutDir: root, packager: { appInfo: { version: '0.4.25' } } };
      const build = (version: string) => {
        writeFileSync(join(root, 'package/package.json'), JSON.stringify({ version }));
        execFileSync('tar', ['-czf', join(resources, 'cli/elanous.tgz'), '-C', root, 'package']);
      };
      build('0.4.22');
      let rejected = false;
      try { config.afterPack(context); } catch (e) { rejected = String(e).includes('Bundled CLI version'); }
      if (!rejected) return { ok: false, reason: 'mismatch accepted', diff: '0.4.22 CLI in 0.4.25 app' };
      build('0.4.25');
      config.afterPack(context);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
