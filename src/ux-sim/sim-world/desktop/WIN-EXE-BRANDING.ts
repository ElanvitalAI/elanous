// Exercises the actual packaging configurations, not a simulation of the Windows UI or a PE build.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const require = createRequire(import.meta.url);
const desktop = join(import.meta.dir, '../../../../apps/desktop');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-EXE-BRANDING',
  title: 'Windows packaging enables Elanous executable metadata',
  async run(ctx) {
    const base = require(join(desktop, 'electron-builder.config.cjs'));
    const pkg = require(join(desktop, 'package.json'));
    const signed = require(join(desktop, 'build/windows-signing.cjs'))({
      ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
      ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture',
      ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture',
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Elanous',
    }, 'win32', undefined, () => '{"dpapi":true,"logonType":"Interactive","next":"continue"}');
    const checks = [
      base.productName === 'Elanous', pkg.author === 'Elanous',
      base.win.signAndEditExecutable === true, signed.win.signAndEditExecutable === true,
      signed.productName === base.productName,
      JSON.stringify(signed.mac) === JSON.stringify(base.mac),
    ];
    ctx.recorder.event('desktop.win-exe-branding.config', { checks, seed: ctx.seed });
    return checks.every(Boolean) ? { ok: true } : { ok: false, reason: 'Windows packaging metadata configuration differs', diff: JSON.stringify(checks) };
  },
}];
