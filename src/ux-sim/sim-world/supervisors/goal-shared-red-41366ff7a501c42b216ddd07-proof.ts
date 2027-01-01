import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { dispatchAgent, countSessionBackgroundFanout } from './src/skills/tools/agent.ts';
import { globalAgentRegistry } from './src/agent/registry.ts';
import { SessionCache } from './src/session/cache.ts';
import { globalTaskNotificationQueue } from './src/agent/task-notification.ts';
import { strict as assert } from 'node:assert';
import { withFakeModelScene } from './src/ux-sim/fake-llm.ts';
const releases = []; let calls = 0, active = 0, peak = 0;
const tool = { name: 'Hold', description: 'Wait for the test to release this child', parameters: { type: 'object', properties: {} } };
// Keep the real child alive at its tool boundary until the scene releases a slot.
const dispatchTool = async () => { calls++; active++; peak = Math.max(peak, active); await new Promise(r => releases.push(r)); active--; return 'released'; };
const cache = new SessionCache();
const opts = { hostTools: [tool], dispatchTool, sessionCache: cache, resolveAgentDef: () => ({ name: 'fake', systemPrompt: 'fake', tools: ['Hold'] }) };
const scene = (steps) => ({ ordinaryTool: 'Hold', requests: [], steps });
const launch = (args, options, steps) => withFakeModelScene(scene(steps), () => dispatchAgent({ ...args, run_in_background: true }, options));
const work = [{ type: 'tool_call', id: 'hold', name: 'Hold', args: {} }, { type: 'text', delta: 'worker done' }];
const wait = async (p, label) => { const end = Date.now() + 5000; while (!p()) { if (Date.now() > end) throw Error('timeout: ' + label); await new Promise(r => setTimeout(r, 5)); } };
try {
  // source: #63629 — fill the eight-child ceiling before checking admission.
  for (let i = 0; i < 8; i++) await launch({ description: 'worker ' + i, prompt: 'worker ' + i }, opts, work);
  await wait(() => calls === 8, 'eight started');
  // source: #63629 — fail rather than hang if a queued receipt is not returned promptly.
  const ninth = await Promise.race([launch({ description: 'ninth', prompt: 'ninth' }, opts, work), new Promise((_, reject) => setTimeout(() => reject(Error('receipt timeout')), 1000))]);
  assert.equal(ninth.background, true, 'background receipt');
  assert.equal(globalAgentRegistry.get(ninth.taskId)?.state, 'pending', 'ninth queued');
  assert.equal(calls, 8, 'no ninth launch while full');
  releases[0]();
  await wait(() => calls === 9, 'ninth started');
  assert.equal(globalAgentRegistry.get(ninth.taskId)?.state, 'running', 'same ticket running');
  assert.equal(peak, 8, 'eight-agent ceiling');
  releases[8]();
  await wait(() => globalAgentRegistry.get(ninth.taskId)?.state === 'done', 'ninth finished');
  assert.equal(globalAgentRegistry.get(ninth.taskId)?.result, 'worker done', 'result retained');
} catch (error) { console.error('scene primary failure:', error); throw error; }
finally { for (const release of releases) release(); await wait(() => countSessionBackgroundFanout(cache) === 0, 'drained'); }
globalAgentRegistry.clear();
globalAgentRegistry.clear();
for (let i = 0; i < 2; i++) {
  const receipt = await launch({ description: 'reset ' + i, prompt: 'reset ' + i },
    { hostTools: [tool], parentSessionId: 'proof-parent', resolveAgentDef: () => ({ name: 'fake', systemPrompt: 'fake', tools: ['Hold'] }) },
    [{ type: 'text', delta: 'after reset' }]);
  await wait(() => globalTaskNotificationQueue.has(receipt.taskId), 'notification after reset');
  assert.deepEqual(globalTaskNotificationQueue.drainForParentSession('proof-parent').map(n => [n.taskId, n.output]), [[receipt.taskId, 'after reset']]);
}
`;

const run: SimWorldScenario['run'] = async ctx => {
  // This isolated scene models a root session, regardless of the caller's subagent depth.
  const r = spawnSync(process.execPath, ['-e', script], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 30000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SUBAGENT_DEPTH: '0' } });
  return r.status === 0 ? { ok: true } : { ok: false, diff: `agent scene failed: ${r.error?.message ?? r.stderr.slice(-2000)}` };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SHARED-RED-41366FF7A501C42B216DDD07-PROOF', title: 'Ninth background Agent waits for a slot', run },
  { id: 'GOAL-LAND-REPAIR-63629-PROOF', title: 'Background receipts survive a registry reset', run },
];
