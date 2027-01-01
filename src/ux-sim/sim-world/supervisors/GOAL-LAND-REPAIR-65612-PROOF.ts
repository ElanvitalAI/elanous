import { join } from 'node:path';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldScenarios as buildScenes } from '../nexus/APPS-BUILD-ON-PUSH.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65612-PROOF',
  title: 'Commit previews and retained preview versions coexist with the protected commit door',
  async run(ctx) {
    const built = await buildScenes[0]!.run(ctx);
    if (!built.ok) return built;
    const slug = `booking-${ctx.seed}`;
    const source = { root: ctx.universeRoot, linkDir: join(ctx.universeRoot, 'links'),
      host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }) };
    const response = await handleMyApps(new Request(`http://localhost/v1/my-apps/${encodeURIComponent(`page:${slug}`)}`), source);
    if (response.status !== 200) return { ok: false, diff: `app card status: ${response.status}` };
    const { app } = await response.json() as { app: { previewAddress: string | null; previewVersions: Array<{ version: number; address: string }> } };
    const observed = { previewAddress: app.previewAddress, previews: app.previewVersions.map(v => [v.version, v.address]) };
    const expected = { previewAddress: `http://localhost/app/apps/run/?app=${slug}&branch=feat-blue-header&version=3`, previews: [
      [2, `http://localhost/app/apps/run/?app=${slug}&version=2`],
      [3, `http://localhost/app/apps/run/?app=${slug}&version=3`],
    ] };
    ctx.recorder.event('repair-65612.card', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, diff: `app card: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}` };
  },
}];
