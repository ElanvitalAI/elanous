import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-SUBAGENT-VERB-REMEMBER-L0-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { createRememberL0Runner, rememberL0Envelope, type RememberL0Ports } from '../../../worker/subagent-remember-l0.js';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(await scene.run({ recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  });
}
const env = { taskId: 'synthetic-invalid', description: '', prompt: 'note', payer: null, universe: 'test' };
test('L0 does not erase a workspace requirement or accept empty input', () => {
  expect(() => rememberL0Envelope({ ...env, size: { needsWorkspace: true } }, 'key')).toThrow('cannot downgrade');
  expect(() => rememberL0Envelope(env, '')).toThrow('key and prompt');
  expect(() => rememberL0Envelope({ ...env, prompt: ' ' }, 'key')).toThrow('key and prompt');
});

test('unsupported body, exhausted supply, empty answer and cancellation never reach memory', async () => {
  const body = { id: 'synthetic', host: 'synthetic', kind: 'in-process' as const, online: true, universe: 'test' };
  const controller = new AbortController();
  const ctx = { signal: controller.signal, attempt: 1, heartbeat: () => {}, checkpoint: () => {} };
  const ports: RememberL0Ports = { stateRoot: '', get memory(): never { throw new Error('must not write'); },
    brains: () => [], event: () => {} };
  const run = createRememberL0Runner(ports);
  const input = rememberL0Envelope(env, 'key');
  expect((await run(input, body, ctx)).ok).toBe(false);
  await expect(run(input, { ...body, kind: 'child-harness' }, ctx)).rejects.toThrow('subagent pool body');
  const empty = createRememberL0Runner(Object.assign(Object.create(ports), {
    brains: () => [{ id: 'synthetic', pace: () => 1, run: async () => ({ kind: 'done', text: '' }) }],
  }));
  expect((await empty(input, body, ctx)).ok).toBe(false);
  controller.abort(new Error('cancelled'));
  await expect(run(input, body, ctx)).rejects.toThrow('cancelled');
});
