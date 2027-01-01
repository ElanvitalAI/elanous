import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const FOCUSED_FILTER = [
  'a first line uses the original ACP session after leaving during analysis',
  'a first line goes to the original session after the chat layout remounts',
  'FIRST-LINE-NOT-DROPPED',
  'a goal card appears when the person returns before the check finishes',
  'a completed goal card stays in its own conversation after leaving and returning',
].join('|');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65663-PROOF',
  title: 'Original ACP session send on unmount works alongside main waiting-goal cards and switch-session retention',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../..');
    const child = Bun.spawn({
      cmd: [process.execPath, 'test', 'apps/pwa/src/components/chat/ChatLayout.test.tsx', '-t', FOCUSED_FILTER],
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    ctx.recorder.event('chat-layout.land-repair-65663.proof', { exit });
    return exit === 0
      ? { ok: true }
      : { ok: false, diff: `ChatLayout proof tests exited ${exit}: ${stderr || stdout}` };
  },
}];
