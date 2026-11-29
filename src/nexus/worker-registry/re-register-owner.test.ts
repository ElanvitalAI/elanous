import { describe, expect, test } from 'bun:test';
import { WorkerRegistryStore } from './store.js';

// OP #105253 ⓐ — 재등록 소유자 가드: 존재하는 worker id는 같은 owner만 재등록 허용.
describe('re-register owner guard', () => {
  test('different owner cannot re-register an existing worker id', () => {
    const store = new WorkerRegistryStore(':memory:', () => new Date('2026-01-01T00:00:00.000Z'));
    try {
      store.registerWorker({ id: 'w', kind: 'cli', owner: 'alice' });
      const before = store.getWorker('w')!;
      expect(() => store.registerWorker({ id: 'w', kind: 'cli', owner: 'bob' }))
        .toThrow('worker w already registered by alice');
      expect(store.getWorker('w')).toEqual(before);
    } finally { store.close(); }
  });

  test('same owner re-register succeeds and generation increases', () => {
    const store = new WorkerRegistryStore(':memory:', () => new Date('2026-01-01T00:00:00.000Z'));
    try {
      const first = store.registerWorker({ id: 'w', kind: 'cli', owner: 'alice' });
      const second = store.registerWorker({ id: 'w', kind: 'cli', owner: 'alice' });
      expect(second.generation).toBe(first.generation + 1);
      expect(second.owner).toBe('alice');
    } finally { store.close(); }
  });

  test('owner null <-> value transitions are both rejected', () => {
    const store = new WorkerRegistryStore(':memory:', () => new Date('2026-01-01T00:00:00.000Z'));
    try {
      store.registerWorker({ id: 'anon', kind: 'cli' });
      expect(() => store.registerWorker({ id: 'anon', kind: 'cli', owner: 'bob' }))
        .toThrow('worker anon already registered by null');
      store.registerWorker({ id: 'owned', kind: 'cli', owner: 'bob' });
      expect(() => store.registerWorker({ id: 'owned', kind: 'cli' }))
        .toThrow('worker owned already registered by bob');
    } finally { store.close(); }
  });
});
