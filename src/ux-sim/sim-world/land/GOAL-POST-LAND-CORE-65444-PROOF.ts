import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65444-PROOF',
  title: 'A new conversation sends while the previous classification waits',
  async run(ctx) {
    const checks = [
      'starts sending in the new conversation while the previous conversation classification is unresolved',
      'switching conversation drops old entries and sends new entries independently',
      'a queued line resumes after returning to the session with an unfinished send',
      'a line sent meanwhile waits in the queue and is sent after the first',
    ];
    for (const check of checks) {
      const result = spawnSync(process.execPath, ['test', 'apps/pwa/src/components/chat/ChatLayout.test.tsx', '-t', check], {
        cwd: resolve(import.meta.dir, '../../../..'),
        env: { ...process.env, TMPDIR: ctx.universeRoot },
        encoding: 'utf8',
        // source: 내부 문서 `SIMKIT`
        timeout: 90000,
      });
      const output = result.stdout + result.stderr;
      if (result.status !== 0 || !output.includes(' 1 pass') || !output.includes(' 0 fail')) {
        return { ok: false, diff: `ChatLayout proof failed: ${check}\n${output.slice(-4000)}` };
      }
    }
    return { ok: true };
  },
}];
