import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileQueueStore } from './queue.js';

test('unreadable queue is not reported as empty', () => {
  const root = mkdtempSync(join(tmpdir(), 'train-read-'));
  try {
    const path = join(root, 'queue');
    const store = fileQueueStore(path);
    expect(store.read()).toEqual([]);
    mkdirSync(path); // A directory cannot be read as the queue file.
    expect(() => store.read()).toThrow();
    expect(() => store.rawLines()).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
