import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const test = 'apps/pwa/src/components/chat/ChatBackToMessage.test.tsx';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-BACK-ASKS-BEFORE-IT-COPIES',
  title: 'Cancel restarting a chat without making a copy',
  async run(ctx) {
    const child = Bun.spawn(sceneChildTestCommand([test]), { cwd: root, env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const output = stdout + stderr;
    const ok = exit === 0 && /\b1 pass\b/.test(output) && /\b0 fail\b/.test(output);
    ctx.recorder.event('desktop.chat-back', { exit, ok, ...(ok ? {} : { output: output.slice(-1500) }) });
    return ok ? { ok: true } : { ok: false, diff: `Chat interaction test failed: ${output.slice(-1500)}` };
  },
}];
