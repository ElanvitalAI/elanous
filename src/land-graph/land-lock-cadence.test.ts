import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from './land-graph.js';

describe('long-running land tick lock', () => {
  test('never steals a live holder even when the lock is older than an hour', () => {
    const root = mkdtempSync(join(tmpdir(), 'land-lock-cadence-'));
    const home = join(root, 'land-graph'); mkdirSync(home);
    const lock = join(home, 'tick.lock'); writeFileSync(lock, '1234');
    const old = new Date(Date.now() - 61 * 60_000); utimesSync(lock, old, old);
    expect(acquireLock(root, Date.now(), pid => pid === 1234)).toBeNull();
    expect(readFileSync(lock, 'utf8')).toBe('1234');
  });
  test('still reclaims dead and old unreadable holders', () => {
    for (const raw of ['1234', 'invalid']) {
      const root = mkdtempSync(join(tmpdir(), 'land-lock-cadence-'));
      const home = join(root, 'land-graph'); mkdirSync(home);
      const lock = join(home, 'tick.lock'); writeFileSync(lock, raw);
      const old = new Date(Date.now() - 61 * 60_000); utimesSync(lock, old, old);
      const release = acquireLock(root, Date.now(), () => false);
      expect(release).not.toBeNull(); release?.();
    }
  });
});
