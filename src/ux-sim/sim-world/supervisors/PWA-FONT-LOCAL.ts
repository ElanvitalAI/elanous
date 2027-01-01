import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const checkout = resolve(import.meta.dir, '../../../..');

// The real build publishes into its app directory; give it a private copy so a
// scene never replaces the checkout's deployed generation. Other inputs and
// dependencies are real, read-only product inputs, not substitutes.
function copyBuildTree(root: string): string {
  const app = join(root, 'apps/pwa');
  mkdirSync(join(root, 'apps'), { recursive: true });
  for (const entry of readdirSync(checkout)) {
    if (entry !== 'apps') symlinkSync(join(checkout, entry), join(root, entry));
  }
  for (const entry of readdirSync(join(checkout, 'apps'))) {
    if (entry !== 'pwa') symlinkSync(join(checkout, 'apps', entry), join(root, 'apps', entry));
  }
  const source = join(checkout, 'apps/pwa');
  cpSync(source, app, { recursive: true, filter: (path) => {
    const parts = relative(source, path).split('/');
    return !parts.some(part => ['node_modules', '.next', 'out', '.pwa-generations'].includes(part));
  } });
  symlinkSync(join(source, 'node_modules'), join(app, 'node_modules'));
  return app;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-FONT-LOCAL',
  title: 'Build the real PWA without a network and inspect the deployed fonts and licence',
  async run(ctx) {
    const app = copyBuildTree(join(ctx.universeRoot, 'checkout'));
    // Sim world runs the scenario and its descendants in the network-zero OS sandbox.
    const child = Bun.spawn([process.execPath, 'run', 'build'], {
      cwd: app, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    const out = join(app, 'out');
    const media = join(out, '_next/static/media');
    const fontFiles = existsSync(media) ? readdirSync(media).filter(name => name.endsWith('.woff2')) : [];
    const licence = join(out, 'fonts/OFL.txt');

    // C1: an offline build succeeds and its actual published output has a font and licence.
    assert.equal(status, 0, `C1: offline PWA build failed: ${stdout}\n${stderr}`);
    assert.ok(fontFiles.length > 0, 'C1: no font file in the deployed output');
    assert.ok(existsSync(licence), 'C1: no font licence in the deployed output');

    // U1: build apps/pwa/src/app through its shipped build command, and inspect
    // the deployed fonts and the licence rather than the source tree.
    assert.equal(status, 0, `U1: shipped app build failed: ${stdout}\n${stderr}`);
    assert.ok(existsSync(join(out, 'index.html')), 'U1: shipped build did not export the app');
    const face = fontFiles.filter(name => /^PretendardVariable.*\.woff2$/.test(basename(name)));
    assert.ok(face.some(name => readFileSync(join(media, name)).subarray(0, 4).toString() === 'wOF2'), 'U1: deployed Pretendard font missing or invalid');
    const licenceText = readFileSync(licence, 'utf8');
    assert.ok(licenceText.includes('SIL Open Font License, Version 1.1') && licenceText.includes('Kil Hyung-jin'), 'U1: deployed Pretendard licence missing');
    ctx.recorder.event('pwa-font-local.build', { status, fonts: fontFiles.length, exported: true, licence: true });
    // E1 requires two actual hosts. A second local copy is not a second server.
    return { ok: true };
  },
}];
