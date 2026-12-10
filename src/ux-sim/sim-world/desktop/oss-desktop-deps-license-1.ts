// OSS-DESKTOP-DEPS-LICENSE-1 — Desktop bundle contains zero GPL-3.0 packages without @cryptography/aes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { generateDesktopLicenseManifest } from '../../../../apps/desktop/scripts/bundled-licenses.js';
import type { SimWorldScenario } from '../types.js';

const require = createRequire(import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OSS-DESKTOP-DEPS-LICENSE-1',
    title: 'Desktop bundle contains zero GPL-3.0 packages without @cryptography/aes',
    async run(ctx) {
      const desktopDir = resolve(import.meta.dir, '../../../../apps/desktop');
      const manifest = await generateDesktopLicenseManifest(desktopDir);
      const names = new Set([...manifest.packages.map((p) => p.name), ...manifest.declaredDependencies]);
      assert.ok(manifest.packages.length > 0);
      assert.equal(manifest.gpl3Packages.length, 0);
      assert.equal(names.has('@cryptography/aes'), false);
      assert.equal(names.has('telegram'), false);

      const builderConfig = require(join(desktopDir, 'electron-builder.config.cjs')) as { files?: string[] };
      assert.ok(builderConfig.files?.includes('!**/node_modules/telegram/**'));
      assert.ok(builderConfig.files?.includes('!**/node_modules/@cryptography/**'));

      ctx.recorder.event('desktop.license.manifest', {
        entrypoints: manifest.entrypoints.length,
        packages: manifest.packages.length,
        gpl3Count: manifest.gpl3Packages.length,
      });
      return { ok: true };
    },
  },
];
