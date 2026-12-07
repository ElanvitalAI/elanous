import { expect, test } from 'bun:test';
import { createHqWriteFence } from './hq-write-fence.js';
import { readHqLease } from '../hq/hq.js';
import { fileLeaseStore, serializeLease, type LeaseRecord } from '../hq/lease.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lease = (holder: string, generation = 1): LeaseRecord => ({ holder, generation, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 });

test('rejects a mutation when lease ownership changes after a successful write', async () => {
  let record = lease('host-a');
  let calls = 0;
  const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => ({ record, expired: false, ageSeconds: 0 }) });
  expect(await fence(() => { calls++; return 'written'; })).toBe('written');
  expect(calls).toBe(1);
  record = lease('host-b', 1);
  calls = 0;
  await expect(fence(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
  expect(calls).toBe(0);
});

test('rejects missing, expired, malformed, and stale-generation leases without mutation', async () => {
  for (const view of [
    { record: null, expired: null, ageSeconds: null },
    { record: lease('host-a'), expired: true, ageSeconds: 61 },
    { record: { ...lease('host-a'), ttlSeconds: NaN }, expired: false, ageSeconds: 0 },
    { record: lease('host-a', 2), expired: false, ageSeconds: 0 },
  ] as const) {
    let calls = 0;
    const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => view });
    await expect(fence(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
    expect(calls).toBe(0);
  }
});

test('fails closed on lease lookup errors and preserves mutation errors', async () => {
  let calls = 0;
  const denied = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => { throw new Error('offline'); } });
  await expect(denied(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
  expect(calls).toBe(0);
  const allowed = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => ({ record: lease('host-a'), expired: false, ageSeconds: 0 }) });
  await expect(allowed(() => { calls++; throw new Error('write failed'); })).rejects.toThrow('write failed');
  expect(calls).toBe(1);
});

test('fails closed when an asynchronous lease lookup rejects', async () => {
  let calls = 0;
  const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => Promise.reject(new Error('offline')) });
  await expect(fence(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
  expect(calls).toBe(0);
});

test('reads the real lease store again and rejects expiry and replacement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-write-fence-'));
  try {
    const path = join(root, 'lease.json');
    let now = 110;
    const store = fileLeaseStore(path, () => now);
    const readLease = () => readHqLease({ store, config: { standby: 'none' }, hostPath: join(root, 'host'), localPath: join(root, 'local') });
    const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease });
    writeFileSync(path, serializeLease(lease('host-a')));
    let calls = 0;
    expect(await fence(() => { calls++; return 'ok'; })).toBe('ok');
    expect(calls).toBe(1);
    now = 161;
    calls = 0;
    await expect(fence(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
    expect(calls).toBe(0);
    now = 110;
    writeFileSync(path, serializeLease(lease('host-b', 2)));
    await expect(fence(() => { calls++; })).rejects.toThrow('HQ lease ownership could not be verified');
    expect(calls).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('enters a synchronous mutation before a subsequent ownership change', async () => {
  let record = lease('host-a');
  const observed: string[] = [];
  const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => ({ record, expired: false, ageSeconds: 0 }) });
  const pending = fence(() => { observed.push(record.holder); });
  record = lease('host-b');
  await pending;
  expect(observed).toEqual(['host-a']);
  await expect(fence(() => { observed.push(record.holder); })).rejects.toThrow('HQ lease ownership could not be verified');
  expect(observed).toEqual(['host-a']);
});

test('fails closed on an asynchronous stale lookup without calling mutation', async () => {
  let resolve!: (view: { record: LeaseRecord; expired: false; ageSeconds: number }) => void;
  let record = lease('host-a');
  const stale = record;
  const read = new Promise<{ record: LeaseRecord; expired: false; ageSeconds: number }>(r => { resolve = r; });
  let calls = 0;
  const fence = createHqWriteFence({ holder: 'host-a', generation: 1, readLease: () => read });
  const pending = fence(() => { calls++; });
  record = lease('host-b');
  resolve({ record: stale, expired: false, ageSeconds: 0 });
  await expect(pending).rejects.toThrow('HQ lease ownership could not be verified');
  expect(record.holder).toBe('host-b');
  expect(calls).toBe(0);
});
