import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-APP-UPDATE-BRINGS-CLI',
  title: 'Mac main window brings an older CLI and service to the app release',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const fixture = join(root, 'apps/desktop/src/mac-service-update-launch.fixture.ts');
    // Each process starts main.ts with an isolated home, Darwin platform and a simulated service.
    // The update mode calls checkDaemon concurrently and asserts one install and restart.
    for (const mode of ['update', 'same', 'newer', 'download-fix']) {
      const home = mkdtempSync(join(ctx.universeRoot, 'mac-update-'));
      try {
        const child = spawnSync(process.execPath, [fixture, home, mode], {
          cwd: root, encoding: 'utf8', timeout: 15000, env: sceneChildTestEnv(),
        });
        const output = (child.stdout ?? '') + (child.stderr ?? '');
        ctx.recorder.event('mac-update-main-window', { mode, status: child.status });
        if (child.status !== 0 || !output.includes(`checked mac update ${mode}`)) {
          return simWorldFailure(`${mode}: exit=${child.status} ${child.error ?? ''}\n${output.slice(-6000)}`, 'Mac main-window update scene must pass');
        }
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
    return { ok: true };
  },
}];
