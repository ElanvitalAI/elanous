import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { spotNodeProof } from './GOAL-SPOT-IMAGE-NO-NODE-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-9D76352CB8AF4786CC53-REST-REMAINING';
const proofUrl = new URL('./GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts', import.meta.url).href;

function worker(root: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `import { spotNodeProof } from ${JSON.stringify(proofUrl)}; console.log(JSON.stringify(spotNodeProof(process.argv[1])));`, root], {
      env: { ...process.env, NODE_ENV: 'test', ELANOUS_HOST_READINESS_POLICY: '/nonexistent/spot-node-policy.yaml', ELANOUS_RESOURCE_READINESS_POLICY: '/nonexistent/spot-node-contract.yaml' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Spot Node proof stays isolated for concurrent workers and preserves readiness results',
  async run(ctx) {
    let unreadableRejected = false;
    try { spotNodeProof(join(ctx.universeRoot, 'missing', 'scratch')); } catch { unreadableRejected = true; }
    if (!unreadableRejected) return simWorldFailure('unreadable scratch root was accepted');
    for (let round = 0; round < 2; round++) {
      const results = await Promise.all([worker(ctx.universeRoot), worker(ctx.universeRoot)]);
      for (const result of results) {
        if (result.status !== 0) return simWorldFailure('worker failed', result.stderr);
        let actual: unknown;
        try { actual = JSON.parse(result.stdout); } catch { return simWorldFailure('worker returned invalid JSON', result.stdout); }
        const expected = { rejected: true, missing: false, installed: true, existingRejected: true, extractedRejected: true };
        if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('spot proof result changed', result.stdout);
      }
    }
    ctx.recorder.event('spot.node.concurrent', { rounds: 2, workers: 2, unreadableRejected });
    return { ok: true };
  },
}];
