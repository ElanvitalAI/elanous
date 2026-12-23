// Drive the real chat message and card through controlled daemon network responses.
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-50505-PROOF',
  title: 'Chat card keeps the latest door selection',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../../apps/pwa');
    const child = Bun.spawn([process.execPath, 'test', 'src/components/chat/OutputCardDoorRace.test.tsx'], {
      cwd, stdout: 'pipe', stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    ctx.recorder.event('chat-door-race', { exitCode: code, stdout, stderr });
    if (code !== 0) return { ok: false, reason: 'chat-door-race-failed', diff: stderr || stdout || `test exited ${code} without output` };
    return { ok: true };
  },
}];
