import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import type { GuardMailObservation } from './pr-guard-mail-fixture.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'TEST-UNIVERSE-GUARD-MAIL-LEAK',
  title: 'PR guard alerts stay in the test universe',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'guard-mail-home');
    mkdirSync(home, { recursive: true });
    const child = spawnSync(process.execPath, [join(import.meta.dir, 'pr-guard-mail-fixture.ts')], {
      env: {
        HOME: home,
        NODE_ENV: 'development',
        ELANOUS_STATE_DIR: join(ctx.universeRoot, 'guard-mail-state'),
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
      },
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (child.status !== 0) throw new Error(child.error?.message ?? child.stderr.trim());
    const observed = JSON.parse(child.stdout) as GuardMailObservation;
    ctx.recorder.event('pr-guard.mail-isolation', { ...observed });
    if (observed.drafts !== 4 || observed.localAlerts !== 1
      || observed.productionMailboxCreated || observed.installedElnCalls !== 0) {
      return { ok: false, reason: 'PR guard mail escaped the test universe or was lost', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
