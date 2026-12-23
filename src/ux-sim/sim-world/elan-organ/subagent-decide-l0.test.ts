import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-SUBAGENT-VERB-DECIDE-L0-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { createDecideL0Runner, decideL0Envelope } from '../../../worker/subagent-decide-l0.js';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const context = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(context)).toEqual({ ok: true });
  });
}

test('invalid options and unsupported body fail closed before a brain runs', async () => {
  const env = { taskId: 'invalid', description: '', prompt: 'choose', payer: null, universe: 'test' };
  expect(() => decideL0Envelope(env, { options: [] })).toThrow('distinct non-empty options');
  const run = createDecideL0Runner({ brains: () => { throw new Error('must not invoke'); },
    decision: async () => { throw new Error('must not record'); }, refused: () => {} });
  await expect(run(env, { id: 'other', host: 'synthetic', kind: 'child-harness', online: true, universe: 'test' },
    { signal: new AbortController().signal, attempt: 1, heartbeat: () => {}, checkpoint: () => {} })).rejects.toThrow('subagent pool body');
});

test('L0 cannot erase a workspace requirement', () => {
  expect(() => decideL0Envelope({ taskId: 'promotion', description: '', prompt: 'choose', payer: null,
    universe: 'test', size: { needsWorkspace: true } }, { options: [{ key: 'wait', requires: [] }] }))
    .toThrow('cannot downgrade');
});

test('invalid decisions, empty supply and cancellation never write a decision', async () => {
  const env = decideL0Envelope({ taskId: 'closed', description: '', prompt: 'choose', payer: null, universe: 'test' },
    { options: [{ key: 'wait', requires: [] }] });
  const body = { id: 'synthetic', host: 'synthetic', kind: 'in-process' as const, online: true, universe: 'test' };
  const controller = new AbortController();
  const ctx = { signal: controller.signal, attempt: 1, heartbeat: () => {}, checkpoint: () => {} };
  const sink = async () => { throw new Error('must not record'); };
  for (const decision of [{ choice: 'off-menu', why: 'reason' }, { choice: 'wait', why: '' }]) {
    const run = createDecideL0Runner({ brains: () => [{ id: 'brain', pace: () => 1,
      run: async () => ({ kind: 'done', decision }) }], decision: sink, refused: () => {} });
    expect((await run(env, body, ctx)).ok).toBe(false);
  }
  const empty = createDecideL0Runner({ brains: () => [], decision: sink, refused: () => {} });
  expect((await empty(env, body, ctx)).ok).toBe(false);
  controller.abort(new Error('cancelled'));
  await expect(empty(env, body, ctx)).rejects.toThrow('cancelled');
});
