import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStudioMcpBundle, desktopMainExternal } from '../../../../apps/desktop/scripts/build-main.js';
import { createDesignBoard } from '../../../design/design-model.js';
import type { SimWorldScenario } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');
const builder = require(join(desktop, 'electron-builder.config.cjs'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SHARP-PACKAGING',
  title: 'Desktop packages unpack sharp and export PNGs',
  async run(ctx) {
    assert.equal(require(join(desktop, 'package.json')).dependencies.sharp, '^0.34.5');
    assert.ok(desktopMainExternal.includes('sharp'));
    assert.ok(builder.asarUnpack.includes('**/node_modules/sharp/**'));
    assert.ok(builder.asarUnpack.includes('**/node_modules/@img/**'));
    for (const [platform, arch, resources, addon, vips] of [
      ['win32', 1, 'resources', 'sharp-win32-x64', 'sharp-win32-x64/lib/libvips-42.dll'],
      ['darwin', 3, 'Elanous.app/Contents/Resources', 'sharp-darwin-arm64', 'sharp-libvips-darwin-arm64/lib/libvips-cpp.8.17.3.dylib'],
    ] as const) {
      const appOutDir = join(ctx.universeRoot, platform);
      const unpacked = join(appOutDir, resources, 'app.asar.unpacked');
      const modules = join(unpacked, 'node_modules');
      const check = () => builder.afterPack({
        appOutDir, electronPlatformName: platform, arch,
        packager: { appInfo: { productFilename: 'Elanous' }, platformSpecificBuildOptions: { identity: 'sim' } },
      });
      await buildStudioMcpBundle(join(appOutDir, resources, 'studio-mcp'));
      const installed = dirname(dirname(require.resolve('sharp/package.json')));
      for (const name of ['sharp', 'semver', 'detect-libc']) {
        cpSync(join(installed, name), join(modules, name), { recursive: true });
      }
      assert.throws(check, new RegExp('@img/' + addon));
      const fixture = (file: string) => {
        const path = join(modules, '@img', file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
      };
      fixture(`${addon}/package.json`);
      fixture(`${addon}/lib/${addon}.node`);
      assert.throws(check, /Missing unpacked libvips/);
      if (platform === 'win32') {
        fixture('sharp-win32-x64/lib/libvips-cpp-8.17.3.dll');
        assert.throws(check, /Missing unpacked libvips/);
      }
      fixture(vips);
      check();

      // The simulated target supplies the layout. Only the host ABI can execute the native rasterizer.
      cpSync(join(installed, '@img'), join(modules, '@img'), { recursive: true });
      const outdir = join(unpacked, 'dist');
      const build = await Bun.build({
        entrypoints: [join(desktop, 'src/design/design-store.ts')], target: 'node', outdir,
        external: desktopMainExternal,
      });
      assert.ok(build.success);
      const store = await import(pathToFileURL(join(outdir, 'design-store.js')).href);
      const projectRoot = join(appOutDir, 'project');
      mkdirSync(projectRoot);
      store.createDesignStore({ projectRoot }).saveBoard(createDesignBoard({
        id: 'board', projectId: 'project', title: 'Export',
        frames: [{ id: 'frame', title: 'Frame', device: 'web', stepId: null, width: 1440, height: 900,
          layers: [{ id: 'cta', name: 'Export', kind: 'button', dataEl: 'cta', tokenRefs: {} }] }],
      }));
      const [png] = await store.exportDesignFrame(projectRoot, 'board', 'frame');
      const bytes = readFileSync(png);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), 1440);
      assert.equal(bytes.readUInt32BE(20), 900);
      assert.ok(require.cache[join(modules, 'sharp/lib/index.js')]);
      ctx.recorder.event('desktop.sharp.export', { platform, arch, missingRejected: true, pngBytes: bytes.length });
    }
    return { ok: true };
  },
}];
