import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// A separate process keeps Agent registries and notifications inside this simulation.
const script = `
import { dispatchAgent } from './src/skills/tools/agent.ts';
import { globalTaskNotificationQueue } from './src/agent/task-notification.ts';
let release, started;
const hold = new Promise(r => release = r);
const running = new Promise(r => started = r);
const provider = { name: 'gated', defaultModel: 'gated', available: () => true,
  async *streamChat() { started(); await hold; yield { type: 'text', delta: 'the real answer' }; }, async *chat() {} };
const pending = dispatchAgent({ description: 'internal child', prompt: 'internal child' }, {
  provider, awaitResult: true, parentSessionId: 'sim-await-result', cwd: process.argv[1],
  resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] })
});
await running;
const first = await Promise.race([pending, new Promise(r => setTimeout(() => r('still attached'), 10500))]);
release();
const result = await pending;
const failures = [];
if (first !== 'still attached') failures.push('Agent detached before the real answer');
if (result.background !== undefined) failures.push('Agent returned a background receipt');
if (result.output !== 'the real answer') failures.push('Agent did not return the real answer: ' + JSON.stringify(result.output));
if (globalTaskNotificationQueue.drainForParentSession('sim-await-result').length !== 0) failures.push('Agent produced a detached notification');
console.log(failures.join(' | '));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-25E7A23A497E1C2E7F544A06-PROOF',
  title: 'An internal Agent stays attached past the sync cap',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    const diff = r.status === 0 ? r.stdout.trim() : `Agent check failed: ${r.error ?? r.stderr.slice(-1500)}`;
    return diff ? { ok: false, diff } : { ok: true };
  },
}];
