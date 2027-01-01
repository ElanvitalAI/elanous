import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { herePage } from './here.js';

test('this computer publishes and rolls back the same page versions', () => {
  const root = mkdtempSync(join(tmpdir(), 'here-page-'));
  try {
    const store = createInstantAppStore(root, instantAppsPolicy());
    store.save('example', 'Example', '<html><p>old</p></html>');
    store.preview('example', '<html><p>new</p></html>', 1);
    const sha = store.read('example')!.versions[1]!.sha;
    const place = herePage(store, 'example');
    expect(place.check('page', 'publish')).toEqual({ ok: true });
    expect(place.check('page', 'stop')).toEqual({ ok: false, reason: 'This computer cannot perform this action for this kind of app yet.' });
    expect(place.check('service', 'publish').ok).toBe(false);
    expect(place.publish(2, 1, 'wrong')).toBeFalsy();
    expect(store.page('example')).toBe('<html><p>old</p></html>');
    expect(place.publish(2, 1, sha)).toBeTruthy();
    expect(store.page('example')).toBe('<html><p>new</p></html>');
    expect(place.rollback(2, 1)?.current).toBe(1);
    expect(store.page('example')).toBe('<html><p>old</p></html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
