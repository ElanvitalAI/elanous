// LAND/PRETSC-HOST-MEM-RANK (TSC-HOST-RANK-MEM · 12-08) — the pre-tsc pool drops hosts measured short of tsc RAM before the
// CPU-ranked first pick. Live incident: minim5 (17–21 GB available < tsc 9 GB ⊕ reserve 16 GB) ranked first by idle CPU, every
// pre-tsc lost 120–300 s there before rc=2 no-free-slot / 124 (22 refusals in 3 h). Numbers come from the shipped YAML.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cachedSlotProbe, memFloorGb, orderByTscMemory, parseLandChecksPolicy, slotVerdict } from '../land-checks-remote.js';
import { eligiblePretscOrder, NO_TSC_MEMORY, pretscHostsByMemory } from './live.js';

const slots = parseLandChecksPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-checks-remote.yaml'), 'utf8')).slots!;
const kb = (gb: number) => Math.round(gb * 1048576);
/** SLOT_PROBE answer: MemTotal kB · MemAvailable kB · tsc running · isolation running. */
const answer = (totalGb: number, availGb: number) => `${kb(totalGb)}\n${kb(availGb)}\n0\n0\n`;
type Probe = (host: string) => Promise<{ status: number | null; stdout: string }>;
const world = (rows: Record<string, { status: number | null; stdout: string } | Error>): Probe => async (host) => {
  const r = rows[host]; if (r instanceof Error) throw r; return r ?? { status: 255, stdout: '' };
};

describe('LAND/PRETSC-HOST-MEM-RANK', () => {
  test('the floor is the slot gate\'s own YAML numbers (no second literal)', () => {
    expect(memFloorGb('tsc', slots)).toBe(slots.memGb.tsc + slots.memReserveGb);
    // the slot gate refuses exactly the hosts the ranking now drops
    const floor = memFloorGb('tsc', slots);
    expect(slotVerdict('tsc', answer(64, floor - 1), slots).ok).toBe(false);
    expect(slotVerdict('tsc', answer(64, floor + 1), slots).ok).toBe(true);
  });

  test('a memory-short host ranked first by CPU is not picked · the roomy host behind it is', async () => {
    // capacity ranking (CPU): minim5 first — 20 GB available, below the 25 GB floor
    const pool = await pretscHostsByMemory(['minim5', 'gcp4', 'msb1'], world({
      minim5: { status: 0, stdout: answer(64, 20) },
      gcp4: { status: 0, stdout: answer(125, 80) },
      msb1: { status: 0, stdout: answer(64, 40) },
    }), slots);
    expect(pool.hosts).toEqual(['gcp4', 'msb1']);
    expect(pool.hosts[0]).not.toBe('minim5');
    expect(pool.row).toMatchObject({ event: 'train.pretsc-host-mem', reason: 'tsc memory short', floorGb: memFloorGb('tsc', slots), short: [{ host: 'minim5', availGb: 20 }] });
  });

  test('every host short → old pool (the slot gate\'s wait) · reason «no host with tsc memory» for the ledger', async () => {
    const pool = await pretscHostsByMemory(['minim5', 'mbp'], world({
      minim5: { status: 0, stdout: answer(64, 18) },
      mbp: { status: 0, stdout: answer(32, 12) },
    }), slots);
    expect(pool.hosts).toEqual(['minim5', 'mbp']);
    expect(pool.row?.reason).toBe(NO_TSC_MEMORY);
    expect(NO_TSC_MEMORY).toBe('no host with tsc memory');
    expect(pool.row?.short.map(s => s.host)).toEqual(['minim5', 'mbp']);
  });

  test('edge: a host whose probe fails or is unreadable keeps its ranked place', async () => {
    const pool = await pretscHostsByMemory(['gone', 'garbled', 'thrower', 'minim5', 'gcp4'], world({
      gone: { status: 255, stdout: '' },
      garbled: { status: 0, stdout: 'x y\n' },
      thrower: new Error('spawn failed'),
      minim5: { status: 0, stdout: answer(64, 21) },
      gcp4: { status: 0, stdout: answer(125, 80) },
    }), slots);
    expect(pool.hosts).toEqual(['gone', 'garbled', 'thrower', 'gcp4']);
    expect(pool.row?.short).toEqual([{ host: 'minim5', availGb: 21 }]);
  });

  test('edge: all probes fail → pool unchanged, no ledger row (nothing measured, nothing claimed)', async () => {
    const pool = await pretscHostsByMemory(['a', 'b'], world({}), slots);
    expect(pool).toEqual({ hosts: ['a', 'b'], row: null });
    expect((await orderByTscMemory([], world({}), slots)).ordered).toEqual([]);
  });

  test('no slots policy or empty pool → untouched', async () => {
    expect(await pretscHostsByMemory(['a'], world({ a: { status: 0, stdout: answer(64, 1) } }), null)).toEqual({ hosts: ['a'], row: null });
    expect(await pretscHostsByMemory([], world({}), slots)).toEqual({ hosts: [], row: null });
  });

  test('ELIGIBLE-EMPTY: memory-ranked hosts all ruled out by eligibility → the pre-memory pool (old wait), never an instant empty pool', async () => {
    // msb1 is the only host the ledger lets run; the memory ranking kept mbp ⊕ gcp4 (msb1 short in this scene)
    const pre = ['msb1', 'mbp', 'gcp4'];
    const pool = await pretscHostsByMemory(pre, world({
      msb1: { status: 0, stdout: answer(512, 20) }, mbp: { status: 0, stdout: answer(128, 60) }, gcp4: { status: 0, stdout: answer(125, 80) },
    }), slots);
    expect(pool.hosts).toEqual(['mbp', 'gcp4']);
    const eligible = (h: string) => h === 'msb1';
    expect(eligiblePretscOrder(pool.hosts, pre, eligible)).toEqual({ hosts: ['msb1'], fellBack: true });
    // an eligible memory-ranked host wins over the fallback
    expect(eligiblePretscOrder(pool.hosts, pre, (h) => h !== 'mbp')).toEqual({ hosts: ['gcp4'], fellBack: false });
    // nothing dropped by memory → plain eligibility (old behaviour, including an honest empty)
    expect(eligiblePretscOrder(pre, pre, () => false)).toEqual({ hosts: [], fellBack: false });
    // nothing eligible anywhere → empty, no fallback claimed
    expect(eligiblePretscOrder(['mbp'], pre, () => false)).toEqual({ hosts: [], fellBack: false });
  });

  test('PROBE-LATENCY: one probe per host per probe_cache_sec (shipped YAML) · an unreachable host costs its timeout once per window', async () => {
    expect(slots.probeCacheSec).toBe(60);
    let t = 0; const calls: string[] = [];
    const slow: Probe = async (h) => { calls.push(h); return h === 'dead' ? { status: 124, stdout: '' } : { status: 0, stdout: answer(64, 40) }; };
    const probe = cachedSlotProbe(slow, slots.probeCacheSec!, () => t);
    for (let car = 0; car < 5; car++) await pretscHostsByMemory(['msb1', 'dead'], probe, slots);
    expect(calls).toEqual(['msb1', 'dead']);
    t = 61_000;
    await pretscHostsByMemory(['msb1', 'dead'], probe, slots);
    expect(calls).toEqual(['msb1', 'dead', 'msb1', 'dead']);
  });
});
