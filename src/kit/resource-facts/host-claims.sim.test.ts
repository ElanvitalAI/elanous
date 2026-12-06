// HOST-CLAIM-DOOR sim — 12-06 msb1: one fleet batch started 16 nested decompose-sub batches at once (load 124/32).
// Scenes: 16 starters in one second · host already at load 124 · unmeasured load · a dead claimer · the waiter gets the freed slot.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimHostSlot, decideHostClaim, hostClaimsPolicyPath, parseHostClaimsPolicy, readHostClaims, type HostReading } from './host-claims.js';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { waitHostClaim } from '../../worker/fleet-decompose-live.js';

const policy = parseHostClaimsPolicy(readFileSync(hostClaimsPolicyPath(), 'utf8'));
const k = policy.kinds['decompose-sub']!;
const T = Date.parse('2026-12-06T04:00:00Z');
const quiet: HostReading = { load1: 4, ncpu: 32, atMs: T };
const deps = (root: string, reading: HostReading, nowMs = T, pid = process.pid) => ({ stateRoot: root, host: 'msb1', nowMs, pid, policy, headroom: () => 0.6, reading: () => reading });

describe('16 sub-cell batches asking in the same second get at most the guardian room and max_per_host', () => {
  test('quiet msb1 (4/32 · headroom 0.6 → room 15): grants stop at min(max_per_host, room ÷ cpu_per_claim) — never 16', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const got = Array.from({ length: 16 }, () => claimHostSlot('decompose-sub', deps(root, quiet)));
    const granted = got.filter(g => g.granted).length;
    expect(granted).toBe(Math.min(k.maxPerHost, Math.floor(Math.floor(32 * 0.6 - 4) / k.cpuPerClaim)));
    expect(readHostClaims(root, 'msb1')).toHaveLength(granted);
    expect(got.filter(g => !g.granted).every(g => /claims already|no guardian room/.test(g.why))).toBe(true);
  });
  test('msb1 at load 124/32: no claim at all — the room is negative', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const g = claimHostSlot('decompose-sub', deps(root, { load1: 124, ncpu: 32, atMs: T }));
    expect(g.granted).toBe(false);
    if (!g.granted) expect(g.why).toContain('no guardian room');
  });
  test('unmeasured or stale load: at most unmeasured_max claims', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const stale: HostReading = { load1: 1, ncpu: 32, atMs: T - (policy.staleFactMaxMin + 1) * 60_000 };
    const got = Array.from({ length: 4 }, () => claimHostSlot('decompose-sub', deps(root, stale)).granted);
    expect(got.filter(Boolean)).toHaveLength(policy.unmeasuredMax);
  });
  test('claims older than the load lag are in the reading — the room is not charged twice', () => {
    const old = [{ kind: 'decompose-sub', atMs: T - (policy.loadLagSec + 60) * 1000 }];
    const d = decideHostClaim({ kind: 'decompose-sub', claims: old, reading: { load1: 4, ncpu: 32, atMs: T }, headroom: 0.6, nowMs: T, policy });
    expect(d.grant).toBe(true); expect(d.why).toContain('unseen 0');
  });
  test('an unknown kind is refused by name (fail-closed)', () => {
    expect(decideHostClaim({ kind: 'nope', claims: [], reading: quiet, headroom: 0.6, nowMs: T, policy }).grant).toBe(false);
  });
});

describe('a claim lives as long as its process', () => {
  test('a dead claimer is dropped at the next ask · release frees the slot', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const dead = 2 ** 22 + 12345; // not-policy: a pid far above any live one on the test host
    for (let i = 0; i < k.maxPerHost; i++) claimHostSlot('decompose-sub', { ...deps(root, quiet, T - 3600_000), pid: dead });
    expect(readHostClaims(root, 'msb1')).toEqual([]);
    const a = claimHostSlot('decompose-sub', deps(root, quiet));
    expect(a.granted).toBe(true);
    if (a.granted) a.release();
    expect(readHostClaims(root, 'msb1')).toEqual([]);
  });
  test('the waiter asks again and starts when a sibling releases (bounded by the deadline)', async () => {
    let n = 0; let t = 0; const slept: number[] = [];
    const c = await waitHostClaim(10, undefined, 1, () => (++n < 3 ? { granted: false, why: 'no guardian room' } : { granted: true, why: 'ok', release: () => {} }), () => t, async (ms) => { slept.push(ms); t += ms; });
    expect(c.granted).toBe(true); expect(n).toBe(3); expect(slept).toEqual([1, 1]);
    const late = await waitHostClaim(2, undefined, 1, () => ({ granted: false, why: 'no guardian room' }), () => t, async (ms) => { t += ms; });
    expect(late.granted).toBe(false);
  });
  test('real slots: the host is full · a sibling releases · the real waiter takes the freed slot', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const held = Array.from({ length: k.maxPerHost }, () => claimHostSlot('decompose-sub', deps(root, { load1: 0, ncpu: 64, atMs: T - (policy.loadLagSec + 1) * 1000 })));
    expect(held.every(h => h.granted)).toBe(true);
    let tries = 0;
    const real = (kind: string) => { tries++; if (tries === 2) { const h = held[0]!; if (h.granted) h.release(); } return claimHostSlot(kind, deps(root, { load1: 0, ncpu: 64, atMs: T - (policy.loadLagSec + 1) * 1000 })); };
    let t = 0;
    const c = await waitHostClaim(10, undefined, 1, real, () => t, async (ms) => { t += ms; });
    expect(c.granted).toBe(true); expect(tries).toBe(2);
    expect(readHostClaims(root, 'msb1')).toHaveLength(k.maxPerHost);
  });
  test('a stop while waiting starts nothing — a claim granted after the stop is given back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const ac = new AbortController();
    const c = await waitHostClaim(10, ac.signal, 1, (kind) => { const g = claimHostSlot(kind, deps(root, quiet)); ac.abort(); return g; }, () => 0, async () => {});
    expect(c.granted).toBe(false);
    expect(readHostClaims(root, 'msb1')).toEqual([]);
    expect((await waitHostClaim(10, ac.signal, 1, (kind) => claimHostSlot(kind, deps(root, quiet)))).granted).toBe(false);
  });
});

describe('no lock: claimers racing never pass the line together', () => {
  test('a rival claim already written (not yet decided) counts — at a one-slot line the second claimer steps back', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const one = { ...policy, kinds: { 'decompose-sub': { ...k, maxPerHost: policy.unmeasuredMax } } }; // a one-slot line
    const dir = join(root, 'res', 'host-claims', 'msb1', 'decompose-sub'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `rival-${T}.json`), JSON.stringify({ pid: process.pid, at: T, kind: 'decompose-sub' })); // written, deciding
    const g = claimHostSlot('decompose-sub', { ...deps(root, quiet), policy: one });
    expect(g.granted).toBe(false);
    expect(readHostClaims(root, 'msb1')).toHaveLength(1); // the refused claim took its own file back
  });
  test('the wait is over before asking → no claim is even written', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    let t = 5;
    const c = await waitHostClaim(1, undefined, 1, (kind) => claimHostSlot(kind, deps(root, quiet)), () => t, async () => { t++; });
    expect(c.granted).toBe(false); expect(readHostClaims(root, 'msb1')).toEqual([]);
  });
  test('granted past the deadline is given back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    let t = 0;
    const c = await waitHostClaim(1, undefined, 1, (kind) => { const g = claimHostSlot(kind, deps(root, quiet)); t = 2; return g; }, () => t, async () => {});
    expect(c.granted).toBe(false); expect(readHostClaims(root, 'msb1')).toEqual([]);
  });
});

describe('a claim is never lost or leaked by a read or a throw', () => {
  test('an unreadable claim counts (not a free slot) · a half-written one is invisible · a throw after writing leaves nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const dir = join(root, 'res', 'host-claims', 'msb1', 'decompose-sub'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${process.pid}-${T}-torn.json`), '{"pid":'); writeFileSync(join(dir, '.inflight.json'), '{"pid":');
    writeFileSync(join(dir, `${2 ** 22 + 12345}-${T}-gone.json`), '{"pid":'); // not-policy: a pid far above any live one — its owner is gone
    expect(readHostClaims(root, 'msb1')).toHaveLength(policy.unmeasuredMax); // live owner's torn claim counted · in-flight skipped · dead owner's removed
    const boom = claimHostSlot('decompose-sub', { ...deps(root, quiet), headroom: () => { throw new Error('def unreadable'); } });
    expect(boom.granted).toBe(false);
    const bad = claimHostSlot('decompose-sub', { ...deps(root, quiet), policy: { ...policy, kinds: {} } });
    expect(bad.granted).toBe(false);
    expect(readHostClaims(root, 'msb1')).toHaveLength(policy.unmeasuredMax); // neither left its file
  });
});

describe('claimHostSlot publishes a claim whole', () => {
  test('the granted claim is one complete JSON under its final name · no temp name stays · its pid is the name\'s first field', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const g = claimHostSlot('decompose-sub', deps(root, quiet));
    expect(g.granted).toBe(true);
    const dir = join(root, 'res', 'host-claims', 'msb1', 'decompose-sub');
    const files = readdirSync(dir);
    expect(files.filter(f => f.startsWith('.'))).toEqual([]);
    expect(files).toHaveLength(policy.unmeasuredMax);
    const c = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) as { pid: number; at: number; kind: string };
    expect(c).toEqual({ pid: process.pid, at: T, kind: 'decompose-sub' });
    expect(files[0]!.split('-')[0]).toBe(String(process.pid));
  });
});

describe('a claim directory that cannot be read refuses (fail-closed)', () => {
  test('unreadable kind dir → no grant, the why names it · readable again → granted', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-claims-'));
    const other = join(root, 'res', 'host-claims', 'msb1', 'fleet-batch'); mkdirSync(other, { recursive: true });
    chmodSync(other, 0o000);
    try {
      const g = claimHostSlot('decompose-sub', deps(root, quiet));
      expect(g.granted).toBe(false);
      if (!g.granted) expect(g.why).toContain('host claim door unreadable');
      expect(readdirSync(join(root, 'res', 'host-claims', 'msb1', 'decompose-sub'))).toEqual([]); // its own claim was taken back
    } finally { chmodSync(other, 0o755); }
    expect(claimHostSlot('decompose-sub', deps(root, quiet)).granted).toBe(true);
  });
});
