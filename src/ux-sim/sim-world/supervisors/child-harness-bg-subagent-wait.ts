// CHILD-HARNESS-BG-SUBAGENT-WAIT-1 — observe the main defect, not the future fix.
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT',
  title: 'Real turn handling reproduces premature completion and captures main controls',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    // The focused test sets its own config dir (setElanousConfigDir) — no ELANOUS_CONFIG_DIR env, which no CLI reads.
    const proc = Bun.spawn(sceneChildTestCommand(['src/core-turn/child-harness-bg-subagent-wait.test.ts']), {
      cwd: root, stdout: 'pipe', stderr: 'pipe',
      env: sceneChildTestEnv(),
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
