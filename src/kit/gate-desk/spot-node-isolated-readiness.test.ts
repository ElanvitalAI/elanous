import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { hasPinnedPackages, spotNodeProof } from '../../ux-sim/sim-world/supervisors/GOAL-SPOT-IMAGE-NO-NODE-PROOF.js';

test('spot Node proof accepts exact name=version package pins only', () => {
  expect(hasPinnedPackages(['nodejs'], ['nodejs=20.1.0'])).toBe(true);
  expect(hasPinnedPackages(['nodejs'], ['nodejs-dev=20.1.0'])).toBe(false);
  expect(hasPinnedPackages(['nodejs'], ['nodejs=latest'])).toBe(false);
});

test('spot Node proof does not depend on host readiness policy overrides', () => {
  const previous = process.env.ELANOUS_HOST_READINESS_POLICY;
  const previousContract = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
  try {
    process.env.ELANOUS_HOST_READINESS_POLICY = '/nonexistent/spot-node-policy.yaml';
    process.env.ELANOUS_RESOURCE_READINESS_POLICY = '/nonexistent/spot-node-contract.yaml';
    for (let i = 0; i < 2; i++) {
      expect(spotNodeProof(tmpdir())).toEqual({
        rejected: true, missing: false, installed: true, existingRejected: true, extractedRejected: true,
      });
    }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_HOST_READINESS_POLICY;
    else process.env.ELANOUS_HOST_READINESS_POLICY = previous;
    if (previousContract === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY;
    else process.env.ELANOUS_RESOURCE_READINESS_POLICY = previousContract;
  }
});

test('spot Node proof remains isolated in concurrent worker processes', async () => {
  const run = () => new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `import { tmpdir } from 'node:os'; import { spotNodeProof } from './src/ux-sim/sim-world/supervisors/GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts'; console.log(JSON.stringify(spotNodeProof(tmpdir())));`], {
      env: { ...process.env, ELANOUS_HOST_READINESS_POLICY: '/nonexistent/spot-node-policy.yaml', ELANOUS_RESOURCE_READINESS_POLICY: '/nonexistent/spot-node-contract.yaml' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, output }));
  });
  const results = await Promise.all([run(), run()]);
  for (const result of results) {
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toEqual({
      rejected: true, missing: false, installed: true, existingRejected: true, extractedRejected: true,
    });
  }
});

test('spot Node proof fails when its scratch root cannot be read', () => {
  expect(() => spotNodeProof('/nonexistent/spot-node-scratch')).toThrow();
});
