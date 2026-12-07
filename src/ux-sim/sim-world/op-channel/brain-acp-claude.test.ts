import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './brain-acp-claude.js';

test('OP preflights, completes a Claude ACP turn, and returns to Terra in the same session', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    engine: 'graph', seed: 1,
    recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
  } as unknown as SimWorldScenarioContext;
  const [scenario] = simWorldScenarios;
  expect(scenario!.id).toBe('OP-BRAIN-ACP-CLAUDE');
  expect(await scenario!.run(ctx)).toEqual({ ok: true });
  const session = { seat: 'OP', sessionId: 'OP-BRAIN-ACP-CLAUDE-graph-1' };
  expect(events).toEqual([
    { kind: 'op-brain:preflight', data: expect.objectContaining({
      ...session, synthetic: true, login: 'signed-in', fiveHour: 'available', weekly: 'available', poolWarm: true,
    }) },
    { kind: 'op-brain:response', data: { ...session, provider: 'claude-acp' } },
    { kind: 'op-brain:rollback', data: expect.objectContaining(session) },
  ]);
}, 20_000);
