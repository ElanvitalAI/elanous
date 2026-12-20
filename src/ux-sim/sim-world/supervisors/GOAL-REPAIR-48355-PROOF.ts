import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48355-PROOF',
  title: 'Alias inbox simulation preserves the caller’s scene registry',
  async run({ universeRoot, recorder }) {
    const file = join(import.meta.dir, 'GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF.test.ts');
    const child = spawnSync(process.execPath, ['test', file], {
      env: { ...process.env, HOME: universeRoot, TMPDIR: universeRoot, ELANOUS_STATE_DIR: universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
    });
    recorder.event('alias-test', { status: child.status, error: child.error?.message });
    if (child.status !== 0 || !child.stderr.includes('1 pass')) {
      return { ok: false, reason: 'alias-test', diff: child.error?.message ?? child.stderr };
    }
    return { ok: true };
  },
}];
