// SPOT-NOTICE-KEYLESS-DOOR — HQ asks the cloud which spots it is taking back. A check-only spot has no key to tell HQ, and no route to it
// either (12-22: HQ learned 5 minutes late that one was gone). The desk asks on its own pass, for all its spots in one read-only call.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../kit/gate-desk/index.js';
import type { SpotWorker } from './spot-workers.js';

interface CloudAnswer { asked?: boolean; leaving?: LeavingRow[] }
export interface LeavingRow { instanceId: string; code: string; noticeAt: string; goneBy: string }
export interface LeavingAsk {
  readonly asked: number;
  readonly leaving: Array<{ host: string; code: string; noticeAt: string }>;
  /** why a spot with work was not asked about (its cloud has no such question yet · the call failed or was slow) */
  readonly notAsked: Record<string, string>;
}
export interface LeavingIo {
  root: string;
  askS: number;
  offer(id: string): { provider: string; region?: string } | null;
  goingAwayDir: string;
  writeGoingAway: typeof import('./spot-workers.js').writeGoingAway;
  /** the actuator's `leaving` step · the provider difference lives there only */
  ask(arg: Record<string, unknown>, timeoutMs: number): { status: number | null; stdout: string };
}

function liveIo(root: string): LeavingIo {
  const spot = require('./spot-workers.js') as typeof import('./spot-workers.js');
  const policy = spot.loadSpotPolicy();
  return {
    root, askS: policy.watch.leavingAskS, goingAwayDir: join(root, policy.goingAway.dir), writeGoingAway: spot.writeGoingAway,
    offer: id => spot.offerById(policy, id) as ReturnType<LeavingIo['offer']> ?? null, // drill and replacement spots too
    ask: (arg, timeout) => {
      const r = spawnSync(process.env.ELANOUS_SPOT_ACTUATOR || spot.DEFAULT_SPOT_ACTUATOR, ['leaving', '-', JSON.stringify(arg)], { encoding: 'utf8', env: process.env, timeout, killSignal: 'SIGKILL' });
      return { status: r.status, stdout: r.stdout ?? '' };
    },
  };
}

function liveRoot(): string {
  const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
  const { resRoot } = require('./burst.js') as typeof import('./burst.js');
  return resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
}

/** Ask about the spots that run a desk job now, and, while a job waits, about every spot this pass could place one on (12-23: a spot that
 *  had ended idle got three more jobs, and each failed). Record an interruption for each one the cloud is taking back. The desk pass that
 *  follows puts their jobs back in line; a job moves by its attempt number, so an answer of the old run is ignored. Never throws. */
export function askLeavingSpots(stateRoot: string, nowMs: number, jobs: readonly Pick<Job, 'status' | 'host'>[], io?: LeavingIo): LeavingAsk | null {
  try {
    const { acceptSpotSignal, saidLeaving, spotDrain } = require('../worker/spot-park.js') as typeof import('../worker/spot-park.js');
    // A machine that said it is taken back is asked about too, also when it has no work: it must not get any.
    const busy = new Set([...jobs.flatMap(j => (j.status === 'running' && j.host ? [j.host] : [])), ...saidLeaving(stateRoot, nowMs)]);
    const placing = jobs.some(j => j.status === 'queued');
    if (!busy.size && !placing) return null;
    const root = io?.root ?? liveRoot();
    const ledger = join(root, 'spot-workers', 'fleet.json');
    if (!existsSync(ledger)) return null; // this HQ never had a spot
    // An unreadable ledger throws: the report below then says why nobody was asked.
    const spots = (JSON.parse(readFileSync(ledger, 'utf8')) as { workers: SpotWorker[] }).workers.filter(w => (busy.has(w.host) || placing && w.state === 'ready') && w.market === 'spot' && w.instanceId && !w.endedAt && spotDrain(stateRoot, w.host)?.signal !== 'interrupt');
    if (!spots.length) return null;
    const live = io ?? liveIo(root);
    const until = performance.now() + live.askS * 1000; // not-policy: unit conversion
    const pools = new Map<string, { arg: { provider: string; region?: string }; spots: SpotWorker[] }>();
    const notAsked: Record<string, string> = {};
    for (const w of spots) {
      const offer = live.offer(w.offerId);
      if (!offer) { notAsked[w.host] = 'its offer is no longer in the policy'; continue; }
      const key = `${offer.provider}/${offer.region ?? '-'}`;
      const pool = pools.get(key) ?? { arg: { provider: offer.provider, region: offer.region }, spots: [] };
      pool.spots.push(w); pools.set(key, pool);
    }
    const leaving: LeavingAsk['leaving'] = [];
    let asked = 0;
    for (const [key, pool] of pools) {
      const left = Math.ceil(until - performance.now()); // a process limit takes whole milliseconds
      const r = left > 0 ? live.ask({ ...pool.arg, instanceIds: pool.spots.map(w => w.instanceId), askS: live.askS }, left) : { status: null, stdout: '' };
      let answer: CloudAnswer | null = null;
      try { answer = r.status === 0 ? JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '') as CloudAnswer : null; } catch { /* unreadable = not asked */ }
      if (!answer?.asked || !Array.isArray(answer.leaving)) {
        notAsked[key] = answer?.asked === false ? 'this cloud cannot be asked yet' : 'the call failed or was slow; the next pass asks again';
        continue;
      }
      asked += pool.spots.length;
      for (const row of answer.leaving) {
        const w = pool.spots.find(s => s.instanceId === row.instanceId);
        if (!w || !Number.isFinite(Date.parse(row.noticeAt)) || !Number.isFinite(Date.parse(row.goneBy))) continue;
        acceptSpotSignal(stateRoot, w.host, 'interrupt', row.goneBy, Date.parse(row.noticeAt), () => {}, () => {
          live.writeGoingAway(live.goingAwayDir, { schema: 1, host: w.host, reason: 'spot-preempt', source: `cloud-api:${row.code}`,
            noticeAt: row.noticeAt, goneBy: row.goneBy, provider: w.provider, writer: 'guardian.spot-watch' });
        });
        leaving.push({ host: w.host, code: row.code, noticeAt: row.noticeAt });
      }
    }
    return { asked, leaving, notAsked };
  } catch (error) {
    return { asked: 0, leaving: [], notAsked: { all: String(error).slice(0, 200) } };
  }
}
