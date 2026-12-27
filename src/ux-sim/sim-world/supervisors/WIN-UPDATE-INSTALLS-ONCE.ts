import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-UPDATE-INSTALLS-ONCE',
  title: 'Installer selects the matching cache or registry exactly once',
  async run(ctx) {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const result = spawnSync(process.execPath, ['test', 'scripts/install-ps1.test.ts', '-t', 'PowerShell simulation: bundled cache next'], {
      cwd: root, encoding: 'utf8', timeout: 120000,
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    ctx.recorder.event('installer-package-scenes', { status: result.status, output });
    if (result.status !== 0 || !/\b1 pass\b/.test(output) || /\b1 skip\b/.test(output)) {
      return { ok: false, diff: `PowerShell installer scenes did not pass: ${output}` };
    }
    if (!/\(pass\) scripts\/install\.ps1 > PowerShell simulation: bundled cache next to -Source runs offline first, falls back on miss, and restores registry and cache env/.test(output)) {
      return { ok: false, diff: `expected executable cache-hit, no-cache and unreadable-cache test; observed: ${output}` };
    }
    return { ok: true };
  },
}];
