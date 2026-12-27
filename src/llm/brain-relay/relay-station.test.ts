import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayStation } from './relay-station.js';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

function makeBody(bundle = 'safe') {
  return {
    capsule: 'spot-relay-1',
    goal: 'G1',
    batch: 'batch-1',
    base: BASE,
    head: HEAD,
    bundleBase64: Buffer.from(bundle).toString('base64'),
  };
}

describe('createRelayStation', () => {
  test('stores one bundle for concurrent and repeated submissions of the same commit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-station-test-'));
    try {
      const station = createRelayStation({
        stationRoot: root,
        currentBatch: () => 'batch-1',
        leasedGoal: (_peer, capsule) => capsule === 'spot-relay-1' ? 'G1' : null,
        isBaseOnMain: (base) => base === BASE,
      });
      const body = makeBody('safe');
      const [first, second] = await Promise.all([
        station('peer-a', body, new AbortController().signal),
        station('peer-a', body, new AbortController().signal),
      ]);
      const third = await station('peer-a', body, new AbortController().signal);

      expect(first).toEqual({ ok: true, storedName: 'relay-station/G1/batch-1/1.bundle', already: false, bytes: 4 });
      expect(second).toEqual({ ok: true, storedName: 'relay-station/G1/batch-1/1.bundle', already: true, bytes: 4 });
      expect(third).toEqual({ ok: true, storedName: 'relay-station/G1/batch-1/1.bundle', already: true, bytes: 4 });
      expect(readFileSync(join(root, 'relay-station/G1/batch-1/1.bundle'), 'utf8')).toBe('safe');
      expect(readdirSync(join(root, 'relay-station/G1/batch-1'))).toEqual(['1.bundle']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refuses an empty bundle without creating a station directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-station-test-'));
    try {
      const station = createRelayStation({
        stationRoot: root,
        currentBatch: () => 'batch-1',
        leasedGoal: () => 'G1',
        isBaseOnMain: (base) => base === BASE,
      });
      const result = await station('peer-a', { ...makeBody(), bundleBase64: '' }, new AbortController().signal);
      expect(result).toEqual({ ok: false, code: 'invalid-baton', status: 400 });
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each([
    ['wrong goal', { ...makeBody(), goal: 'G2' }, 'wrong-goal', 403],
    ['stale batch', { ...makeBody(), batch: 'batch-old' }, 'stale-batch', 409],
    ['unknown base', { ...makeBody(), base: 'c'.repeat(40) }, 'unknown-base', 400],
    ['path traversal', { ...makeBody(), storedName: '../../etc/passwd' }, 'invalid-stored-name', 400],
    ['private key', makeBody('-----BEGIN OPENSSH PRIVATE KEY-----'), 'key-detected', 400],
  ] as const)('does not turn %s into a successful store', async (_name, body, code, status) => {
    const root = mkdtempSync(join(tmpdir(), 'relay-station-test-'));
    try {
      const station = createRelayStation({
        stationRoot: root,
        currentBatch: () => 'batch-1',
        leasedGoal: () => 'G1',
        isBaseOnMain: (base) => base === BASE,
      });
      const result = await station('peer-a', body, new AbortController().signal);
      expect(result).toEqual({ ok: false, code, status });
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
