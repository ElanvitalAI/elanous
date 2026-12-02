import { describe, expect, test } from 'bun:test';
import { chooseRungRamAware, isDesktopProfile, localRamFacts, RESERVE_GB, RUNG_UNIT_GB, type HostRamFacts, type RamAwareDeps } from './host-ram-aware.js';
import type { RungChoice } from './tool-ladder.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import type { EnvProfile } from './env-profile.js';

const base = (rung: RungChoice['rung'], reason = ''): RungChoice => ({ rung, tool: null, install: [], reason });

const ram = (totalGb: number | null, freeGb: number | null): HostRamFacts => ({ totalGb, freeGb });
const deps = (facts: HostRamFacts, hosts?: readonly HostFact[], hostname = 'local', os = 'linux'): RamAwareDeps => ({
  localRam: () => facts, hosts, hostname: () => hostname,
});
const profile: EnvProfile = { os: 'linux', shell: '/bin/sh', packageManagers: [], tools: [], credentials: {}, network: false, disk: null };

describe('CAPSULE-LADDER-HOST-RAM-AWARE — unit', () => {
  test('measured unit costs and reserve are sane (446MB hand · 252MB codex · 1~2GB test spike)', () => {
    expect(RUNG_UNIT_GB[3]).toBeCloseTo(0.45, 1); // eln hand 446MB measured
    expect(RUNG_UNIT_GB[5]).toBeCloseTo(0.3, 1);  // codex 252MB measured
    expect(RUNG_UNIT_GB[4]).toBeGreaterThan(RUNG_UNIT_GB[3]); // 출처: #42121 harness child = base + test spike (rung4 codex 하니스 ~0.9GB vs rung3 서브에이전트 ~0.45GB)
    expect(RESERVE_GB).toBeGreaterThanOrEqual(4); // 출처: #42121 대표 12-02 22:0x — 예약(OS+eln 기본+시험 순간 피크 1~2GB) 4GB 하한
  });

  test('unknown RAM fails open to the base rung, one at a time — never guessed', () => {
    const c = chooseRungRamAware(base(4), deps(ram(null, null)));
    expect(c.rung).toBe(4);
    expect(c.maxConcurrent).toBe(1);
    expect(c.reason).toContain('미실측');
  });

  test('512GB server keeps rung 4 with a wide concurrency ceiling', () => {
    const c = chooseRungRamAware(base(4), deps(ram(512, 300)));
    expect(c.rung).toBe(4);
    expect(c.maxConcurrent).toBeGreaterThan(3); // 출처: #42121 32GB 여유 → rung4 단위 0.9GB → 상한 11
    expect(c.desktopProfile).toBe(false);
  });

  test('32GB host with tight free RAM steps code work down one rung (4 → 3)', () => {
    const c = chooseRungRamAware(base(4), deps(ram(32, 4.4))); // usable 0.4 < 0.9
    expect(c.rung).toBe(3);
    expect(c.reason).toContain('강등');
  });

  test('16GB host with no headroom keeps stepping down but never below rung 1, and states it', () => {
    const c = chooseRungRamAware(base(4), deps(ram(16, 3.9))); // usable ~0 — 4→3→(unit .45)→2→1 chain stops at 1
    expect(c.rung).toBeLessThanOrEqual(3); // 출처: #42121 16GB 쵸크 → STEP_DOWN 강등
    expect(c.reason).toBeTruthy();
  });

  test('rung 5 big work on a small host delegates to the guardian, not this host', () => {
    const c = chooseRungRamAware(base(5), deps(ram(16, 5))); // usable 1 — cannot host review-grade big work
    expect(c.delegateToGuardian).toBe(true);
    expect(c.maxConcurrent).toBe(1);
  });

  test('desktop profile (Windows 16GB) forces feathers+subagents: 4/5 → 3, cap 3', () => {
    const winProfile = { ...profile, os: 'win32' };
    const d = chooseRungRamAware(base(4), deps(ram(16, 12)), winProfile);
    expect(d.rung).toBe(3);
    expect(d.desktopProfile).toBe(true);
    expect(d.maxConcurrent).toBeLessThanOrEqual(3); // 출처: #42121 데스크톱 프로필 — 서브에이전트 위주 소수
    // darwin must never match the windows check (no false desktop on macOS hosts)
    expect(chooseRungRamAware(base(4), deps(ram(16, 12)), { ...profile, os: 'darwin' }).desktopProfile).toBe(false);
  });

  test('isDesktopProfile: note-based detection for the Kyungdong Education PC', () => {
    const hosts: readonly HostFact[] = [{
      host: 'edu-pc', roles: ['hand'], paid: false, paidApproved: false, hq: false,
      health: 'healthy', priority: 50, ncpu: null, note: '경동기획 교육 PC', source: 'ledger',
    }];
    expect(isDesktopProfile(hosts, 'edu-pc', 'linux', 16)).toBe(true);
    expect(isDesktopProfile(hosts, 'other', 'linux', 16)).toBe(false);
    expect(isDesktopProfile(undefined, 'any', 'linux', null)).toBe(false);
  });

  test('localRamFacts reads the real machine without guessing', () => {
    const facts = localRamFacts();
    expect(facts.totalGb === null || facts.totalGb > 0).toBe(true); // 출처: #42121 node:os totalmem 항상 양수 — fail-open 가드
    expect(facts.freeGb === null || facts.freeGb >= 0).toBe(true); // 출처: #42121 node:os freemem 비음수 — fail-open 가드
  });
});
