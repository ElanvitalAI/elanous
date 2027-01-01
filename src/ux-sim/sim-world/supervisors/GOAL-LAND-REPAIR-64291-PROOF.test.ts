import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64291-PROOF.js';
import { oneAnswer } from '../../../kit/union-spec/one-answer.js';

test('supervisors proof exercises real work-together entry with fake outside', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (_name: string, value: unknown) => events.push(value) } } as any);
  expect(result.ok).toBe(true);
  expect(events.length).toBe(4);
});

test('unfinished debate keeps main stop detail beside the one-maker disclosure', async () => {
  const spec = { spec: { goal: 'Compare', topology: { pattern: 'group-chat' } } } as any;
  const record = { pattern: 'group-chat', endReason: 'failed',
    attempts: [{ result: 'ok', maker: 'codex' }, { result: 'ok', maker: 'codex' }],
    debate: { reason: 'not finished', stopReason: 'member unavailable' } } as any;
  const result = await oneAnswer(spec, record, [], { now: Date.now, record() {}, async launch() { return { ok: false, output: '' }; } });
  expect(result?.open).toContain('All views came from one maker (codex).');
  expect(result?.open).toContain('The run is not finished: not finished (member unavailable)');
});
