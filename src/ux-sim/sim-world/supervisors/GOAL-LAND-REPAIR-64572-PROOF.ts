import { deepStrictEqual, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { SimWorldScenario } from '../types.js';

const ids = ['GOAL-LAND-REPAIR-64572-PROOF', 'APPS-PLACE-CONTRACT'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = ids.map(id => ({
  id,
  title: 'Place capabilities and existing app routes work together',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    strictEqual(store.save('booking', 'Booking', '<html>Booking</html>').ok, true);
    const source = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }) };
    const request = (path: string, init?: RequestInit) => handleMyApps(new Request(`http://localhost/v1/my-apps/${path}`, init), source);
    const place = await request('page%3Abooking/place');
    strictEqual(place.status, 200);
    const body = await place.json() as { location: string; capabilities: Record<string, unknown> };
    strictEqual(body.location, 'this computer');
    deepStrictEqual(body.capabilities.publish, { ok: true });
    deepStrictEqual(body.capabilities.stop, { ok: false, reason: 'This computer cannot perform this action for this kind of app yet.' });
    strictEqual((await request('page%3Amissing/place')).status, 404);
    const grade = await request('page%3Abooking/grade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grade: 'link' }) });
    strictEqual(grade.status, 200);
    const question = await grade.json() as { grade: string; questionId: string };
    strictEqual(question.grade, 'link');
    strictEqual(typeof question.questionId, 'string');
    strictEqual((await request('hosted%3Amissing/numbers')).status, 404);
    ctx.recorder.event('place-and-main-routes', { place: place.status, grade: grade.status });
    return { ok: true };
  },
}));
