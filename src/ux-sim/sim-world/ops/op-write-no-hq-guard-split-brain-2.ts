import { Command } from 'commander';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerReleaseChecklistSetCommand } from '../../../cli/release-checklist-set-cli.js';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-2',
  title: 'Checklist set writes only on HQ',
  async run(ctx) {
    const root = join(ctx.universeRoot, `checklist-hq-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const prevConfigDir = getElanousConfigDirOverride();
    const prevConfigSource = getElanousConfigDirOverrideSource();
    const prevExit = process.exitCode;
    const prevTrack = process.env.ELANOUS_TRACK;
    const origLog = console.log;
    const origErr = console.error;
    const stderr: string[] = [];

    try {
      setElanousConfigDir(root, 'flag');
      process.env.ELANOUS_TRACK = 'OP';
      addItem('9.9.9', { id: 'CELL-SIM', title: 'Checklist HQ guard sim target', owner: 'OP' });

      const store = fileLeaseStore(join(root, 'hq', 'lease.json'), () => 100);
      store.cas(null, serializeLease({
        holder: 'hq-1',
        generation: 3,
        acquiredAt: 100,
        renewedAt: 100,
        ttlSeconds: 1500,
      }));
      const depsFor = (hostName: string): HqDeps => ({
        store,
        config: { hostName, standby: '' },
        hostPath: join(root, 'missing-host'),
        localPath: join(root, 'hq', 'local.json'),
        seenPath: join(root, 'hq', 'seen-generation'),
        now: () => 100,
        log: (() => {}) as unknown as NonNullable<HqDeps['log']>,
      });

      console.log = () => {};
      console.error = (msg: unknown) => { stderr.push(String(msg)); };

      process.exitCode = 0;
      const nonHqCli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(nonHqCli, { hq: depsFor('worker-1') });
      await nonHqCli.parseAsync(['release', 'checklist', 'set', 'CELL-SIM', '--status', 'red', '--version', '9.9.9'], { from: 'user' });
      const workerExit = process.exitCode ?? 0;
      const statusAfterWorker = listChecklist('9.9.9').items.find((item) => item.id === 'CELL-SIM')?.status;

      process.exitCode = 0;
      const hqCli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(hqCli, { hq: depsFor('hq-1') });
      await hqCli.parseAsync(['release', 'checklist', 'set', 'CELL-SIM', '--status', 'red', '--version', '9.9.9'], { from: 'user' });
      const hqExit = process.exitCode ?? 0;
      const statusAfterHq = listChecklist('9.9.9').items.find((item) => item.id === 'CELL-SIM')?.status;

      const sentToHq = stderr.some((line) => line.includes('Ledger writes require headquarters; send the request to headquarters.'));
      ctx.recorder.event('ops.checklist-set-hq-guard', {
        synthetic: true,
        workerExit,
        sentToHq,
        statusAfterWorker,
        hqExit,
        statusAfterHq,
      });

      const ok = workerExit !== 0 && sentToHq && statusAfterWorker === 'yellow' && hqExit === 0 && statusAfterHq === 'red';
      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'checklist set HQ guard contract mismatch',
            diff: JSON.stringify({ workerExit, sentToHq, statusAfterWorker, hqExit, statusAfterHq, stderr }),
          };
    } finally {
      console.log = origLog;
      console.error = origErr;
      process.exitCode = prevExit ?? 0;
      if (prevTrack === undefined) delete process.env.ELANOUS_TRACK;
      else process.env.ELANOUS_TRACK = prevTrack;
      if (prevConfigDir) setElanousConfigDir(prevConfigDir, prevConfigSource ?? undefined);
      else resetElanousConfigDir();
    }
  },
}];
