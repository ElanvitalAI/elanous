// LAND/PRETSC-BUSY-HOST-LAST (P0 · 12-13 16:2x KST) — a CPU-busy host rides last in the land check pool instead of being dropped.
// Live (train.jsonl 06:40Z · land ledger 07:13Z/07:19Z · #45932): msb1 (32 cores · 512 GB · 325 GB available · top 36–58 % idle)
// read load1 27–29 (macOS load counts disk-bound work) → «free cores 3 < 4» dropped it; the pool was three spot workers (two 16 GB =
// tsc cap 0 · one 32 GB at 24.5 GB available < floor 25) → pre-tsc «no host with tsc memory» · single-PR land «no-reachable-host».
// Facts below = `eln world facts` rows of that hour · floor/policy = the shipped YAML (no second literal).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatRanking, liveCapacityRanking, parseCapacityPolicy, rankHostsByCapacity, type CapacitySource } from '../land-check-hosts.js';
import { parseLandChecksPolicy } from '../land-checks-remote.js';
import { pretscHostsByMemory } from './live.js';

const yaml = readFileSync(join(import.meta.dir, '../../../graphs/policies/land-checks-remote.yaml'), 'utf8');
const slots = parseLandChecksPolicy(yaml).slots!;
const pol = parseCapacityPolicy(yaml);
const NOW = Date.parse('2026-12-13T07:19:00Z');
const at = '2026-12-13T07:16:40Z';
const kb = (gb: number) => Math.round(gb * 1048576);
const answer = (totalGb: number, availGb: number) => `${kb(totalGb)}\n${kb(availGb)}\n0\n0\n`;
const facts = [
  { host: 'msb1', ncpu: 32, load1: 29.17, loadAt: at, memAvailGb: 322, health: 'healthy' },
  { host: 'minim5', ncpu: 18, load1: 16.19, loadAt: at, memAvailGb: 17, health: 'healthy' },
  { host: 'spot-a', ncpu: 8, load1: 0.99, loadAt: at, memAvailGb: 13, health: 'healthy' },
  { host: 'spot-b', ncpu: 8, load1: 5.31, loadAt: at, memAvailGb: 20, health: 'healthy' },
  { host: 'minih', ncpu: 14, load1: 27, loadAt: at, memAvailGb: 28, health: 'reserved' },
  { host: 'hq', ncpu: 18, load1: 1, loadAt: at, memAvailGb: 110, health: 'healthy', hq: true },
  { host: 'starved', ncpu: 16, load1: 30, loadAt: at, memAvailGb: 4, health: 'healthy' },   // CPU-busy AND below min_mem_avail_gb
  { host: 'notsc', ncpu: 64, load1: 1, loadAt: at, memAvailGb: 200, health: 'healthy' },    // not routable for tsc (no gate role)
];
/** The resource-facts boundary · hostsFor('tsc') = every host but `notsc` (the routable list the guardian ledger gives). */
const source: CapacitySource = {
  resourceFacts: () => ({ hosts: facts }),
  hostsFor: () => facts.filter(f => f.host !== 'notsc').map(f => f.host),
};
const live = () => liveCapacityRanking(NOW, source, pol);

describe('LAND/PRETSC-BUSY-HOST-LAST', () => {
  test('before: the CPU rule alone drops msb1 (the 12-13 pool had no host with tsc RAM)', () => {
    const r = rankHostsByCapacity(facts, pol, NOW);
    expect(r.ordered).not.toContain('msb1');
    expect(r.skipped.find(s => s.host === 'msb1')?.why).toMatch(/^(free cores|load\/cpu) /);
  });

  test('after: CPU-busy hosts ride last · HQ and reserved stay out · the reason stays visible', () => {
    const r = live();
    expect(r.ordered).toEqual(['spot-a', 'spot-b', 'minim5', 'msb1']);   // room first (spot-a) · CPU-busy after, lowest load/cpu first (0.66 · 0.90 · 0.91)
    for (const out of ['hq', 'minih', 'starved', 'notsc']) expect(r.ordered).not.toContain(out);   // HQ · reserved · RAM-short · not routable
    expect(formatRanking(r)).toContain('busy-last');
  });

  test('scene: the pre-tsc RAM ranking then picks msb1 — the only host with a tsc slot', async () => {
    const pool = live().ordered;   // the real liveCapacityRanking → the real pretscHostsByMemory
    const probe = async (host: string) => ({ status: 0, stdout: ({ msb1: answer(512, 325), minim5: answer(64, 17.7), 'spot-a': answer(15.3, 0.5), 'spot-b': answer(30.7, 24.5) } as Record<string, string>)[host] ?? '' });
    const r = await pretscHostsByMemory(pool, probe, slots);
    expect(r.hosts).toEqual(['msb1']);
    expect(r.row?.reason).toBe('tsc memory short');   // not «no host with tsc memory»
  });

  test('all busy → the never-empty fallback is untouched', () => {
    const busy = [{ host: 'x', ncpu: 8, load1: 30, loadAt: at, health: 'healthy' }, { host: 'y', ncpu: 8, load1: 30, loadAt: at, health: 'healthy' }];
    const r = liveCapacityRanking(NOW, { resourceFacts: () => ({ hosts: busy }), hostsFor: () => ['x', 'y'] }, pol);
    expect(r.ordered).toEqual(['x', 'y']);
    expect(r.skipped.at(-1)?.why).toBe('all-busy: ledger order');
  });
});
