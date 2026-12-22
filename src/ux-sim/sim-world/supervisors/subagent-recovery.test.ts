import { expect, test } from 'bun:test';
import { simWorldScenarios } from './subagent-recovery.js';
import { classifyFailure, SubagentFailure, recoverSubagent, loadRecoveryPolicy } from '../../../agent/recovery.js';
import { AgentRegistry } from '../../../agent/registry.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const before = { ...process.env };
  const result = await scene.run({ recorder: { event() {} } } as never);
  expect(result).toEqual({ ok: true });
  expect({ ...process.env }).toEqual(before);
}, 30_000); // 출처: graph-body scene runs two persisted graphs; harness deadline, not a performance assertion.
test('failure taxonomy preserves typed failures and auth/timeout evidence', () => {
  expect(['quota 429', 'authentication 401', 'timed out', 'tests failed', 'tool failed', 'crash'].map(classifyFailure))
    .toEqual(['quota', 'auth', 'timeout', 'test-red', 'tool-error', 'crash']);
  expect(classifyFailure(new SubagentFailure('tool-error', 'typed'))).toBe('tool-error');
});
test('non-cooperative timeout fences retry and escalation', async () => {
  const task = new AgentRegistry().register({ name: 'fixture', systemPrompt: '' }, 'fixture');
  // 출처: 내부 문서 `SUBAGENT-FLEET-LIGHT-WORKSPACE` §11 — a timed-out writer must never overlap another attempt.
  let attempts = 0, handoffs = 0;
  await expect(recoverSubagent(task, { provider: { name: 'synthetic' } as never }, async () => {
    attempts++; return new Promise(() => {});
  // 출처: 내부 문서 `SUBAGENT-FLEET-LIGHT-WORKSPACE` §11 — synthetic deadline injection; assert call counts, never elapsed wall time.
  }, { policy: { ...loadRecoveryPolicy(), timeoutMs: 1, settleMs: 1 },
    escalate: async () => { handoffs++; return 'wrong'; } })).rejects.toThrow('retry and escalation fenced');
  expect([attempts, handoffs]).toEqual([1, 0]);
});
