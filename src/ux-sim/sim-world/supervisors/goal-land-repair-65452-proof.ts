import { strictEqual, deepStrictEqual } from 'node:assert';
import { handleMyApps } from '../../../app-card/routes.js';
import { simWorldScenarios as workerScenarios } from '../nexus/APPS-KIND-WORKER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65452-PROOF',
  title: 'Worker recovery and the newer jobs route both retain their results',
  async run(ctx) {
    const jobs = await handleMyApps(new Request('http://localhost/v1/my-apps/hosted%3Amailer/jobs'), undefined);
    strictEqual(jobs.status, 503);
    deepStrictEqual(await jobs.json(), { error: 'jobs-unavailable' });
    return workerScenarios[0]!.run(ctx);
  },
}];
