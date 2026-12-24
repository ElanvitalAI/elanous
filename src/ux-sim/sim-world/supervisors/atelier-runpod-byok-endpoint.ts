import { join } from 'node:path';
import { runpodAvailability } from '../../../kit/atelier-gen3d/runpod.js';

import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-RUNPOD-BYOK-ENDPOINT',
  title: 'Blank RunPod keys do not make a manual endpoint ready',
  async run(ctx) {
    const approval = { line: 'fixture', endpoint: 'manual-id', workerImage: 'fixture:commercial',
      maxSeconds: 60, startupSeconds: 60, maxMicros: 100000, microsPerSecond: 100 };
    // Use the real configured tag so that the endpoint is otherwise eligible.
    const pack = (await import('../../../../graphs/policies/booth-studio-gen3d.yaml')).default;
    approval.workerImage = `fixture:${pack.runpod.commercial_worker_tag}`;
    const result = await runpodAvailability({ approval, ownSecretRef: 'RUNPOD_API_KEY',
      seatsPath: join(ctx.universeRoot, 'missing-seats.json'), readSecret: async () => '  \n ' });
    if (result.ok || result.need !== 'code' || result.line !== 'status.gen3dConnect')
      return { ok: false, reason: 'blank key', diff: `blank key expected connect, observed ${JSON.stringify(result)}` };
    const check = Bun.spawn(['python3', 'scripts/booth-studio/runpod-image/stage-check.py', join(ctx.universeRoot, 'stage-check')], {
      cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe',
    });
    const code = await check.exited;
    if (code !== 0) return { ok: false, reason: 'user-account staging', diff: `staging check exited ${code}` };
    return { ok: true };
  },
}];
