import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { handleMyApps } from './routes.js';
import { herePage } from '../app-places/here.js';

test('place lookup returns the page capabilities and a reason for unsupported actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-place-route-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    expect(store.save('booking', 'Booking', '<html>Booking</html>').ok).toBe(true);
    const source = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }) };
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Abooking/place'), source);
    expect(response.status).toBe(200);
    const body = await response.json() as { location: string; capabilities: Record<string, { ok: boolean; reason?: string }> };
    expect(body.location).toBe('this computer');
    expect(body.capabilities.publish).toEqual({ ok: true });
    expect(body.capabilities.stop).toEqual({ ok: false, reason: 'This computer cannot perform this action for this kind of app yet.' });
    expect((await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Amissing/place'), source)).status).toBe(404);
    const selected: string[] = [];
    const alternate = { ...source, pagePlace: (slug: string) => {
      selected.push(slug);
      return { ...herePage(store, slug), check: () => ({ ok: false as const, reason: 'This place cannot stop.' }) };
    } };
    const alternateResponse = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Abooking/place'), alternate);
    const alternateBody = await alternateResponse.json() as { capabilities: Record<string, { ok: boolean; reason?: string }> };
    expect(selected).toEqual(['booking']);
    expect(alternateBody.capabilities.stop).toEqual({ ok: false, reason: 'This place cannot stop.' });
    const stopResponse = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Abooking/stop', { method: 'POST' }), alternate);
    expect(stopResponse.status).toBe(501);
    expect(await stopResponse.json()).toEqual({ ok: false, reason: 'not-yet', message: 'This place cannot stop.' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('existing app change produces a preview while preserving live version and data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-change-route-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    const livePage = '<html><body>Live booking</body></html>';
    expect(store.save('booking', 'Booking', livePage).ok).toBe(true);
    const calls: string[] = [];
    const place = herePage(store, 'booking');
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sentence: 'Change Booking to use a blue header' }),
    }), {
      root, pagePlace: slug => {
        expect(slug).toBe('booking');
        return { ...place, preview: (title, html) => { calls.push('preview'); return place.preview(title, html); } };
      }, changePage: async ({ sentence, page }) => {
        expect(sentence).toBe('Change Booking to use a blue header');
        expect(page).toBe(livePage);
        return '<html><body>Blue booking</body></html>';
      }, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }),
    });
    expect(response.status).toBe(201);
    expect(calls).toEqual(['preview']);
    const body = await response.json() as { result: { app: { id: string; previewAddress: string }; liveVersion: string } };
    expect(body.result.app.id).toBe('page:booking');
    expect(body.result.app.previewAddress).toBe('/app/apps/run/?app=booking&version=2');
    expect(store.page('booking', 2)).toBe('<html><body>Blue booking</body></html>');
    expect(store.read('booking')?.versions[1]?.n).toBe(2);
    expect(body.result.liveVersion).toBe('1');
    expect(store.read('booking')?.current).toBe(1);
    expect(store.page('booking')).toBe(livePage);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
