// 12-30 Windows walk of 0.4.32: a service that ends at once was said after 6-8 minutes, with a file path and a WSL button beside it.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-SERVICE-CANNOT-START',
  title: 'A Windows service that ends at once is said within 20 seconds, and Start again opens the app',
  async run(ctx) {
    for (const mode of ['ends-ko', 'ends-en']) {
      const profile = join(ctx.universeRoot, mode);
      mkdirSync(profile, { recursive: true });
      // main.ts checkDaemon with the shipped Windows host, real processes that end with 3 and the real clock; only Electron is a stand-in.
      const child = Bun.spawnSync([process.execPath, join(process.cwd(), 'apps/desktop/src/post-update-launch.fixture.ts'), profile, mode],
        { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
      const output = child.stdout.toString();
      ctx.recorder.event('desktop.service-ended', { mode, exitCode: child.exitCode, output });
      if (child.exitCode !== 0 || !output.includes(`checked ended service ${mode}`))
        return simWorldFailure('ended service not said', `${mode}: ${child.stderr.toString()} ${output}`);
    }
    return { ok: true };
  },
}];
