// CAUSE-ELSEWHERE-4938390DDA — route a world fixture through the shipped streaming entry.
import { join } from 'node:path';
import { streamLLM, streamLLMWithTools } from '../../../llm.js';
import type { LLMProvider } from '../../../llm/types.js';
import { createSimLlmRouter, isSimFakeRouterProvider, withFakeModelScene } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-4938390DDA',
  title: 'Fake router honors its injected fixture at the streaming entry',
  async run(ctx) {
    let fixtureCalls = 0;
    let realCalls = 0;
    const fixture: LLMProvider = {
      name: 'fixture', defaultModel: 'fixture-model', available: () => true,
      async *chat() { fixtureCalls++; yield 'fixture reply'; },
      async *streamChat() { fixtureCalls++; yield { type: 'text', delta: 'fixture reply' }; },
    };
    const real: LLMProvider = {
      name: 'real', defaultModel: 'real-model', available: () => true,
      async *chat() { realCalls++; throw new Error('real provider called'); },
      async *streamChat() { realCalls++; throw new Error('real provider called'); },
    };
    const prior = process.env.ELANOUS_LLM_MODE;
    const priorResponse = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
    const priorTestFake = process.env.ELANOUS_TEST_FAKE_LLM;
    const priorAsProvider = process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER;
    process.env.ELANOUS_LLM_MODE = 'fake';
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'default fake reply';
    try {
      const router = createSimLlmRouter({ mode: 'fake', fakeProvider: fixture, sharedCredentialProvider: real,
        recordingFile: join(ctx.universeRoot, 'fixture-cassette.json'),
        // Source: 내부 문서 `sim-scenario-regression-load` §A2 real.budget.
        budget: { maxCalls: 2, maxWallMs: 5_000 } });
      const messages = [{ role: 'user' as const, content: 'question' }];
      const answer = await streamLLM(messages, () => {}, { provider: router.forNode('scene') });
      const toolAnswer = await streamLLMWithTools(messages, { onText: () => {}, dispatchTool: async () => ({}) },
        { provider: router.forNode('scene-tools') });
      const fenced = await streamLLM(messages, () => {}, { provider: real });
      ctx.recorder.event('fake-router-provider', { fixtureCalls, realCalls, answer, toolAnswer, fenced });
      if (answer !== 'fixture reply') return simWorldFailure('fixture response missing', `received ${JSON.stringify(answer)}`);
      if (toolAnswer !== 'fixture reply') return simWorldFailure('tool fixture response missing', `received ${JSON.stringify(toolAnswer)}`);
      if (Number(fixtureCalls) !== 2) return simWorldFailure('fixture call count wrong', `received ${fixtureCalls}`);
      if (realCalls !== 0) return simWorldFailure('real provider was called', `received ${realCalls}`);
      if (fenced !== 'default fake reply') return simWorldFailure('real provider was not fenced', `received ${JSON.stringify(fenced)}`);

      const childAnswer = await streamLLM(messages, () => {}, { provider: router.forChild().forNode('child') });
      if (childAnswer !== 'fixture reply' || Number(fixtureCalls) !== 3) return simWorldFailure('child fake fixture changed', `${childAnswer} / ${fixtureCalls}`);
      process.env.ELANOUS_TEST_FAKE_LLM = '1';
      process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
      const liveTuiAnswer = await streamLLM(messages, () => {}, { provider: router.forNode('live-tui') });
      if (liveTuiAnswer !== 'default fake reply' || Number(fixtureCalls) !== 3) return simWorldFailure('live-TUI fence changed', `${liveTuiAnswer} / ${fixtureCalls}`);
      delete process.env.ELANOUS_TEST_FAKE_LLM;
      delete process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER;
      const sceneProvider = router.forNode('scripted');
      const scriptedFenced = withFakeModelScene({ ordinaryTool: 'Write', requests: [], steps: [] }, () => !isSimFakeRouterProvider(sceneProvider));
      if (!isSimFakeRouterProvider(sceneProvider) || !scriptedFenced) return simWorldFailure('scripted scene fence changed', `${scriptedFenced}`);
      const defaultFake = await streamLLM(messages, () => {}, { provider: createSimLlmRouter({ mode: 'fake' }).forNode('default') });
      if (defaultFake !== 'default fake reply') return simWorldFailure('default fake changed', defaultFake);

      let sharedCalls = 0;
      const shared: LLMProvider = {
        name: 'shared-fixture', defaultModel: 'shared-model', available: () => true,
        async *chat() { sharedCalls++; yield 'recorded reply'; },
        async *streamChat() { sharedCalls++; yield { type: 'text', delta: 'recorded reply' }; },
      };
      const modes = createSimLlmRouter({ mode: 'replay', nodeModes: { fake: 'fake', auto: 'auto', real: 'real' },
        fakeProvider: fixture, sharedCredentialProvider: shared, outboundAllowlist: ['llm'],
        // Source: 내부 문서 `sim-scenario-regression-load` §A2 real.budget.
        budget: { maxCalls: 2, maxWallMs: 5_000 } });
      const fakeModeAnswer = await streamLLM(messages, () => {}, { provider: modes.forNode('fake') });
      const realModeFenced = await streamLLM(messages, () => {}, { provider: modes.forNode('real') });
      if (fakeModeAnswer !== 'fixture reply' || realModeFenced !== 'default fake reply' || Number(sharedCalls) !== 0)
        return simWorldFailure('node mode fencing changed', `${fakeModeAnswer} / ${realModeFenced} / ${sharedCalls}`);
      const autoFirst = await Array.fromAsync(modes.forNode('auto').chat(messages));
      const autoAgain = await Array.fromAsync(modes.forNode('auto').chat(messages));
      const replayRouter = createSimLlmRouter({ mode: 'replay', recordings: modes.recordings, sharedCredentialProvider: shared });
      const replay = await Array.fromAsync(replayRouter.forNode('auto').chat(messages));
      if (JSON.stringify([autoFirst, autoAgain, replay]) !== JSON.stringify([['recorded reply'], ['recorded reply'], ['recorded reply']]) || Number(sharedCalls) !== 1)
        return simWorldFailure('auto or replay changed', `${JSON.stringify([autoFirst, autoAgain, replay])} / ${sharedCalls}`);
      const realModeAnswer = await Array.fromAsync(modes.forNode('real').chat(messages));
      if (JSON.stringify(realModeAnswer) !== JSON.stringify(['recorded reply']) || Number(sharedCalls) !== 2 || modes.budgetSnapshot().calls !== 2)
        return simWorldFailure('real-mode budget changed', `${JSON.stringify(realModeAnswer)} / ${sharedCalls} / ${modes.budgetSnapshot().calls}`);
      let missed = false;
      try { await Array.fromAsync(modes.forNode('replay').chat([{ role: 'user', content: 'not recorded' }])); }
      catch (error) { missed = error instanceof Error && error.message.includes('cassette miss'); }
      if (!missed || Number(sharedCalls) !== 2) return simWorldFailure('replay miss did not fail closed', `${missed} / ${sharedCalls}`);
      let budgetExceeded = false;
      try { await Array.fromAsync(modes.forNode('real').chat(messages)); }
      catch (error) { budgetExceeded = error instanceof Error && error.message.includes('call budget exceeded'); }
      if (!budgetExceeded || Number(sharedCalls) !== 2) return simWorldFailure('budget did not fail closed', `${budgetExceeded} / ${sharedCalls}`);
      return { ok: true };
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = prior;
      if (priorResponse === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE; else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = priorResponse;
      if (priorTestFake === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM; else process.env.ELANOUS_TEST_FAKE_LLM = priorTestFake;
      if (priorAsProvider === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER; else process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = priorAsProvider;
    }
  },
}];
