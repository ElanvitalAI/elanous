import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45601-PROOF',
  title: 'Explicit Mocha survives PWA boot and remount',
  async run(ctx) {
    const pack = new URL('../../worlds/packs/land/GOAL-POST-LAND-CORE-45601-PROOF.yaml', import.meta.url);
    const { fixture } = parse(await Bun.file(pack).text()) as {
      fixture: { tests: string[]; selection: { choice: string; legacyDefault: string } };
    };
    const child = Bun.spawn(sceneChildTestCommand(fixture.tests), {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      env: { ...sceneChildTestEnv(), POST_LAND_THEME_SCENE: JSON.stringify(fixture.selection) },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    const output = stdout + stderr;
    const summary = output.match(/\b[1-9]\d* pass\s+0 fail\b/)?.[0];
    ctx.recorder.event('pwa.theme.remount', { selection: fixture.selection, exit, summary });
    return exit === 0 && summary ? { ok: true } : { ok: false, diff: output };
  },
}];
