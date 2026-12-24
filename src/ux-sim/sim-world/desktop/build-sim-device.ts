import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as userPathScenarios } from './win-onboard-user-path-expand-sz.js';
import { assertUserPathEdges } from './build-sim-device-path.js';
import { measureUserPathDoor, measureWriterScan } from './build-sim-device-user-path.js';

// Run the same CLI/vault/boot/provider regression in a fresh process and home for every universe.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BUILD-SIM-DEVICE',
  title: 'Vault key boot and first provider call',
  async run(ctx) {
    const proc = Bun.spawn({
      cmd: [process.execPath, 'test', 'src/kit/compute-grant/code-brain.sim.test.ts', '--test-name-pattern', 'DESKTOP-HUB-KEY-NOT-BRAIN'],
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0 || !/[1-9]\d* pass/.test(out + err)) {
      return { ok: false, diff: `desktop key regression exited ${code}: ${(out + err).slice(-2000)}` };
    }
    ctx.recorder.event('desktop.vault-key.boot', { regression: 'DESKTOP-HUB-KEY-NOT-BRAIN', passed: true });
    measureWriterScan();
    measureUserPathDoor();
    ctx.recorder.event('desktop.user-path.partial', { writerScan: true, typescriptDoor: true });
    const e1 = await assertUserPathEdges(ctx);
    if (e1) return { ok: false, diff: e1 };
    // C2: the neighbouring scenario drives the actual onboarding fix runner and CLI.
    const c2 = userPathScenarios.find(s => s.id === 'WIN-ONBOARD-USER-PATH-EXPAND-SZ');
    if (!c2) return { ok: false, diff: 'C2 onboarding PATH scenario expected present; observed missing.' };
    try {
      const result = await c2.run(ctx);
      if (!result.ok) return { ok: false, diff: `C2 onboarding PATH expected success; observed ${result.diff ?? 'failure'}.` };
    } catch (error) {
      const failure = error as { expected?: unknown; actual?: unknown; message?: string };
      return { ok: false, diff: `C2 onboarding PATH result is wrong: expected ${JSON.stringify(failure.expected) ?? 'success'}; observed ${JSON.stringify(failure.actual) ?? JSON.stringify(failure.message ?? String(error))}.` };
    }
    return { ok: true };
  },
}];
