import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-CAPTURE-SEND-TO-REST-C1',
  title: 'A captured picture joins the existing chat draft without sending',
  async run(ctx) {
    ctx.readProduct('apps/desktop/src/features/capture/index.ts');
    ctx.readProduct('apps/pwa/src/components/chat/ChatLayout.tsx');
    const device = fileURLToPath(new URL('./app-capture-send-to-rest-c1-device.ts', import.meta.url));
    const child = Bun.spawn([process.execPath, device, ctx.universeRoot], { stdout: 'pipe', stderr: 'pipe' });
    const timer = setTimeout(() => child.kill(), 15_000);
    let out: string, err: string, exit: number;
    try { [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); }
    finally { clearTimeout(timer); }
    if (exit !== 0) throw new Error(`capture chat device failed (${exit}): ${err || out}`);
    if (!out.includes('capture-chat: 2 pictures, failed upload preserved draft, 0 sent')) throw new Error('capture chat device produced no success observation');
    ctx.recorder.event('desktop.capture.chat.unsent', { uploads: 2, sent: 0 });
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2 });
    return { ok: true };
  },
}];
