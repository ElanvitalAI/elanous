import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { poolSpots, type PoolRow } from '../../../res-graphs/spot-warm-pool.js';
import { poolWorld } from '../fleet/spot-warm-pool-lend-clean-return.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

function stripSeal(root: string, host: string) {
  const file = join(root, 'spot-workers', 'pool.json');
  const pool = JSON.parse(readFileSync(file, 'utf8')) as Record<string, PoolRow>;
  if (pool[host]) delete pool[host]!.seal;
  writeFileSync(file, `${JSON.stringify(pool, null, 1)}\n`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52362-1',
  title: 'Legacy pool.json clean/lent rows without seal are replaced before lending and after first job ends, supplying subsequent jobs',
  async run({ universeRoot }): Promise<SimWorldScenarioOutcome> {
    const bad: string[] = [];
    const is = (what: string, got: unknown, want: unknown = true) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    };

    // 1. Legacy clean row (no seal): never lent, replaced before lending, subsequent jobs run on the new sealed spot.
    const p1 = poolWorld(join(universeRoot, 'legacy-clean'));
    try {
      const oldClean = await p1.warm(1);
      is('warmed oldClean', Boolean(oldClean));
      stripSeal(p1.w.root, oldClean);
      is('legacy clean not open in poolSpots', poolSpots({ root: p1.w.root }).find(s => s.host === oldClean)?.open, false);
      is('legacy clean refused by borrow', typeof p1.start(oldClean, 'job-1'), 'string');
      p1.w.tick(3);
      await p1.keep();
      is('legacy clean retired', p1.w.cloud[oldClean]?.state, 'terminated');
      const fresh1 = await p1.warm(1);
      is('replacement warmed', Boolean(fresh1) && fresh1 !== oldClean);
      is('job-1 borrows replacement', p1.start(fresh1, 'job-1'), null);
      p1.end(fresh1, 'job-1');
      p1.w.tick(3);
      await p1.keep();
      is('job-2 borrows same sealed spot', p1.start(fresh1, 'job-2'), null);
      is('no leaks on legacy-clean path', p1.seen, []);
    } finally { p1.w.restoreEnv(); }

    // 2. Legacy lent row (no seal): running job finishes, spot is dropped after stop/save/revoke, replacement supplies subsequent jobs.
    const p2 = poolWorld(join(universeRoot, 'legacy-lent'));
    try {
      const oldLent = await p2.warm(2);
      is('warmed oldLent', Boolean(oldLent));
      is('legacy job-1 started', p2.start(oldLent, 'job-legacy'), null);
      stripSeal(p2.w.root, oldLent);
      p2.w.tick(3);
      await p2.keep();
      is('running legacy job left alone', p2.box(oldLent).procs.length, 1);
      p2.end(oldLent, 'job-legacy');
      p2.w.tick(3);
      await p2.keep();
      is('legacy lent dropped after job ends', p2.w.cloud[oldLent]?.state, 'terminated');
      is('legacy key revoked', p2.dead.has('key of job-legacy 1'));
      const fresh2 = await p2.warm(1);
      is('replacement after legacy lent warmed', Boolean(fresh2) && fresh2 !== oldLent);
      is('subsequent job-2 starts on replacement', p2.start(fresh2, 'job-2'), null);
      p2.end(fresh2, 'job-2');
      p2.w.tick(3);
      await p2.keep();
      is('subsequent job-3 reuses replacement', p2.start(fresh2, 'job-3'), null);
      is('no leaks on legacy-lent path', p2.seen, []);
    } finally { p2.w.restoreEnv(); }

    return bad.length ? { ok: false, diff: bad.join(' | ') } : { ok: true };
  },
}];
