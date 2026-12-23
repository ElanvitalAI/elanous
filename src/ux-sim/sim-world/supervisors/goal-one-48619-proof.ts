// Exercise the registered backup RPO scenario against isolated copies of its real inputs.
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { backupRpoScenario } from './hq-backup-incr-rpo-gap.js';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../../..');
const files = ['graphs/policies/hq-backup-chain.yaml', 'graphs/triggers/hq-backup-chain-incr.yaml', 'graphs/triggers/hq-backup-chain-full.yaml'];
const daily = '20 6,10,14,18,22 * * *';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-48619-PROOF',
  title: 'Reject backup schedules that do not run every day',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'backup-proof');
    for (const file of files) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), readFileSync(join(repo, file)));
    }
    const run = () => backupRpoScenario(root).run(ctx);
    const baseline = await run();
    if (!baseline.ok) return { ok: false, diff: 'Daily baseline did not pass' };
    const originals = files.slice(0, 2).map((file) => readFileSync(join(root, file), 'utf8'));
    for (const suffix of ['* * 1', '1 * *', '* 1 *']) {
      for (let i = 0; i < 2; i++) writeFileSync(join(root, files[i]), originals[i].replace(daily, `20 6,10,14,18,22 ${suffix}`));
      let rejected = false;
      try { rejected = !(await run()).ok; } catch { rejected = true; }
      if (!rejected) return { ok: false, diff: `Restricted cron accepted: ${suffix}` };
    }
    for (let i = 0; i < 2; i++) writeFileSync(join(root, files[i]), originals[i]);
    unlinkSync(join(root, files[0]));
    let missingRejected = false;
    try { missingRejected = !(await run()).ok; } catch { missingRejected = true; }
    if (!missingRejected) return { ok: false, diff: 'Missing policy accepted' };
    ctx.recorder.event('backup-schedule-proof', { baseline: 'pass', restricted: 'rejected', missing: 'rejected' });
    return { ok: true };
  },
}];
