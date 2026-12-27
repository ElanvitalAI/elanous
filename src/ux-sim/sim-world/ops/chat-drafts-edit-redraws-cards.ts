// The real daemon turn and card parser are exercised in a separate Bun process;
// only its model is faked. Each named test contains literal output assertions.
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = resolve(import.meta.dir, '../../../chat/drafts-edit-redraws.test.ts');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-DRAFTS-EDIT-REDRAWS-CARDS',
  title: 'Unpicked page drafts redraw after an edit',
  async run(ctx) {
    for (const name of ['editing unpicked drafts instructs the brain to redraw all three cards', 'editing a picked draft still changes the page']) {
      const child = Bun.spawn([process.execPath, 'test', testFile, '--test-name-pattern', name], {
        cwd: ctx.universeRoot, env: { ...process.env, HOME: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const output = out + err;
      ctx.recorder.event('draft-edit.check', { name, exit, output });
      if (exit !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) return simWorldFailure(`${name}: ${output}`);
    }
    return { ok: true };
  },
}];
