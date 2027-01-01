// CAUSE-ELSEWHERE-4938390DDA-2 — reproduce an injected fixture at the streaming entry.
import { streamLLM, streamLLMWithTools } from '../../../llm.js';
import type { LLMProvider } from '../../../llm/types.js';
import { withTestFixtureProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-4938390DDA-2',
  title: 'Explicit fake mode preserves fixture and provider boundaries',
  async run(ctx) {
    const env: Record<string, string | undefined> = process.env;
    const keys = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER',
      'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE', 'NODE_ENV'] as const;
    const prior = Object.fromEntries(keys.map(key => [key, env[key]]));
    let fixtureCalls = 0;
    let realCalls = 0;
    const fixture: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true,
      async *chat() { fixtureCalls++; yield 'fixture reply'; },
      async *streamChat() { fixtureCalls++; yield { type: 'text', delta: 'fixture reply' }; },
    };
    const real: LLMProvider = {
      name: 'fake', defaultModel: 'real-model', available: () => true,
      async *chat() { realCalls++; throw new Error('real provider called'); },
      async *streamChat() { realCalls++; throw new Error('real provider called'); },
    };
    const second: LLMProvider = {
      name: 'second-fixture', defaultModel: 'fixture-model', available: () => true,
      async *chat() { yield 'second reply'; },
      async *streamChat() { yield { type: 'text', delta: 'second reply' }; },
    };
    try {
      for (const key of keys) delete env[key];
      env.ELANOUS_LLM_MODE = 'fake';
      env.NODE_ENV = 'test';
      env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'default fake reply';
      const messages = [{ role: 'user' as const, content: 'question' }];
      const fixtureAnswer = await withTestFixtureProvider(fixture, () => streamLLM(messages, () => {}, { provider: fixture }));
      const toolsAnswer = await withTestFixtureProvider(fixture, () => streamLLMWithTools(messages,
        { onText: () => {}, dispatchTool: async () => ({}) }, { provider: fixture,
          tools: [{ name: 'unused', description: 'unused', parameters: { type: 'object', properties: {} } }] }));
      const concurrent = await Promise.all([
        withTestFixtureProvider(fixture, () => streamLLM(messages, () => {}, { provider: fixture })),
        streamLLM(messages, () => {}, { provider: fixture }),
      ]);
      const nested = await withTestFixtureProvider(fixture, () => withTestFixtureProvider(second, async () => [
        await streamLLM(messages, () => {}, { provider: fixture }),
        await streamLLM(messages, () => {}, { provider: second }),
      ]));
      const realAnswer = await withTestFixtureProvider(fixture, () => streamLLM(messages, () => {}, { provider: real }));
      const afterScope = await streamLLM(messages, () => {}, { provider: fixture });
      env.ELANOUS_TEST_FAKE_LLM = '1';
      env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
      const liveTuiAnswer = await withTestFixtureProvider(fixture, () => streamLLM(messages, () => {}, { provider: fixture }));
      ctx.recorder.event('provider-boundary', { fixtureAnswer, toolsAnswer, fixtureCalls, realAnswer, realCalls, afterScope, liveTuiAnswer });
      if (realAnswer !== 'default fake reply' || realCalls !== 0)
        return simWorldFailure('real provider fence changed', `${realAnswer} / ${realCalls}`);
      if (afterScope !== 'default fake reply' || liveTuiAnswer !== 'default fake reply')
        return simWorldFailure('fixture trust escaped its scope or live-TUI fence', `${afterScope} / ${liveTuiAnswer}`);
      if (JSON.stringify(concurrent) !== JSON.stringify(['fixture reply', 'default fake reply']))
        return simWorldFailure('fixture trust leaked between concurrent calls', JSON.stringify(concurrent));
      if (JSON.stringify(nested) !== JSON.stringify(['fixture reply', 'second reply']))
        return simWorldFailure('nested fixture scopes did not retain both providers', JSON.stringify(nested));
      if (fixtureAnswer !== 'fixture reply' || toolsAnswer !== 'fixture reply' || fixtureCalls !== 4)
        return simWorldFailure(`${fixtureAnswer} / ${fixtureCalls}`, 'injected fixture was fenced');
      delete env.ELANOUS_TEST_FAKE_LLM;
      delete env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER;
      env.NODE_ENV = 'production';
      let refused = false;
      try { withTestFixtureProvider(fixture, () => undefined); }
      catch (error) { refused = error instanceof Error && error.message === 'test fixture provider requires a test universe'; }
      if (!refused) return simWorldFailure('production accepted a test fixture scope', 'test universe required');
      return { ok: true };
    } finally {
      for (const key of keys) {
        const value = prior[key];
        if (value === undefined) delete env[key]; else env[key] = value;
      }
    }
  },
}];
