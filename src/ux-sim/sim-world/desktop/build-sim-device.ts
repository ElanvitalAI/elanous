import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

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
    return { ok: true };
  },
}];
