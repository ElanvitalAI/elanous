import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noteRound, restsNow, type HeldRounds } from './spot-held-rounds.js';
import { guardSpot, loadSpotPolicy } from './spot-workers.js';
import { acceptSpotSignal, drainSpotJobs } from '../worker/spot-park.js';

const T = Date.parse('2026-12-25T00:00:00Z'), at = (min: number) => new Date(T + min * 60_000);
const p = loadSpotPolicy().retireCheck;

test('a host rests after the tries in a row, gets one more after the rest, and an end clears it', () => {
  let r: HeldRounds = { hosts: {} };
  const said: string[][] = [];
  for (let i = 0; i < p.heldTries; i++) { expect(restsNow(r, 'a', at(i), p)).toBeNull(); const out = noteRound(r, { finished: false, held: { a: 'work' } }, at(i), p); r = out.next; said.push(out.stuck); }
  expect(said.flat()).toEqual(['a']);
  expect(restsNow(r, 'a', at(p.heldTries), p)).toContain('work');
  expect(restsNow(r, 'b', at(p.heldTries), p)).toBeNull();
  const later = p.heldTries + p.againMin;
  expect(restsNow(r, 'a', at(later), p)).toBeNull();
  r = noteRound(r, { finished: false, held: { a: 'work' } }, at(later), p).next;
  expect(restsNow(r, 'a', at(later + 1), p)).not.toBeNull();
  expect(noteRound(r, { finished: true, ended: ['a'] }, at(later + 2), p).next).toEqual({ hosts: {} });
});

test('an hour of rounds that finish nothing is told once · a finished round or a long pause starts the clock again', () => {
  let r: HeldRounds = { hosts: {} };
  const told: number[] = [];
  const go = (min: number, finished = false) => { const out = noteRound(r, { finished }, at(min), p); r = out.next; if (out.stalled !== null) told.push(min); };
  for (let m = 0; m <= p.stallNoticeMin * 2; m += 6) go(m);
  expect(told).toEqual([p.stallNoticeMin]);
  const from = p.stallNoticeMin * 3 + 1;
  go(from); expect(r.openSince).toBe(at(from).toISOString());
  go(from + 6, true); expect(r.openSince).toBeUndefined();
});

test('no more spots leave for a full disk in a day than the policy says while work waits', () => {
  const pol = loadSpotPolicy(), now = at(0);
  const row = (host: string, more = {}) => ({ host, offerId: 'x', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 't', instanceId: host, publicIp: null, tailnetIp: null, hourlyUsd: 0.2, state: 'ready', stage: 'pregate',
    launchedAt: at(-90).toISOString(), stateAt: at(-80).toISOString(), firstWorkAt: at(-70).toISOString(), zeroWorkSince: at(-60).toISOString(), lastDeskObservationAt: now.toISOString(), ...more });
  const hosts = Array.from({ length: pol.fleet.replaceDailyMax + 1 }, (_, i) => `s${i}`);
  const facts = { at: now.toISOString(), autoscale: null, monthSpendUsd: 0, load: {}, leases: [], runRateUsd: 0, hoursLeft: 400, spotMonthUsd: 0, placed: {}, desk: {}, worldHosts: hosts,
    readinessReplace: Object.fromEntries(hosts.map(h => [h, 'disk'])), demand: { plan: [{ stage: 'pregate', servable: 40, forecast: 40, workers: 4 }] } };
  const leave = (workers: unknown[]) => guardSpot({ workers, preemptions: [], lastLaunchAt: null } as never, facts as never, pol, now).filter(c => c.action === 'retire' && c.allowed).length;
  expect(leave(hosts.map(h => row(h)))).toBe(pol.fleet.replaceDailyMax);
  expect(leave([row('s0'), ...hosts.slice(1).map(h => row(h, { state: 'retired', endedAt: at(-30).toISOString(), replacedAt: at(-40).toISOString() }))])).toBe(0);
});

test('a card that waits for a person or a goal that ended does not hold the machine its commits are on · a shipment under way does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'card-holds-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor'), host = 'sim-card'; mkdirSync(dir, { recursive: true });
    const ledger = (status: string) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: { id: 'G', status, cls: 'hq-ship', ship: { host, branch: 'capsule/x', tries: 3 } } }, batches: {}, pregates: {} }));
    acceptSpotSignal(root, host, 'interrupt', at(0).toISOString(), T, () => {}, () => {}, true);
    for (const status of ['carded', 'done', 'failed']) { ledger(status); expect(await drainSpotJobs(root, host, T)).toBe(true); }
    for (const status of ['ship', 'card', 'placed']) { ledger(status); expect(await drainSpotJobs(root, host, T, { dir, now: at(0), policy: {} } as never).catch(() => false)).toBe(false); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
