// Exercise the real target service-file probe in a Linux fake home, not a rendered expectation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkStandbyServicePlists } from '../../../hq/standby-services.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-PROMOTE-PREFLIGHT-FIRST',
  title: 'Linux target preflight must recognize systemd user units',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'linux-target');
    const units = join(home, '.config/systemd/user');
    mkdirSync(units, { recursive: true });
    for (const name of ['postoffice', 'nexus', 'train-manager', 'telegram']) {
      writeFileSync(join(units, `com.elanous.${name}.service`), '[Service]\nEnvironment=ELANOUS_STATE_DIR=/fake/state\n');
    }
    const result = checkStandbyServicePlists({ host: 'linux-target', run(_host, script) {
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: home } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    } });
    ctx.recorder.step('linux-target-service-preflight');
    ctx.recorder.event('hq.preflight', { measurement: result.measurement, present: result.present, missing: result.missing });
    const ok = result.ok && result.present.length === 4 && result.missing.length === 0;
    const reason = 'Linux systemd user units are checked as launchd plists';
    return ok ? { ok: true } : { ok: false, diff: reason, reason };
  },
}];
