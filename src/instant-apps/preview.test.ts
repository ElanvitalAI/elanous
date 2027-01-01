import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from './store.js';

test('preview retains the live page even at the version cap', () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-preview-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 1000, versions: 2 });
    expect(store.save('shop', 'Shop', '<html>live</html>').ok).toBe(true);
    const first = store.preview('shop', '<html>blue</html>');
    expect(first.ok && first.version).toBe(2);
    expect(store.page('shop')).toBe('<html>live</html>');
    expect(store.page('shop', 2)).toBe('<html>blue</html>');
    const second = store.preview('shop', '<html>green</html>');
    expect(second).toEqual({ ok: false, error: 'capacity' });
    expect(store.read('shop')?.current).toBe(1);
    expect(store.page('shop')).toBe('<html>live</html>');
    expect(store.page('shop', 2)).toBe('<html>blue</html>');
    expect(store.preview('shop', '<html>blue</html>')).toMatchObject({ ok: true, added: false, version: 2 });
    expect(store.preview('shop', 'broken')).toEqual({ ok: false, error: 'page' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
