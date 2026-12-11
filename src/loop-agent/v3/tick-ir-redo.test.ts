import { expect, test } from 'bun:test';
import { runAgentBody } from './kind-runners.js';

test('a runner returning error is reported as a failed graph', async () => {
  const result = await runAgentBody({ agentId: 'sim-agent', stateRoot: '/unused', body: {
    entry: 'first', terminal: ['end'], nodes: [{ node_id: 'first', kind: 'sim.first' }, { node_id: 'next', kind: 'sim.next' }],
    edges: [{ from: 'first', map: { error: 'next' } }, { from: 'next', map: { ok: 'end' } }],
  }, runners: { 'sim.first': async () => ({ summary: {}, text: 'failed', outcome: 'error' }), 'sim.next': async () => ({ summary: {}, text: 'ok' }) } });
  expect(result.failed?.message).toContain('first');
  expect(result.runs.map(r => r.node)).toEqual(['first', 'next']);
  expect(result.runs.map(r => r.outcome)).toEqual(['error', 'ok']);
});

test('successful and thrown runs retain their outcomes', async () => {
  const body = { entry: 'first', terminal: ['end'], nodes: [{ node_id: 'first', kind: 'sim.first' }], edges: [{ from: 'first', map: { ok: 'end', error: 'end' } }] };
  const success = await runAgentBody({ agentId: 'sim-agent', stateRoot: '/unused', body, runners: { 'sim.first': async () => ({ summary: {}, text: 'ok' }) } });
  expect(success.failed).toBeNull();
  expect(success.runs[0]?.outcome).toBe('ok');
  const failure = await runAgentBody({ agentId: 'sim-agent', stateRoot: '/unused', body, runners: { 'sim.first': async () => { throw new Error('boom'); } } });
  expect(failure.failed?.message).toBe('boom');
  expect(failure.runs[0]?.outcome).toBe('error');
});
