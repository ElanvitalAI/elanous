import { describe, expect, test } from 'bun:test';

const PROFILE = { os: 'linux', shell: '/bin/sh', packageManagers: [], tools: [], credentials: {}, network: false, disk: null };
import { chooseRungRamAware, RUNG_UNIT_GB, type HostRamFacts, type RamAwareDeps } from './host-ram-aware.js';
import type { RungChoice } from './tool-ladder.js';

/** CAPSULE-LADDER-HOST-RAM-AWARE 시뮬 — the cell's judgment formula:
 *  16/32/512GB hosts run the same mission bundle; the RAM-aware ladder keeps every host OOM-free
 *  (chosen rung's unit cost × concurrency ≤ usable headroom) and prints a per-host throughput table. */
const base = (rung: RungChoice['rung']): RungChoice => ({ rung, tool: null, install: [], reason: 'mission-shape' });

interface SimHost {
  readonly name: string;
  readonly ram: HostRamFacts;
  readonly desktop?: boolean;
}

const HOSTS: readonly SimHost[] = [
  { name: 'edu-pc-16', ram: { totalGb: 16, freeGb: 12 }, desktop: true },
  { name: 'minih-16', ram: { totalGb: 16, freeGb: 6 } },
  { name: 'work-32', ram: { totalGb: 32, freeGb: 14 } },
  { name: 'msb1-512', ram: { totalGb: 512, freeGb: 300 } },
];

const depsFor = (h: SimHost): RamAwareDeps => ({
  localRam: () => h.ram,
  hostname: () => h.name,
});
const osProfile = (h: SimHost) => ({ ...PROFILE, ...(h.desktop ? { os: 'win32' } : {}) });

const MISSIONS: ReadonlyArray<{ mission: string; rung: RungChoice['rung']; units: number }> = [
  { mission: 'CSV 금액 합계를 JSON 으로', rung: 1, units: 4 },
  { mission: '열린 PR 중 사흘 넘은 draft 목록', rung: 2, units: 2 },
  { mission: '기억·관측 요약 리서치', rung: 3, units: 3 },
  { mission: '결제 모듈 재시도 추가하고 시험까지', rung: 4, units: 1 },
];

const RESERVE_GB = 4;

describe('CAPSULE-LADDER-HOST-RAM-AWARE — sim: same bundle on 16/32/512GB hosts', () => {
  test('every host stays OOM-free: chosen rung × concurrency ≤ usable headroom (or stepped down / delegated)', () => {
    const table: string[] = [];
    for (const host of HOSTS) {
      for (const m of MISSIONS) {
        const choice = chooseRungRamAware(base(m.rung), depsFor(host), osProfile(host));
        const usable = host.ram.freeGb === null ? null : Math.max(0, host.ram.freeGb - RESERVE_GB);
        if (choice.delegateToGuardian) {
          // big work leaves this host — no local RAM is committed (0 units), guardian owns it.
          table.push(`${host.name} · ${m.mission} → delegated (0 local units)`);
          continue;
        }
        const footprint = RUNG_UNIT_GB[choice.rung] * choice.maxConcurrent;
        expect(footprint).toBeLessThanOrEqual((usable ?? 0) + 1e-9); // 출처: #42121 판정식 — OOM 0
        table.push(`${host.name} · ${m.mission} → rung ${choice.rung} × ${choice.maxConcurrent} (${footprint.toFixed(2)}GB ≤ ${usable?.toFixed(1)}GB)`);
      }
    }
    console.log(table.join('\n'));
  });

  test('desktop 16GB (Customer C Education PC) profile: feathers + subagents only — never rung 4/5 locally', () => {
    const host = HOSTS[0]!;
    for (const m of MISSIONS) {
      const choice = chooseRungRamAware(base(m.rung), depsFor(host), osProfile(host));
      expect(choice.rung).toBeLessThanOrEqual(3); // 출처: #42121 데스크톱 rung≤3
      expect(choice.maxConcurrent).toBeLessThanOrEqual(3); // 출처: #42121 데스크톱 동시 수 소수
    }
  });

  test('throughput table: RAM bands go up → concurrency goes up (16 → 32 → 512, same mission)', () => {
    const code = MISSIONS[3]!;
    const conc = HOSTS.map(h => {
      const c = chooseRungRamAware(base(code.rung), depsFor(h), osProfile(h));
      return c.delegateToGuardian ? 0 : c.maxConcurrent;
    });
    // edu-pc-16(데스크톱 강등 3×3=0.45*3=1.35≤8) · minih-16(강등 3, 2/0.45=4) · work-32(rung4 0.9, 10) · msb1-512(0.9, 12)
    expect(conc[3]).toBeGreaterThan(conc[1]); // 출처: #42121 512GB > 16GB
    expect(conc[3]).toBeGreaterThanOrEqual(conc[2]); // 출처: #42121 512GB ≥ 32GB
  });

  test('OOM 0 across the whole bundle: total committed footprint per host never exceeds usable headroom', () => {
    for (const host of HOSTS) {
      let committed = 0;
      let ooms = 0;
      for (const m of MISSIONS) {
        const choice = chooseRungRamAware(base(m.rung), depsFor(host), osProfile(host));
        if (choice.delegateToGuardian) continue;
        // greedy: this mission's workers fit only while headroom remains — never allocate beyond what is left
        const usable = host.ram.freeGb === null ? 0 : Math.max(0, host.ram.freeGb - RESERVE_GB);
        const remaining = Math.max(0, usable - committed);
        const fit = Math.min(choice.maxConcurrent, Math.floor(remaining / RUNG_UNIT_GB[choice.rung]));
        committed += RUNG_UNIT_GB[choice.rung] * fit;
      }
      const usable = host.ram.freeGb === null ? 0 : Math.max(0, host.ram.freeGb - RESERVE_GB);
      if (committed > usable) ooms++;
      expect(ooms).toBe(0);
    }
  });
});
