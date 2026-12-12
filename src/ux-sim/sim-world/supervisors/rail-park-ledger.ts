import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-PARK-LEDGER',
  title: 'Restarted rail preserves every parked position and its sole owner',
  async run(ctx) {
    const configDir = mkdtempSync(join(tmpdir(), 'rail-park-ledger-'));
    try {
      const call = (...args: string[]) => simCli(['--config-dir', configDir, 'rail', 'service', ...args], {
        mode: 'spawn',
        configRoot: configDir,
        stateRoot: configDir,
        allowPaths: [['rail', 'service', 'park'], ['rail', 'service', 'resume'], ['rail', 'service', 'snapshot']],
      });
      const workIds = [`mission-${ctx.seed}-a`, `mission-${ctx.seed}-b`];
      const owner = 'mission-worker';
      const version = 'pre-restart';
      const epoch = ctx.seed;
      const checkpoint = (workId: string) => `checkpoint:${workId}`;
      const parked = [];
      for (const workId of workIds) {
        parked.push(await call('park', '--service', owner, '--work', workId, '--version', version,
          '--epoch', String(epoch), '--checkpoint', checkpoint(workId)));
      }
      const rival = await call('park', '--service', 'other-worker', '--work', workIds[0]!, '--version', version);
      const before = await call('snapshot');
      const dispositions = [];
      for (const workId of workIds) {
        const receiptPath = join(configDir, `${workId}.json`);
        writeFileSync(receiptPath, JSON.stringify({
          schema: 'rail-park@1', service: owner, workId, startedVersion: version,
          epoch, checkpointRef: checkpoint(workId), kind: 'resume',
        }));
        dispositions.push(await Promise.all([call('resume', receiptPath), call('resume', receiptPath)]));
      }
      const outsidePath = join(configDir, 'outside.json');
      writeFileSync(outsidePath, JSON.stringify({
        schema: 'rail-park@1', service: owner, workId: 'outside', startedVersion: version,
        epoch, checkpointRef: null, kind: 'requeue',
      }));
      const outside = await call('resume', outsidePath);
      const after = await call('snapshot');
      const held = outside.exitCode === 0 && JSON.parse(outside.stdout).effect === 'held';
      const replayed = dispositions.every(pair => pair.every(result => result.exitCode === 0) &&
        pair.map(result => JSON.parse(result.stdout).effect).sort().join(',') === 'applied,duplicate');
      const snapshotMatches = (result: typeof before, state: string, expectedEpoch: number) => {
        if (result.exitCode !== 0) return false;
        const { work } = JSON.parse(result.stdout);
        return work.length === workIds.length && workIds.every((id, index) => {
          const row = work[index];
          return row.workId === id && row.service === owner && row.startedVersion === version &&
            row.state === state && row.epoch === expectedEpoch && row.checkpointRef === checkpoint(id);
        });
      };
      const observed = {
        parked: parked.every(result => result.exitCode === 0),
        soleOwner: rival.exitCode === 2 && rival.stderr.includes(owner),
        beforeRestartRecovery: snapshotMatches(before, 'parked', epoch),
        afterRestartRecovery: snapshotMatches(after, 'resumed', epoch + 1),
        replayed,
        held,
      };
      ctx.recorder.event('rail-park-ledger', { seed: ctx.seed, ...observed });
      return Object.values(observed).every(Boolean) ? { ok: true }
        : { ok: false, reason: 'park ledger position changed unexpectedly', diff: JSON.stringify(observed) };
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
}];
