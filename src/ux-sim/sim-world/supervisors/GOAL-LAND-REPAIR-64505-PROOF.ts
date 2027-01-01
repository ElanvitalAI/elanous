import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64505-PROOF',
  title: 'Automation rules render and validate with a single import',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../..');
    const child = Bun.spawn({
      cmd: [process.execPath, 'test', 'apps/pwa/src/components/automations/EventRules.types.test.ts', 'apps/pwa/src/components/automations/EventRules.test.tsx'],
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    ctx.recorder.event('automation.rules.proof', { exit });
    return exit === 0 ? { ok: true } : { ok: false, diff: `Automation rules tests exited ${exit}: ${stderr || stdout}` };
  },
}];
