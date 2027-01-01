import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64548-PROOF',
  title: 'Scheduled reminders and newer automation rules work together',
  async run(ctx) {
    const child = Bun.spawn({
      cmd: [process.execPath, 'test', 'src/nexus/api/event-rules-time.test.ts', 'src/event-rules/action-execution.test.ts', 'apps/pwa/src/components/automations/EventRules.test.tsx'],
      cwd: resolve(import.meta.dir, '../../../..'), stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    ctx.recorder.event('reminder.rules.proof', { exit });
    return exit === 0 ? { ok: true } : { ok: false, diff: `Reminder rule tests exited ${exit}: ${stderr || stdout}` };
  },
}];
