import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from './store.js';

test('switching and repeating a version preserves the previously live version', () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-rollback-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 1000, versions: 5 });
    for (const text of ['one', 'two', 'three', 'four']) store.save('shop', 'Shop', `<html>${text}</html>`);
    expect(store.use('shop', 2)).toMatchObject({ current: 2, previous: 4 });
    expect(store.use('shop', 2)).toMatchObject({ current: 2, previous: 4 });
    expect(store.use('shop', 0)).toBeNull();
    expect(store.page('shop')).toBe('<html>two</html>');
    expect(store.read('shop')?.versions.map(v => v.n)).toEqual([1, 2, 3, 4]);
    expect(store.use('shop', 4)).toMatchObject({ current: 4, previous: 2 });
    expect(store.page('shop')).toBe('<html>four</html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
