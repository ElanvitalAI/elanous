import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { handleMyApps } from './routes.js';
import { listAppCards } from './list.js';

test('separate changes have retained snapshot addresses on the app card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'previews-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    store.save('booking', 'Booking', '<html>live</html>');
    const sources = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }),
      changePage: async ({ sentence }: { sentence: string; page: string }) => `<html>${sentence}</html>` };
    for (const sentence of ['Booking blue', 'Booking green']) {
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sentence }) }), sources);
      expect(response.status).toBe(201);
    }
    const card = listAppCards(sources, 'http://localhost')[0]!;
    expect(card.previewVersions?.map(v => v.address)).toEqual(['http://localhost/app/apps/run/?app=booking&version=2', 'http://localhost/app/apps/run/?app=booking&version=3']);
    expect(store.page('booking', 2)).toBe('<html>Booking blue</html>');
    expect(store.page('booking', 3)).toBe('<html>Booking green</html>');
    expect(store.page('booking')).toBe('<html>live</html>');
    store.save('booking', 'Booking', '<html>new live</html>');
    expect(listAppCards(sources, 'http://localhost')[0]!.previewVersions).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
