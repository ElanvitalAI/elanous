import { expect, test } from 'bun:test';
import { kitReapSimulationHandler as handler } from './kit-reap-simulation-handler.js';
const context = { graphId: 'synthetic', runId: 'run', nodeId: 'reap', outputs: {} };

test('synthetic orphan planning produces no commands or effects', async () => {
  const secret = 'FAKE-SECRET-DO-NOT-EMIT';
  const result = await handler({ ...context, input: { syntheticProcesses: [
    { pid: 42, ppid: 1, pgid: 42, ageMs: 7200000, cpu: 0, command: `bun --test-state-dir /tmp/test ${secret}` },
    { pid: 43, ppid: 1, pgid: 43, ageMs: 10, cpu: 0, command: 'bun --test-state-dir /tmp/test' },
  ] } });
  expect(result).toEqual({ ok: true, outcome: 'done', result: { simulation: true, candidates: [{ pid: 42 }] }, evidence: { policy: 'reap-simulation', executed: false } });
  expect(JSON.stringify(result)).not.toContain(secret);
});

test('rejects malformed synthetic input', async () => {
  const result = await handler({ ...context, input: { syntheticProcesses: [{ pid: 42 }] } });
  expect(result).toMatchObject({ ok: false, outcome: 'error' });
});
