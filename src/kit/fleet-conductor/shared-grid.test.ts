import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ConductorDeps, Ledger } from './graph-nodes.js';
import { placeSharedCaptainsOnLedger, releaseSharedCaptainOnLedger } from './shared-grid.js';

function fakeDeps(dir: string, hosts: string[], subs: Record<string, string>): ConductorDeps {
  return {
    dir,
    ledgerFile: `${dir}/ledger.json`,
    runId: 'test-run',
    now: new Date(1_000_000),
    policy: {
      placement: { purpose: 'code', bodyLease: { stopMin: 15 } },
      grid: { seatMin: 15, captainShare: 0.25, allShare: 0.5, residencePlaces: 4 },
      lock: { turnWaitSec: 5 },
    } as unknown as ConductorDeps['policy'],
    ports: {
      hosts: () => hosts,
      market: () => 'local',
      gateway: () => false,
      drain: () => false,
      goingAway: () => false,
      accountPin: (host: string) => {
        const sub = subs[host];
        if (!sub) return { account: null, why: 'no brain', wait: 'no brain' };
        const [payer, account] = sub.split(':');
        return { account: account ?? null, why: 'ok', brain: { route: payer!, payer: payer!, account } };
      },
      batchHost: () => ({ cpus: 8, totalRamMb: 16384, freeRamMb: 12288 }),
      resourceRoom: (_host: string, placed: number) => ({ cap: 8, left: Math.max(0, 8 - placed) }),
      sandbox: () => true,
      hasTools: () => true,
    } as unknown as ConductorDeps['ports'],
  } as unknown as ConductorDeps;
}

describe('shared-grid placement (fleet-conductor)', () => {
  test('places three captains on three distinct servers with three distinct subscriptions and releases on stop', () => {
    const dir = mkdtempSync(joinTmp('shared-grid-'));
    try {
      const ledger: Ledger = { batches: {}, lent: {} } as unknown as Ledger;
      const deps = fakeDeps(dir, ['srv-a', 'srv-b', 'srv-c', 'srv-d'], {
        'srv-a': 'claude:acct-1',
        'srv-b': 'claude:acct-1', // same subscription as srv-a; pass 1 should skip in favor of diverse subs
        'srv-c': 'codex:acct-2',
        'srv-d': 'gemini:acct-3',
      });
      const res = placeSharedCaptainsOnLedger(deps, ledger, {
        jobId: 'job-1',
        count: 3,
        minSubscriptions: 3,
        until: 1_000_000 + 600_000,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.placements.length).toBe(3);
      expect(new Set(res.placements.map(p => p.host)).size).toBe(3);
      expect(new Set(res.placements.map(p => p.subscription)).size).toBe(3);
      expect(res.placements.map(p => p.subscription).sort()).toEqual(['claude:acct-1', 'codex:acct-2', 'gemini:acct-3']);

      // Releasing one stopped captain frees its seat on the ledger.
      const released = releaseSharedCaptainOnLedger(deps, ledger, res.placements[1]!.captain, {
        seat: res.placements[1]!.seat,
        epoch: res.placements[1]!.epoch,
      });
      expect(released).toBe(1);
      expect(Object.keys(ledger.lent ?? {}).length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('fails closed when fewer than 3 distinct subscriptions are available', () => {
    const dir = mkdtempSync(joinTmp('shared-grid-fail-'));
    try {
      const ledger: Ledger = { batches: {}, lent: {} } as unknown as Ledger;
      const deps = fakeDeps(dir, ['srv-a', 'srv-b', 'srv-c'], {
        'srv-a': 'claude:acct-1',
        'srv-b': 'claude:acct-1',
        'srv-c': 'codex:acct-2',
      });
      const res = placeSharedCaptainsOnLedger(deps, ledger, {
        jobId: 'job-2',
        count: 3,
        minSubscriptions: 3,
        until: 1_000_000 + 600_000,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toContain('distinct subscriptions');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function joinTmp(prefix: string): string {
  return `${tmpdir()}/${prefix}`;
}
