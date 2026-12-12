// SIMKIT-DESIGN-AB-VERDICT-3 — replay the desktop command-path proof in the scene universe.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';

const TEST = 'src/ux-sim/sim-world/desktop/simkit-design-ab.sim.test.ts';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function refusal(ref: string): string | null {
  try {
    resolveSimKitPackRef(ref);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIMKIT-DESIGN-AB-VERDICT-3',
    title: 'Verify the desktop design A/B command path',
    async run(ctx) {
      const emptyPack = join(ctx.universeRoot, 'empty.yaml');
      const emptyFixture = 'schema: 1\nworld: desktop\nscenarios: []\n';
      writeFileSync(emptyPack, emptyFixture);
      const before = readdirSync(ctx.universeRoot);
      const emptyReason = refusal(emptyPack);
      const missingReason = refusal('desktop/SIMKIT-DESIGN-AB-NOT-REGISTERED');
      const unchanged = JSON.stringify(readdirSync(ctx.universeRoot)) === JSON.stringify(before)
        && readFileSync(emptyPack, 'utf8') === emptyFixture;
      ctx.recorder.event('desktop.design-ab.refusals', { emptyReason, missingReason, unchanged });
      if (emptyReason !== `simkit: pack file has no scene ids: ${emptyPack}`
        || missingReason !== 'simkit: desktop has no pack shard or scene named SIMKIT-DESIGN-AB-NOT-REGISTERED'
        || !unchanged) {
        return { ok: false, diff: 'Expected one-line refusals for empty and missing scenes with no fixture changes' };
      }

      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot);
      const child = Bun.spawn(sceneChildTestCommand([TEST]), {
        cwd: REPO_ROOT,
        env: sceneChildTestEnv({ ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot) }),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const output = stdout + stderr;
      const pass = /^\s*3 pass$/m.test(output);
      const noFailures = /^\s*0 fail$/m.test(output);
      ctx.recorder.event('desktop.design-ab.command', { exitCode, pass, noFailures });
      if (exitCode !== 0 || !pass || !noFailures) {
        return { ok: false, diff: `Expected three desktop A/B tests to pass (exit ${exitCode})\n${output}` };
      }
      return { ok: true };
    },
  },
];
