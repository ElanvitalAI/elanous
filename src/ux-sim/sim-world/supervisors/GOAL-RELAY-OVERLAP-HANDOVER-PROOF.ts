import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const suite = 'src/llm/brain-relay/relay-overlap.sim.test.ts';
const required = ['S1 + gap:', 'S2:', 'S3:', 'S4:', 'S5:', 'S6:', 'S7:', 'S8a:', 'S8b:'] as const;

/** Require each actual case to pass; a successful empty or filtered test run is not proof. */
export function checkOverlapReceipt(status: number, output: string): string[] {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const missing = required.filter(name => !lines.some(line => line.startsWith(`(pass) RELAY-OVERLAP-HANDOVER scenes > ${name}`)));
  return [...(status === 0 ? [] : [`suite exited ${status}`]), ...missing.map(name => `missing pass: ${name}`)];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELAY-OVERLAP-HANDOVER-PROOF',
  title: 'Relay overlap: real loopback processes hand over streams, parked turns and failures',
  async run(ctx) {
    // This existing suite runs the real relay processes and swapRelay; S1 scales the ten-minute turn to 600 ms.
    const repo = join(import.meta.dir, '../../../..');
    const child = Bun.spawn([process.execPath, 'test', suite], {
      cwd: repo,
      env: { ...process.env, TMPDIR: ctx.universeRoot, NO_COLOR: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]); // wait for the suite and both pipes so no child output blocks completion
    const problems = checkOverlapReceipt(status, `${stdout}\n${stderr}`);
    ctx.recorder.event('relay-overlap.proof', { suite, status, required: required.length, passed: required.length - problems.filter(p => p.startsWith('missing pass:')).length });
    return problems.length ? simWorldFailure(problems.join('; '), 'relay overlap suite did not establish every required case') : { ok: true };
  },
}];
