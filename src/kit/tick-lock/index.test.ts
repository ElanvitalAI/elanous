// PLATFORM-KITS-CONSOLIDATE (0.4.2 P0):
// Verifies:
//   1. All 17 enumerated common capabilities are mapped in `graphs/policies/platform-kits-map.yaml` with real repo
//      paths, duplication*impact ranking, rank #1 extraction (`tick-lock`), and explicit follow-up owner/done_when
//      for every unmigrated consumer/kit (never claiming full 17-kit cutover).
//   2. Parity between `src/kit/tick-lock/index.ts` and delegating `src/judge-butler/tick-lock.ts`.
//   3. All 4 mandatory failure paths:
//      - Failure path 1: read/write failure injection (unwritable dir throws; corrupt/unreadable lock reclaimed)
//      - Failure path 2: concurrent call injection (Promise.all -> exactly 1 winner, rest held)
//      - Failure path 3: crash/restart takeover (dead PID or stale age reclaimed; late release never unlinks new holder)
//      - Failure path 4: empty/oversized input (empty home throws fail-closed; oversized >64KB corrupt lock reclaimed)
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireTickLock as butlerAcquireTickLock, TICK_LOCK_STALE_MS as BUTLER_STALE_MS } from '../../judge-butler/tick-lock.js';
import { acquireTickLock, loadPlatformKitsMap, TICK_LOCK_STALE_MS } from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const roots: string[] = [];
const mkRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-tick-lock-'));
  roots.push(dir);
  return dir;
};
const canDenyWrite = typeof process.getuid !== 'function' || process.getuid() !== 0;

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('PLATFORM-KITS-CONSOLIDATE — 17-capability map & rank #1 tick-lock extraction', () => {
  test('platform-kits-map.yaml covers all 17 capabilities with existing paths, descending priority, and follow-up boundaries', () => {
    const doc = loadPlatformKitsMap(REPO);
    expect(doc.schema).toBe('platform-kits-map/1');
    expect(doc.capabilities).toHaveLength(17);

    const expectedIds = [
      'tick-lock', 'heartbeat', 'demote-switch', 'memory', 'llm-routing',
      'receipts', 'mail-route', 'lease-line', 'cell-link', 'policy-defaults',
      'host-select', 'orphan-reap', 'audit', 'voice', 'kpi', 'knowhow', 'git-smart-merge',
    ];
    expect(doc.capabilities.map((c) => c.id)).toEqual(expectedIds);

    let prevPriority = Number.POSITIVE_INFINITY;
    for (let i = 0; i < doc.capabilities.length; i++) {
      const cap = doc.capabilities[i]!;
      expect(cap.rank).toBe(i + 1);
      expect(cap.priorityScore).toBe(cap.duplicationScore * cap.incidentImpact);
      expect(cap.priorityScore <= prevPriority).toBe(true);
      prevPriority = cap.priorityScore;

      // Every declared canonical kit, implementation, and consumer path must exist in this repo.
      expect(existsSync(join(REPO, cap.canonicalKit))).toBe(true);
      for (const p of [...cap.implementations, ...cap.consumers, ...cap.migratedConsumers, ...cap.unmigratedConsumers]) {
        expect(existsSync(join(REPO, p))).toBe(true);
      }
      // Every item carries an explicit follow-up owner and done_when.
      expect(cap.followupOwner.length).not.toBe(0);
      expect(cap.followupDoneWhen.length).not.toBe(0);
    }

    // Rank #1 is tick-lock extracted in this PR; remaining items are honestly not claimed complete.
    expect(doc.capabilities[0]?.id).toBe('tick-lock');
    expect(doc.capabilities[0]?.status).toBe('extracted-this-pr');
    expect(doc.capabilities.filter((c) => c.status === 'extracted-this-pr')).toHaveLength(1);
    expect(TICK_LOCK_STALE_MS).toBe(BUTLER_STALE_MS);
  });

  test('failure path 1: read/write failure parity (unwritable dir throws; unreadable/corrupt lock reclaimed)', () => {
    const root = mkRoot();
    const now = new Date('2026-12-01T00:00:00.000Z');

    // Corrupt JSON payload is treated as torn/stale and reclaimed identically by kit and butler wrapper.
    const corruptA = join(root, 'corrupt-kit');
    const corruptB = join(root, 'corrupt-butler');
    const dirA = mkdtempSync(join(root, 'a-'));
    const dirB = mkdtempSync(join(root, 'b-'));
    void corruptA;
    void corruptB;
    writeFileSync(join(dirA, 'tick.lock'), '{broken', 'utf8');
    writeFileSync(join(dirB, 'tick.lock'), '{broken', 'utf8');
    const resA = acquireTickLock(dirA, now, { pid: 101, isAlive: () => true });
    const resB = butlerAcquireTickLock(dirB, now, { pid: 101, isAlive: () => true });
    expect(resA.held).toBe(false);
    expect(resB.held).toBe(false);
    if (!resA.held) resA.release();
    if (!resB.held) resB.release();

    if (canDenyWrite) {
      const roA = mkdtempSync(join(root, 'ro-a-'));
      const roB = mkdtempSync(join(root, 'ro-b-'));
      chmodSync(roA, 0o555);
      chmodSync(roB, 0o555);
      try {
        expect(() => acquireTickLock(roA, now, { pid: 101, isAlive: () => true })).toThrow();
        expect(() => butlerAcquireTickLock(roB, now, { pid: 101, isAlive: () => true })).toThrow();
      } finally {
        chmodSync(roA, 0o755);
        chmodSync(roB, 0o755);
      }
    }
  });

  test('failure path 2: concurrent acquisition grants exactly 1 winner and holds all contenders', async () => {
    const dir = mkRoot();
    const now = new Date('2026-12-01T00:00:00.000Z');
    const pids = [501, 502, 503, 504, 505];
    const results = await Promise.all(
      pids.map((pid) => Promise.resolve().then(() => acquireTickLock(dir, now, { pid, isAlive: () => true }))),
    );
    const winners = results.filter((r) => !r.held);
    const losers = results.filter((r) => r.held);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(pids.length - 1);
    for (const w of winners) {
      if (!w.held) w.release();
    }
    expect(existsSync(join(dir, 'tick.lock'))).toBe(false);
  });

  test('failure path 3: crash/restart takeover reclaims dead or stale lock and blocks late stale release', () => {
    const dir = mkRoot();
    const t0 = new Date('2026-12-01T00:00:00.000Z');
    const first = acquireTickLock(dir, t0, { pid: 701, isAlive: () => true });
    expect(first.held).toBe(false);

    // Process 701 crashes (isAlive returns false) -> post-restart PID 702 cleanly reclaims.
    const second = acquireTickLock(dir, new Date(t0.getTime() + 1_000), { pid: 702, isAlive: (p) => p === 702 });
    expect(second.held).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'tick.lock'), 'utf8')).pid).toBe(702);

    // Late release from old handle 701 must NOT remove PID 702's active lock.
    if (!first.held) first.release();
    expect(existsSync(join(dir, 'tick.lock'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'tick.lock'), 'utf8')).pid).toBe(702);

    // Stale age (> TICK_LOCK_STALE_MS) -> PID 703 reclaims even if old PID still reports alive.
    const third = acquireTickLock(dir, new Date(t0.getTime() + TICK_LOCK_STALE_MS + 2_000), { pid: 703, isAlive: () => true });
    expect(third.held).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'tick.lock'), 'utf8')).pid).toBe(703);
    if (!third.held) third.release();
  });

  test('failure path 4: empty home throws fail-closed and oversized corrupt lock file is reclaimed cleanly', () => {
    expect(() => acquireTickLock('', new Date())).toThrow();
    expect(() => acquireTickLock('   ', new Date())).toThrow();

    const dir = mkRoot();
    const oversized = 'X'.repeat(80_000);
    writeFileSync(join(dir, 'tick.lock'), oversized, 'utf8');
    const res = acquireTickLock(dir, new Date('2026-12-01T00:00:00.000Z'), { pid: 801, isAlive: () => true });
    expect(res.held).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'tick.lock'), 'utf8')).pid).toBe(801);
    if (!res.held) res.release();
  });
});
