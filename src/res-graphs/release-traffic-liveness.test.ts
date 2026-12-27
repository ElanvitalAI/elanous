import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HOSTS } from '../kit/resource-facts/defaults.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import {
  assessHostLiveness,
  rankLocalFallbackHosts,
  readAudit,
  trafficHostsOf,
  trafficTick,
} from './release-traffic.js';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('RELEASE-TRAFFIC-HOST-LIVENESS · guardian host liveness + local-first fallback', () => {
  const [localFirst, localSecond, localThird] = ['local-a', 'local-b', 'local-c'];
  const absorbHost = DEFAULT_HOSTS.find((h) => h.paid)!.host;
  // HOSTS-FROM-REGISTRY-TAGS: the pair the registry would tag role:release-host / role:release-absorb.
  const trafficHosts = trafficHostsOf(localFirst!, absorbHost);
  // CLOUD-HQ-FORMAL: no default host is the HQ any more — the test declares its own HQ row.
  const hqHost = DEFAULT_HOSTS.find((h) => h.hq)?.host ?? 'hq-under-test';

  test('assessHostLiveness marks offline/unhealthy/reserved/unapproved hosts dead and recovers healthy approved hosts', () => {
    const now = new Date('2026-12-01T14:00:00Z');
    const offlineFacts = resolveFacts({
      now,
      actors: null,
      ledger: null,
      policy: {
        retryHosts: ['local-a', 'local-b', 'local-c'],
        hosts: {
          [absorbHost]: { health: 'unhealthy', note: 'tailscale offline 2d', paid: true, paidApproved: true, roles: ['gate'] },
        },
      },
    });
    expect(assessHostLiveness(absorbHost, offlineFacts, () => true)).toMatchObject({ live: false });

    const unapprovedFacts = resolveFacts({
      now,
      actors: null,
      ledger: null,
      policy: {
        retryHosts: ['local-a', 'local-b', 'local-c'],
        hosts: {
          [absorbHost]: { health: 'healthy', paid: true, paidApproved: false, roles: ['gate'] },
        },
      },
    });
    expect(assessHostLiveness(absorbHost, unapprovedFacts, () => true)).toMatchObject({ live: false });

    const healthyFacts = resolveFacts({
      now,
      actors: null,
      ledger: null,
      policy: {
        retryHosts: ['local-a', 'local-b', 'local-c'],
        hosts: {
          [absorbHost]: { health: 'healthy', paid: true, paidApproved: true, roles: ['gate'] },
        },
      },
    });
    expect(assessHostLiveness(absorbHost, healthyFacts, () => true)).toMatchObject({ live: true });
    expect(assessHostLiveness(absorbHost, healthyFacts, () => false)).toMatchObject({ live: false });
  });

  test('rankLocalFallbackHosts preserves retryHosts local-first order and excludes HQ, paid, unhealthy, and unreachable hosts', () => {
    const now = new Date('2026-12-01T14:00:00Z');
    const facts = resolveFacts({
      now,
      actors: null,
      ledger: null,
      policy: {
        retryHosts: ['local-a', hqHost, absorbHost, 'local-b', 'local-dead', 'local-c'],
        hosts: {
          'local-dead': { health: 'unhealthy', roles: ['gate'] },
          [localFirst!]: { health: 'healthy', roles: ['test', 'gate'] },
          [localSecond!]: { health: 'healthy', roles: ['test', 'gate'] },
          [localThird!]: { health: 'healthy', roles: ['gate'] },
          [hqHost]: { health: 'healthy', hq: true, roles: ['gate'] },
          [absorbHost]: { health: 'healthy', paid: true, paidApproved: true, roles: ['gate'] },
        },
      },
    });
    const order = rankLocalFallbackHosts(facts, () => true);
    expect(order).toEqual(['local-a', 'local-b', 'local-c']);
    expect(order).not.toContain(hqHost);
    expect(order).not.toContain(absorbHost);

    // When localSecond is unreachable, localThird moves right after localFirst
    const orderSecondDown = rankLocalFallbackHosts(facts, (h) => h !== localSecond);
    expect(orderSecondDown).toEqual(['local-a', 'local-c']);
  });

  test('reserve sets offline paid absorb host to 0, routes to local fallback, and re-admits on recovery', () => {
    const root = makeTempDir('rt-liveness-unit-');
    try {
      const now = new Date('2026-12-01T15:00:00Z');
      const slots: Record<string, number> = {
        [localFirst!]: 5,
        [localSecond!]: 2,
        [localThird!]: 2,
        [absorbHost]: 5,
      };
      let offline = true;
      const tick = () => trafficTick({
        hosts: () => trafficHosts,
        root,
        live: true,
        now: () => now,
        facts: () => ({
          'release.version': '0.4.5',
          'release.cutAt': '2026-12-01T16:00:00Z',
          'release.publishAt': '2026-12-01T18:00:00Z',
          'release.rehearsalAt': '2026-12-01T15:05:00Z',
          'release.published': false,
          [`res.lease.${absorbHost}.live`]: !offline,
        }),
        hostFacts: () => resolveFacts({
          now,
          actors: null,
          ledger: null,
          policy: {
            retryHosts: ['local-a', 'local-b', 'local-c'],
            hosts: {
              [localFirst!]: { health: 'healthy', roles: ['test', 'gate'] },
              [localSecond!]: { health: 'healthy', roles: ['test', 'gate'] },
              [localThird!]: { health: 'healthy', roles: ['gate'] },
              [absorbHost]: {
                health: offline ? 'unhealthy' : 'healthy',
                paid: true,
                paidApproved: !offline,
                roles: ['test', 'gate', 'burst'],
                ...(offline ? { note: 'tailscale offline 2d' } : {}),
              },
            },
          },
        }),
        getSlots: (h) => slots[h] ?? null,
        setSlots: (h, n) => { slots[h] = n; return true; },
        hostUp: (h) => (h === absorbHost ? !offline : true),
        hostLoad: () => 0,
        requestCapacity: () => 'ok: local fallback',
        updateAll: () => true,
        card: () => {},
        owner: () => 'OP',
      });

      const r1 = tick();
      expect(r1.outcome).toBe('ok');
      expect(slots[absorbHost]).toBe(0);
      expect(slots[localFirst!]).toBe(5);
      expect(slots[localSecond!]).toBe(5);
      expect(r1.fallbackHost).toBe(localSecond);
      expect(r1.offlineHosts).toEqual([absorbHost]);

      offline = false;
      const r2 = tick();
      expect(r2.outcome).toBe('ok');
      expect(slots[absorbHost]).toBe(5);
      expect(slots[localSecond!]).toBe(2);
      expect(r2.fallbackHost).toBeNull();
      expect(r2.offlineHosts).toEqual([]);
      expect(readAudit(root).some((row) => row.offline === true && row.host === absorbHost)).toBe(true);
      expect(readAudit(root).some((row) => row.recovered === true && row.host === absorbHost)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('RELEASE-TRAFFIC-HOST-LIVENESS · SIM-WORLD guardian & alloc-budget (seeds 1..5 · both)', () => {
  test('guardian/GRD-TRAFFIC-HOST-LIVENESS passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-grd-traffic-liveness-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'guardian',
          only: 'GRD-TRAFFIC-HOST-LIVENESS',
          engine: 'both',
          seed,
          stateRoot,
          runId: `grd-traffic-liveness-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['GRD-TRAFFIC-HOST-LIVENESS', 'legacy', 'pass'],
          ['GRD-TRAFFIC-HOST-LIVENESS', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('guardian:release-traffic-host-liveness');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.

  test('alloc-budget/ALLOC-TRAFFIC-HOST-LIVENESS passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-alloc-traffic-liveness-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'alloc-budget',
          only: 'ALLOC-TRAFFIC-HOST-LIVENESS',
          engine: 'both',
          seed,
          stateRoot,
          runId: `alloc-traffic-liveness-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['ALLOC-TRAFFIC-HOST-LIVENESS', 'legacy', 'pass'],
          ['ALLOC-TRAFFIC-HOST-LIVENESS', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('alloc-budget:release-traffic-host-liveness');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
});
