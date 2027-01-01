import { expect, test } from 'bun:test';
import { streamLLM } from '../llm.js';
import type { LLMProvider } from '../llm/types.js';
import { createSimLlmRouter } from './fake-llm.js';

test('fake router fixture reaches streamLLM without calling the real provider', async () => {
  const old = process.env.ELANOUS_LLM_MODE;
  process.env.ELANOUS_LLM_MODE = 'fake';
  let fixtureCalls = 0;
  let realCalls = 0;
  const fixture: LLMProvider = {
    name: 'fixture', defaultModel: 'fixture-model', available: () => true,
    async *chat() { fixtureCalls++; yield 'fixture reply'; },
    async *streamChat() { fixtureCalls++; yield { type: 'text', delta: 'fixture reply' }; },
  };
  const real: LLMProvider = {
    name: 'real', defaultModel: 'real-model', available: () => true,
    async *chat() { realCalls++; throw new Error('real provider was called'); },
    async *streamChat() { realCalls++; throw new Error('real provider was called'); },
  };
  try {
    const router = createSimLlmRouter({ mode: 'fake', fakeProvider: fixture, sharedCredentialProvider: real });
    const reply = await streamLLM([{ role: 'user', content: 'question' }], () => {}, { provider: router.forNode('scene') });
    expect(reply).toBe('fixture reply');
    expect(fixtureCalls).toBe(1);
    expect(realCalls).toBe(0);
    // A real-mode router must not inherit the fake router's exemption.
    const realRouter = createSimLlmRouter({ mode: 'real', sharedCredentialProvider: real });
    expect(await streamLLM([{ role: 'user', content: 'question' }], () => {}, { provider: realRouter.forNode('scene') }))
      .toBe('[test-fake-llm] OK');
    expect(realCalls).toBe(0);
  } finally {
    if (old === undefined) delete process.env.ELANOUS_LLM_MODE;
    else process.env.ELANOUS_LLM_MODE = old;
  }
});
