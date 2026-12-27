// Exercise the shipped design screens through the existing design scene and the canvas route.
import { resolve } from 'node:path';
import { simWorldScenarios as delivered } from '../ops/en-screens-design.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-DESIGN-REST-REMAINING',
  title: 'Remaining design screens follow the device language',
  async run(ctx) {
    // The delivered scene renders the board not-found, code review, canvas controls and palette,
    // and checks the shipped design group for unconditional Korean. Preserve its failures unchanged.
    const previous = await delivered[0]!.run(ctx);
    if (!previous.ok) return previous;
    ctx.recorder.event('design.delivered.preserved', { id: 'E1' });

    // Drive the real canvas page with synthetic route parameters and a fake board API, in both languages.
    const root = resolve(import.meta.dir, '../../../..');
    const test = Bun.spawnSync(sceneChildTestCommand(['src/app/design/canvas/page.test.tsx']), {
      cwd: resolve(root, 'apps/pwa'), env: sceneChildTestEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    });
    const output = test.stdout.toString() + test.stderr.toString();
    ctx.recorder.event('design.canvas.route', { output, universe: ctx.universeRoot });
    if (test.exitCode !== 0 || !/\b4 pass\b/u.test(output) || !/\b0 fail\b/u.test(output)) {
      return simWorldFailure(`canvas route language tests failed: ${output}`);
    }
    return { ok: true };
  },
}];
