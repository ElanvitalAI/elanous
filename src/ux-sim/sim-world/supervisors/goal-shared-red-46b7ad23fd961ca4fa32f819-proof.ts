import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-46B7AD23FD961CA4FA32F819-PROOF',
  title: 'Web pages do not reach Node modules',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const child = Bun.spawn([process.execPath, 'test', 'scripts/ratchets/web-page-imports.test.ts'], {
      cwd: root, stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    ctx.recorder.event('web-page-imports.check', { exitCode: code });
    if (code !== 0 || !err.includes('1 pass') || !err.includes('0 fail')) {
      return simWorldFailure(`web page imports check failed: ${out}\n${err}`, 'web-page-imports');
    }
    return { ok: true };
  },
}];
