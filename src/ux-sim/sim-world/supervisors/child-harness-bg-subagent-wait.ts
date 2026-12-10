// CHILD-HARNESS-BG-SUBAGENT-WAIT-1 — observe the main defect, not the future fix.
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT',
  title: 'Real turn handling reproduces premature completion and captures main controls',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const proc = Bun.spawn(['bun', 'test', 'src/core-turn/child-harness-bg-subagent-wait.test.ts'], {
      cwd: root, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, ELANOUS_CONFIG_DIR: ctx.universeRoot },
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    const output = `${stdout}\n${stderr}`;
    const expected = [
      'CONTROL completed=done',
      'CONTROL interim=budget',
      'RED before=done child=running receipt=child-result-123 automatic-follow-up=none manual-follow-up=end_turn',
      '3 pass',
      '0 fail',
    ];
    ctx.recorder.event('child-harness.observation', { exit, output });
    for (const line of expected) {
      if (!output.includes(line)) return { ok: false, diff: `missing literal: ${line}`, reason: 'observation-mismatch' };
    }
    if (exit !== 0) return { ok: false, diff: `focused test exited ${exit}`, reason: 'test-failed' };
    return { ok: true };
  },
}];
