import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';

// The original close-on-idle expectation was deliberately superseded by #53221:
// unknown work protects every duplicate. The existing regression exercises the real
// scheduled HEAL, ELS HTTP route, cloud reconciliation and WATCH in a synthetic universe.
export async function runRecoveryScene(ctx: Parameters<SimWorldScenario['run']>[0], env: NodeJS.ProcessEnv = process.env) {
    const file = fileURLToPath(new URL('./GOAL-HEAL-SANITY-ACTS-PROOF.test.ts', import.meta.url));
    const run = (args: string[], passes: number) => {
      const [bun, ...command] = sceneChildTestCommand([file, ...args]);
      const result = spawnSync(bun!, command, {
        encoding: 'utf8', timeout: 120_000,
        env: { ...sceneChildTestEnv({ ...env, TMPDIR: ctx.universeRoot }), NODE_ENV: 'test' },
      });
      const output = (result.stdout ?? '') + (result.stderr ?? '');
      assert.ifError(result.error);
      assert.equal(result.status, 0, output);
      assert.match(output, new RegExp(`\\b${passes} pass\\b`), output);
      assert.match(output, /\b0 fail\b/, output);
    };
    // This test asserts the idle pane was attempted, every observed answer was 409,
    // all panes remain open, cloud reconciliation and the persistent WATCH incident.
    run(['--test-name-pattern', 'scheduled HEAL protects duplicates with unknown activity'], 1);
    // Pin all five original suite boundaries as well, including the delivered orphan fix.
    run([], 5);
    ctx.recorder.event('heal.duplicate-regression', { focused: 1, suite: 5 });
    return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-D7F46AA0B7F090A5CAF5-REST-REMAINING',
  title: 'Scheduled HEAL protects unknown duplicates and measures their answers',
  run: ctx => runRecoveryScene(ctx),
}];
