// BODY-LEASE: the two halves meet in one folder — the real shell lines HQ sends, the real file the body watches.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leaseReply, leaseScript } from '../kit/fleet-conductor/body-lease.js';
import { LEASE_FILE, LEASE_LOST, leaseLostNow, watchLease } from './body-lease.js';

test('HQ renews a body, hears that its build obeys, and the body stops once the renewals end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-lease-'));
  try {
    const work = join(root, 'b1'); mkdirSync(work);
    const renew = () => leaseReply(spawnSync('bash', ['-c', leaseScript([{ id: 'b1', work }, { id: 'gone', work: join(root, 'none') }], '30 2026-12-22T00:00:00.000Z')], { encoding: 'utf8' }).stdout);
    expect([...renew()]).toEqual([['b1', false]]);   // no reader yet, and a missing folder is not reached
    const lost: string[] = [];
    const stop = watchLease(work, why => lost.push(why), 10);
    try {
      expect([...renew()]).toEqual([['b1', true]]);
      await Bun.sleep(40);
      expect([lost.length, leaseLostNow()]).toEqual([0, null]);
      const old = new Date(Date.now() - 31 * 60_000); utimesSync(join(work, LEASE_FILE), old, old);
      expect(leaseLostNow()).toContain(LEASE_LOST);   // asked right before a PR
      await Bun.sleep(40);
      expect(lost.length).toBe(1);
    } finally { stop(); }
    expect(leaseLostNow()).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
