import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

// Drive the production saveTokens regression in a fresh process: its node:os mock
// is process-global and must never leak into the sim kernel or other scenes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-42643-PROOF',
  title: 'Redirected HOME cannot hide the operating Codex mirror homes',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const test = resolve(import.meta.dir, '../../../oauth/mirror-operating-home-integration.test.ts');
    const result = Bun.spawnSync([process.execPath, 'test', test], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
        CODEX_HOME: join(home, '.codex'), ELANOUS_HOME: join(ctx.universeRoot, 'install'),
        ELANOUS_STATE_DIR: join(home, '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
        TMPDIR: ctx.universeRoot, OAUTH_MIRROR_FIXTURE_CHILD: '1' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const output = result.stdout.toString() + result.stderr.toString();
    const ran = /\b1 pass\b/.test(output) && /\b18 expect\(\) calls\b/.test(output);
    ctx.recorder.event('oauth-mirror-operating-home', { exitCode: result.exitCode, ran });
    return result.exitCode === 0 && ran ? { ok: true } : {
      ok: false, reason: 'OAuth operating-home regression failed or did not run',
      diff: `exit=${result.exitCode} ran=${ran}\n${output}`,
    };
  },
}];
