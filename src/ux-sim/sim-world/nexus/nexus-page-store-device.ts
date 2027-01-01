import { join } from 'node:path';
import { instantAppsPolicy, type AbilityDeps } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { simWorldFailure, type SimWorldDeviceDef, type SimWorldScenario } from '../types.js';

export const simWorldDevices: readonly SimWorldDeviceDef<ReturnType<typeof createInstantAppStore>>[] = [{
  id: 'nexus-page-store',
  title: 'Isolated Nexus page store',
  create: ctx => createInstantAppStore(join(ctx.universeRoot, 'nexus-page-store'), instantAppsPolicy()),
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-BUILD-SIM-DEVICE',
  title: 'Nexus stores and reads a page inside the simulated universe',
  devices: ['nexus-page-store'],
  async run(ctx) {
    const store = ctx.device<ReturnType<typeof createInstantAppStore>>('nexus-page-store');
    const deps: AbilityDeps = { policy: instantAppsPolicy(), answer: async () => '', speak: async () => null };
    const saved = await handleInstantApps(new Request('http://local/v1/instant-apps', {
      method: 'POST', body: JSON.stringify({ slug: 'scene-page', title: 'Scene page', html: '<html>device page</html>' }),
    }), store, deps);
    const read = await handleInstantApps(new Request('http://local/v1/instant-apps/scene-page'), store, deps);
    if (saved.status !== 200 || read.status !== 200) return simWorldFailure(`page store: expected 200/200, observed ${saved.status}/${read.status}`);
    const body = await read.json() as { page?: string };
    if (body.page !== '<html>device page</html>') return simWorldFailure(`page store returned ${JSON.stringify(body.page)}`);
    return { ok: true };
  },
}];
