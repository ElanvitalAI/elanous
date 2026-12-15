import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { handleWorkerPartsEvent, judgeWorkerParts, parseWorkerPartsPolicy } from '../../../../scripts/booth-studio/runpod-image/forbidden-parts.js';
import { checkPublicBuild } from '../../../../scripts/booth-studio/runpod-image/sbom.js';
import type { SimWorldScenario } from '../types.js';

const policyPath = resolve(import.meta.dir, '../../../../graphs/policies/booth-worker-parts.yaml');
const clean = { pipFreeze: ['torch==2.6.0'], paths: ['/src/TRELLIS.2', '/models/BiRefNet'] };
const contaminated = {
  pipFreeze: [...clean.pipFreeze, 'NvDiffRec_Render @ file:///src/ext/nvdiffrec'],
  paths: [...clean.paths, '/src/nvdiffrast/LICENSE.txt'],
};

export const simWorldScenarios: SimWorldScenario[] = ['', '-EDGES', '-EVENT'].map(suffix => ({
  id: 'BOOTH-WORKER-PARTS' + suffix,
  title: 'Evaluate a worker parts receipt' + suffix,
  async run(ctx) {
    const source = await Bun.file(policyPath).text();
    const policy = parseWorkerPartsPolicy(source);
    let pass: boolean;
    if (suffix === '-EVENT') {
      const dir = await mkdtemp(join(tmpdir(), 'booth-parts-event-'));
      try {
        const receiptPath = join(dir, 'parts.json');
        await writeFile(receiptPath, JSON.stringify(clean));
        const accepted = await handleWorkerPartsEvent({ receiptPath, policyPath });
        await writeFile(receiptPath, JSON.stringify(contaminated));
        const rejected = await handleWorkerPartsEvent({ receiptPath, policyPath });
        pass = accepted.ok && accepted.hits.length === 0 && !rejected.ok
          && rejected.hits.join('\n') === 'nvdiffrast\nnvdiffrec';
        ctx.recorder.event('booth-worker-parts.event', { accepted, rejected });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } else if (suffix === '-EDGES') {
      const decision = judgeWorkerParts(contaminated, policy);
      const invalid = ['forbidden: [', 'forbidden: []'].every(source => {
        try {
          parseWorkerPartsPolicy(source);
          return false;
        } catch {
          return true;
        }
      });
      pass = invalid && !decision.ok && decision.hits.join('\n') === 'nvdiffrast\nnvdiffrec';
    } else {
      const docker = new URL('../../../../scripts/booth-studio/runpod-image/Dockerfile', import.meta.url);
      checkPublicBuild(await Bun.file(docker).text(), source);
      const decision = judgeWorkerParts(clean, policy);
      ctx.recorder.event('booth-worker-parts.checked', { ...decision });
      pass = decision.ok && decision.hits.length === 0;
    }
    return pass ? { ok: true } : { ok: false, reason: 'booth-worker-parts', diff: 'Unexpected policy decision' };
  },
}));
