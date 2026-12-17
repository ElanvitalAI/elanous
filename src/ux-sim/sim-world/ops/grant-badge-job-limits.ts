// GRANT-BADGE-JOB-LIMITS — Seat badge carries per-job holds and time limits (내부 문서 `SIMKIT` §4).
// The real relay handler + real GrantStore run in ctx.universeRoot; only the provider adapter is fake. The numbers a seat reads on
// /v1/grant/me and /v1/grant/run are compared with independent literals AND with what the relay itself held and enforced.
import { join } from 'node:path';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

type Badge = { jobs: string[]; holds?: Record<string, number>; jobLimits?: Record<string, { maxSeconds: number }>; max_seconds?: number };
export interface BadgeJobLimitsObserved {
  multiMe: Badge; multiRun: { max_seconds?: number; job?: string; badge: Badge }; multiRunB: { max_seconds?: number };
  oneMe: Badge; oneRun: { max_seconds?: number; badge: Badge };
  /** what the relay itself did for the run of `job-a` on the multi-job grant */
  relayHeld: number; relayDeadlineSeconds: number;
}

/** Drives seat → /me → run for a multi-job grant (two runnable jobs + two the relay cannot run) and a one-job grant. */
export async function observeBadgeJobLimits(dbPath: string): Promise<BadgeJobLimitsObserved> {
  const now = () => Date.UTC(2026, 11, 15, 9);
  const store = new GrantStore(dbPath, () => new Date(now()));
  try {
    const policy = parseGrantPolicy({ jobs: {
      'job-a': { provider: 'sim-gpu', image: 'sim/a', max_seconds: 240, usd_per_run: 0.25 },
      'job-b': { provider: 'sim-gpu', image: 'sim/b', max_seconds: 1800, max_usd_per_hour: 2 },
      'no-image': { provider: 'sim-gpu', max_seconds: 60, usd_per_run: 0.1 },
    } });
    const held: { micros: number; seconds: number }[] = [];
    let grantId = '';
    const relay = makeGrantRelay({
      store, policy: () => policy, now, keyFor: async () => 'sim-key-0000000000', peer: () => 'sim-peer', record: () => {},
      adapters: { 'sim-gpu': { id: 'sim-gpu', run: async (_job, ctx) => {
        held.push({ micros: store.committed(grantId), seconds: Math.round((ctx.deadlineMs - now()) / 1000) });
        return { ok: true, output: {}, seconds: 5, costMicros: 100_000 };
      } } },
    });
    const seatOn = async (allow: string[], install: string) => {
      const grant = store.createGrant({ label: 'Sim credit', provider: 'sim-gpu', secretRef: 'sim', budgetMicros: 5_000_000, perSeatMicros: 5_000_000, expiresAt: '2099-01-01T00:00:00.000Z', allow, runsPerHour: 10, concurrent: 1 });
      grantId = grant.id;
      const { code } = store.share(grant.id, 1, null);
      const r = await relay.handle(new Request('http://relay.test/v1/grant/redeem', { method: 'POST', body: JSON.stringify({ code, install }) }));
      return (await r.json() as { token: string }).token;
    };
    const me = async (token: string) => (await (await relay.handle(new Request('http://relay.test/v1/grant/me', { headers: { authorization: `Bearer ${token}` } }))).json() as { badge: Badge }).badge;
    const run = async (token: string, job: string) => await (await relay.handle(new Request('http://relay.test/v1/grant/run', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ job }) }))).json() as { max_seconds?: number; job?: string; badge: Badge };

    const multi = await seatOn(['job-a', 'job-b', 'no-image', 'not-in-policy'], 'multi-device-0001');
    const multiMe = await me(multi);
    const multiRun = await run(multi, 'job-a');
    const relayHeld = held[0]!.micros;
    const relayDeadlineSeconds = held[0]!.seconds;
    const multiRunB = await run(multi, 'job-b');
    const one = await seatOn(['job-a'], 'one-device-0002');
    const oneMe = await me(one);
    const oneRun = await run(one, 'job-a');
    return { multiMe, multiRun, multiRunB, oneMe, oneRun, relayHeld, relayDeadlineSeconds };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRANT-BADGE-JOB-LIMITS',
    title: 'Seat badge carries per-job holds and time limits',
    async run(ctx) {
      const o = await observeBadgeJobLimits(join(ctx.universeRoot, 'badge-job-limits.sqlite'));
      ctx.recorder.event('badge', { holds: o.multiMe.holds, jobLimits: o.multiMe.jobLimits, runSeconds: o.multiRun.max_seconds });
      // independent literals: job-a = $0.25 per run (250000) · 240 s; job-b = 1800 s × $2/h = $1 (1000000); no-image / not-in-policy are left out
      const want = { holds: { 'job-a': 250_000, 'job-b': 1_000_000 }, jobLimits: { 'job-a': { maxSeconds: 240 }, 'job-b': { maxSeconds: 1800 } } };
      const checks: Array<[string, boolean]> = [
        ['/me holds', JSON.stringify(o.multiMe.holds) === JSON.stringify(want.holds)],
        ['/me jobLimits', JSON.stringify(o.multiMe.jobLimits) === JSON.stringify(want.jobLimits)],
        ['/run badge holds + jobLimits', JSON.stringify(o.multiRun.badge.holds) === JSON.stringify(want.holds) && JSON.stringify(o.multiRun.badge.jobLimits) === JSON.stringify(want.jobLimits)],
        ['/run max_seconds of the job that ran', o.multiRun.max_seconds === 240 && o.multiRunB.max_seconds === 1800],
        ['multi-job grant has no badge.max_seconds', o.multiMe.max_seconds === undefined],
        ['one-job grant badge.max_seconds (/me and /run)', o.oneMe.max_seconds === 240 && o.oneRun.badge.max_seconds === 240 && o.oneRun.max_seconds === 240],
        ['hold equals what the relay reserved (250000)', o.relayHeld === 250_000 && o.multiMe.holds?.['job-a'] === o.relayHeld],
        ['limit equals the deadline the relay set (240 s)', o.relayDeadlineSeconds === 240],
      ];
      const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? { ok: false, diff: `not true: ${failed.join(' · ')}`, reason: `not true: ${failed.join(' · ')}` } : { ok: true };
    },
  },
];
