/** Execute the existing synthetic signup → member home → webchat API roundtrip in an isolated process. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const journey = 'src/ux-sim/fake-member-webchat-journey.ts';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'WEBCHAT-SESSION-HANDOFF',
  title: 'Synthetic member home to webchat message roundtrip',
  async run(ctx) {
    const env = { ...process.env, NODE_ENV: 'test' as const };
    const child = spawn(process.execPath, [journey], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const result = await new Promise<{ code: number | null; error?: string }>(resolve => {
      child.once('error', error => resolve({ code: null, error: error.message }));
      child.once('close', code => resolve({ code }));
    });
    if (result.code !== 0 || !/^WEBCHAT-SESSION-HANDOFF complete$/m.test(output)) {
      return { ok: false, reason: 'webchat-journey-failed', diff: `${result.error ?? `exit ${result.code}`}\n${output}` };
    }
    ctx.recorder.event('webchat:session-handoff', {
      seed: ctx.seed, engine: ctx.engine, journey, exitCode: result.code,
      evidence: 'Executed synthetic journey: verified PIN, home handoff and API reply; fake LLM, not a browser UI test.',
    });
    return { ok: true };
  },
}];
