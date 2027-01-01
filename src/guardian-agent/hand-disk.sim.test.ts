// HAND-WORKTREE-AGE-HYGIENE (0.4.6 P0 · 대표 12-05 08:09) — scene: minih at 100% disk overnight. The macrophage's hand-wt-age step
// harvests each host's pass, a host still under the hold after its pass leaves pregate / hand placement (world row reserved) and
// comes back by itself once free space recovers. Literal expectations · the host answers are injected (no ssh from a test).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPaid, writeHostFacts, type HostProbe } from './hosts.js';
import { readResourceLedger } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { hostsFor } from '../kit/resource-facts/route.js';
import { sweepHandDisk, type HandWtAgeAnswer, type HandWtAgeReceipt } from '../kit/reap/hand-wt-age.js';

const up = (host: string): HostProbe => ({ host, reachable: true, load1: 1, ncpu: 14, diskFreeMb: 31000 });
const sweep = (hosts: string[], now: Date, path: string, ask: (h: string) => HandWtAgeAnswer | { error: string }) =>
  sweepHandDisk(hosts, { isLocal: () => false, actorOf: (h) => ({ id: `${isPaid(h) ? 'vm' : 'host'}:${h}`, kind: isPaid(h) ? 'vm' : 'host' }), now, path, ask });
// only the scene's own hosts: the machine running the test may add its own configured hosts (aws2 adds msb1 · 12-05 pregate)
const SCENE = new Set(['minim5', 'mbp', 'minih']);
const routed = (path: string, at: Date) => hostsFor('pregate', {
  facts: resolveFacts({ actors: foldWorld(readResourceLedger(path), at).actors, policy: { hosts: { minim5: { roles: ['gate'] }, mbp: { roles: ['gate'] }, minih: { roles: ['gate'] } } }, now: at }),
  nowMs: +at, probe: up,
}).filter(h => SCENE.has(h)).sort();
const meta = (path: string, at: Date, id: string) => foldWorld(readResourceLedger(path), at).actors.find(a => a.id === id)?.meta ?? {};
const pass = (freeMbAfter: number): HandWtAgeReceipt => ({ schema: 'hand-wt-age-receipt/1', at: '2026-12-05T08:31:00.000Z', root: '/Users/x/elanous-hq/hands', apply: true, mode: 'pressure',
  cutoff: '2026-12-04T20:31:00.000Z', freeMbBefore: 116, freeMbAfter, freedBytes: (freeMbAfter - 116) * 1024 * 1024, trees: 41, removed: ['t1', 't2', 't3', 't4'], salvaged: ['t2'], kept: { busy: 2 }, caches: [] });
const answer = (freeMbNow: number, last: HandWtAgeReceipt | null): HandWtAgeAnswer => ({ schema: 'hand-wt-age-answer/1', root: '/Users/x/elanous-hq/hands', freeMbNow, last, running: false, started: true });

describe('HAND-WORKTREE-AGE-HYGIENE — the macrophage holds a full host out of placement and puts it back', () => {
  test('a repeated host below the disk floor without a receipt is asked and reported once per pass', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hand-disk-once-')), 'events.jsonl'); writeFileSync(path, '');
    const calls: string[] = [];
    const rows = sweep(['minih', 'minih'], new Date('2026-12-05T08:15:00.000Z'), path, host => {
      calls.push(host); return answer(116, null);
    });
    expect(calls).toEqual(['minih']);
    expect(rows?.map(r => [r.host, r.status, r.facts.lastAt])).toEqual([['minih', 'pressure', null]]);
  });
  test('minih: first spawn starts the pass (no hold) · second spawn 9000MB after the pass → reserved, out of pregate · recovered 31000MB → back', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hand-disk-')), 'events.jsonl'); writeFileSync(path, '');
    const t0 = new Date('2026-12-05T08:15:00.000Z'); const t1 = new Date('2026-12-05T08:45:00.000Z'); const t2 = new Date('2026-12-05T10:15:00.000Z');
    const probes = [up('minim5'), up('mbp'), up('minih')];
    writeHostFacts(probes, t0, path);
    expect(routed(path, t0)).toEqual(['mbp', 'minih', 'minim5']);

    // spawn 1 — 116MB free, no pass has run yet: «pressure», never held on a guess
    const s1 = sweep(['minih', 'mbp'], t0, path, (h) => (h === 'minih' ? answer(116, null) : answer(80000, null)))!;
    expect(s1.map(r => [r.host, r.status, r.change])).toEqual([['minih', 'pressure', 'none'], ['mbp', 'ok', 'none']]);
    expect(routed(path, t0)).toEqual(['mbp', 'minih', 'minim5']);

    // spawn 2 — the pass removed 4 trees but minih is still at 9000MB → held (reserved) · the fact row carries freed bytes and free after
    const s2 = sweep(['minih'], t1, path, () => answer(9000, pass(9000)))!;
    expect(s2.map(r => [r.host, r.status, r.change])).toEqual([['minih', 'held', 'held']]);
    expect(meta(path, t1, 'host:minih')).toMatchObject({ health: 'reserved', healthNote: 'disk pressure — free 9000MB < 20480MB after the hand worktree pass',
      diskHold: { since: '2026-12-05T08:45:00.000Z', freeMb: 9000 }, diskGc: { status: 'held', freeMbAfter: 9000, freedBytes: 8884 * 1024 * 1024, removed: 4, salvaged: 1 } });
    expect(routed(path, t1)).toEqual(['mbp', 'minim5']);
    // the next pulse's host-facts write keeps it reserved (the probe alone says healthy)
    writeHostFacts(probes, new Date(t1.getTime() + 6 * 60_000), path);
    expect(meta(path, new Date(t1.getTime() + 6 * 60_000), 'host:minih')).toMatchObject({ health: 'reserved' });
    expect(routed(path, new Date(t1.getTime() + 6 * 60_000))).toEqual(['mbp', 'minim5']);

    // spawn N — the disk recovered past the release line → hold cleared · the host-facts write brings it back to pregate
    const s3 = sweep(['minih'], t2, path, () => answer(31000, pass(31000)))!;
    expect(s3.map(r => [r.host, r.status, r.change])).toEqual([['minih', 'released', 'released']]);
    expect(meta(path, t2, 'host:minih').diskHold).toBeNull();
    writeHostFacts(probes, new Date(t2.getTime() + 60_000), path);
    expect(routed(path, new Date(t2.getTime() + 60_000))).toEqual(['mbp', 'minih', 'minim5']);
  });

  test('fleet-work recovery: a finished batch raises minih above 20GB and releases the hold', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hand-fleet-disk-')), 'events.jsonl'); writeFileSync(path, '');
    const t0 = new Date('2026-12-05T08:45:00.000Z'); const t1 = new Date('2026-12-05T10:15:00.000Z');
    const held = sweep(['minih'], t0, path, () => answer(705, pass(705)))!;
    expect(held.map(r => r.status)).toEqual(['held']);
    const recovered = sweep(['minih'], t1, path, () => answer(31000, { ...pass(31000), removed: ['/home/minih/fleet-work/fc-finished'], salvaged: ['/home/minih/hand-receipts/fc-finished'] }))!;
    expect(recovered.map(r => [r.status, r.change, r.facts.freeMbNow])).toEqual([['released', 'released', 31000]]);
    expect(meta(path, t1, 'host:minih').diskHold).toBeNull();
  });

  test('an unreachable host keeps the hold it had (unknown never releases) · an unheld unreachable host is «unknown», not ok', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'hand-disk-')), 'events.jsonl'); writeFileSync(path, '');
    const t1 = new Date('2026-12-05T08:45:00.000Z'); const t2 = new Date('2026-12-05T09:00:00.000Z');
    sweep(['minih'], t1, path, () => answer(9000, pass(9000)));
    const s = sweep(['minih', 'mbp'], t2, path, () => ({ error: 'ssh: connect to host minih port 22: Operation timed out' }))!;
    expect(s.map(r => [r.host, r.status, r.change])).toEqual([['minih', 'held', 'kept'], ['mbp', 'unknown', 'none']]);
    expect(meta(path, t2, 'host:minih').diskHold).toMatchObject({ freeMb: 9000 });
  });
});
