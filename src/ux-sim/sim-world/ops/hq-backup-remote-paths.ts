import { exerciseRemoteBackup } from './remote-backup.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-BACKUP-REMOTE-PATHS',
  title: 'Standby mirror resolves paths in the remote home',
  async run(ctx) {
    const result = exerciseRemoteBackup(ctx.universeRoot);
    const ok = result.status === 0 && result.stdout.includes('mirror=applied') &&
      result.mirror === 'version: 1\n' && result.tier === 'version: 1\n' && result.marker &&
      result.tool === 'remote tool\n' && !result.wrongHome;
    ctx.recorder.event('remote-backup', result);
    return ok ? { ok: true } : { ok: false, diff: `remote backup failed: ${JSON.stringify(result)}` };
  },
}];
