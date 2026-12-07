import { expect, test } from 'bun:test';
import type { GpuEvent, GpuPolicy } from './contract.js';
import { runImageTo3d } from './run.js';

const fixturePolicy: GpuPolicy = {
  mcpUrl: 'https://mcp.example.test/', serverlessUrl: 'https://jobs.example.test/v2/',
  gpuPool: 'synthetic-pool', gpuType: 'synthetic-gpu', model: 'synthetic-model',
  secretRef: 'test-key', idleSeconds: 5, pollMs: 100, requestMs: 1000,
};
const fixtureApproval = {
  line: 'synthetic-approval', endpoint: 'synthetic-endpoint', workerImage: 'synthetic-worker', maxSeconds: 60, startupSeconds: 60, // 출처: 내부 문서 `MANUAL-runpod-mcp-gpu` synthetic admission row for the secret failure test
  maxMicros: 100_000, microsPerSecond: 100, // 출처: 내부 문서 `MANUAL-runpod-mcp-gpu` synthetic admission row for the secret failure test
};

test('a failed secret read records a safe failure before either provider is contacted', async () => {
  const events: GpuEvent[] = [];
  const key = 'synthetic-secret-value';
  const result = await runImageTo3d(fixturePolicy, fixtureApproval, 'image', {
    readSecret: async () => { throw new Error(key); },
    reserve: () => true, record: event => events.push(event),
    signal: new AbortController().signal,
    fetch: Object.assign(async () => { throw new Error('unexpected fetch'); }, { preconnect: () => {} }),
  });
  expect(result).toEqual({ ok: false, reason: 'secret' });
  expect(events).toContainEqual({ kind: 'failed', reason: 'secret' });
  expect(JSON.stringify(events)).not.toContain(key);
});
