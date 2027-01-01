// Synthetic finished batches; exercise the shipped handWorktreeAgeGc handler.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeBatch(fleetWork: string, name: string, old: Date): string {
  const batch = join(fleetWork, name);
  mkdirSync(batch, { recursive: true });
  for (const [fileName, contents] of [['goals.json', '{"goal":"one"}\n'], ['batch.rc', '0\n'], ['run.log', 'important record\n']] as const) {
    const file = join(batch, fileName);
    writeFileSync(file, contents);
    utimesSync(file, old, old);
  }
  utimesSync(batch, old, old);
  return batch;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-RECORDS-REACH-HQ',
  title: 'No fc-* folder is deleted while HQ lacks its records',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const root = join(home, 'hands');
    const fleetWork = join(home, 'fleet-work');
    mkdirSync(root, { recursive: true });
    const old = new Date('2026-01-01T00:00:00Z');
    const missing = makeBatch(fleetWork, 'fc-missing-records', old);
    const present = makeBatch(fleetWork, 'fc-has-records', old);

    let now = Date.parse('2026-12-25T00:00:00Z');
    const deps = { ...liveHandWtAgeDeps, now: () => new Date(now), freeMb: () => 1000, busyPaths: () => [] };
    const previous = process.env.ELANOUS_RECORDS_AT_HQ;
    const run = () => handWorktreeAgeGc({ apply: true, json: true, allowedBy: 'host-room.yaml#clean=1' }, { home, root, deps });
    try {
      // Phase 1: HQ has neither folder's records -> both must stay after the listing wait.
      process.env.ELANOUS_RECORDS_AT_HQ = '';
      await run();
      now += 2 * 60 * 60 * 1000;
      await run();
      const keptWhenEmpty = existsSync(join(missing, 'run.log')) && existsSync(join(present, 'run.log'));
      ctx.recorder.event('records-absent-at-hq', { keptMissing: existsSync(join(missing, 'run.log')), keptPresent: existsSync(join(present, 'run.log')) });
      if (!keptWhenEmpty) {
        return simWorldFailure('HQ lacks records but fc-* folder was deleted', 'HQ lacks records but fc-* folder was deleted');
      }

      // Phase 2: HQ now has fc-has-records, still lacks fc-missing-records -> only fc-has-records may go.
      process.env.ELANOUS_RECORDS_AT_HQ = 'fc-has-records';
      now += 2 * 60 * 60 * 1000;
      await run();
      now += 2 * 60 * 60 * 1000;
      await run();
      const missingStillKept = existsSync(join(missing, 'run.log'));
      const presentRemoved = !existsSync(present);
      ctx.recorder.event('records-partial-at-hq', { missingStillKept, presentRemoved });
      if (!missingStillKept) {
        return simWorldFailure('HQ lacks records for fc-missing-records but it was deleted', 'HQ lacks records for fc-missing-records but it was deleted');
      }
      if (!presentRemoved) {
        return simWorldFailure('HQ has records for fc-has-records but it was not deleted', 'HQ has records for fc-has-records but it was not deleted');
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_RECORDS_AT_HQ;
      else process.env.ELANOUS_RECORDS_AT_HQ = previous;
    }
  },
}];
