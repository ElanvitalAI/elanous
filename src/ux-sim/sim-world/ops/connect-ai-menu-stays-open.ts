// Windows setup path: the real desktop main and setup page run in the focused test, with the Windows host and CLI faked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECT-AI-MENU-STAYS-OPEN',
  title: 'Windows subscription choice stays visible and cancellation opens the app',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'apps/desktop/src/main-code-wiring.test.ts', '--test-name-pattern', 'Windows menu subscription choice stays visible and cancel opens the app'], {
      cwd: root, env: { ...process.env, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.status, 0, `focused desktop test failed: ${output}`);
    assert.match(output, /1 pass\b/);
    assert.match(output, /0 fail\b/);
    ctx.recorder.event('desktop.subscription-menu.focused-test', { passed: 1, failed: 0 });
    return { ok: true };
  },
}];
