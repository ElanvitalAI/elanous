import { join } from 'node:path';
import { haveTools, proveBackupRecovery } from '../../../../scripts/hq-backup-chain.test-fixture';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45956-PROOF',
  title: 'Recover an interrupted secondary backup chain and enforce restore freshness',
  async run(ctx) {
    if (!haveTools) throw new Error('Backup proof requires SQLite, rsync, tar, zstd, age, age-keygen and shasum');
    try {
      proveBackupRecovery(join(ctx.universeRoot, 'backup-proof'), (kind, data) => ctx.recorder.event(kind, data));
      return { ok: true };
    } catch (e) {
      return { ok: false, diff: String(e) };
    }
  },
}];
