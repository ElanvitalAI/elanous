import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancel, dispatchOnce, fileDeskStore, submit } from '../kit/gate-desk/index.js';
import { loadJobKinds } from '../kit/gate-desk/live.js';
import { rehomeDesk } from './land-desk.js';

test('direct rehome submit preserves a cancelled job with no recorded canceller', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-desk-cancel-'));
  try {
    const kinds = loadJobKinds();
    const store = fileDeskStore(root);
    const now = Date.parse('2026-12-14T05:20:00Z');
    const head = 'a'.repeat(40);
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'judge-butler', params: { pr: '41001', head } }, now);
    cancel(store, job.key, now);
    const desk = rehomeDesk(store, kinds, 1, () => ({ stranded: true, why: 'host-unavailable host-a' }), () => now);
    expect(desk.open(41001, head)).toBeNull();
    desk.submit(41001, head, 'host-unavailable host-a');
    const dispatched = dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: 'host-a', alive: () => false, kill: () => {}, room: () => [],
      launch: () => { throw new Error('unexpected launch'); },
    });
    expect(dispatched.infraRequeued).toBeUndefined();
    expect(store.read(job.key)).toMatchObject({ status: 'cancelled', attempt: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a cancellation arriving before the submit lock prevents an attempt increment', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-desk-race-'));
  try {
    const kinds = loadJobKinds();
    const store = fileDeskStore(root);
    const now = Date.parse('2026-12-14T05:20:00Z');
    const head = 'a'.repeat(40);
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'judge-butler', params: { pr: '41001', head } }, now);
    const racingStore: typeof store = {
      ...store,
      withLock(key, fn) {
        cancel(store, key, now, undefined, { by: 'OP' });
        return store.withLock(key, fn);
      },
    };
    const desk = rehomeDesk(racingStore, kinds, 1, () => ({ stranded: true, why: 'host-unavailable host-a' }), () => now);
    expect(desk.submit(41001, head, 'host-unavailable host-a')).toMatchObject({
      status: 'cancelled', skip: 'rehome-skip:cancelled-by-OP',
    });
    expect(store.read(job.key)).toMatchObject({ status: 'cancelled', attempt: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
