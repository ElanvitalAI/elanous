import { expect, test } from 'bun:test';
import { dispatchAgent } from '../../../../skills/tools/agent.js';

// Run only in a separate bun test process: the leaking variant intentionally
// leaves its real reservation in place for the configured file-end hook.
test('file-end slot fixture', async () => {
  const leak = process.env.SIM_SLOT_FIXTURE === 'leak';
  const result = await dispatchAgent(
    { description: 'file-end worker', prompt: 'work', subagent_type: 'worker', run_in_background: true },
    {
      resolveAgentDef: () => ({ name: 'worker', systemPrompt: 'worker' }),
      provider: {
        name: 'fixture', defaultModel: 'fixture', available: () => true,
        async *streamChat() {
          if (leak) await new Promise<void>(() => {});
          yield { type: 'text', delta: 'done' };
        },
        async *chat() {},
      },
    },
  );
  expect(result.output).not.toContain('queued for background');
  if (!leak) {
    const probe = (globalThis as Record<symbol, () => { slots: number }>)[Symbol.for('elanous.subagentSlotLeakProbe')];
    const deadline = Date.now() + 2000;
    while (probe().slots > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(probe().slots).toBe(0);
  }
});
