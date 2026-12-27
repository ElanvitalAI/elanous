import { beforeEach, afterEach } from 'bun:test';
import { setDefaultTimeout, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPENROUTER_API_URL } from './config.js';
import { debug } from './debug/log.js';
import { _setGpt6CodexGuardFlagsForTest, _usesAdaptiveThinkingForContractTest, AnthropicProvider, billingRouteForProvider, codexOAuthAvailable, getProvider, getProviderForConfig, getGpt6CodexGuardFlags, getGpt6CodexGuardStats, logAgentTurnUsage, PROVIDERS, resetGpt6CodexGuardObservations, streamLLM, streamLLMWithTools, type Gpt6CodexGuardId, type LLMMessage, type LLMProvider, type LLMStreamEvent } from './llm.js';
import { _resetCodexBillingDecisionForTesting, noteCodexBillingDecision } from './oauth/codex-billing-route.js';
import { isSolarPro4Model } from './prompt-library/providers/solar.js';
import { getCatalog } from './registry/loader.js';
import { OverloadFailoverError } from './session-runtime/retry-api.js';
import { getUserConfig, setUserConfigOverlay } from './user-config.js';
import { withRealProviderFakeFetchDevice } from './ux-sim/fake-fetch.js';
import { testFakeLlmProvider } from './ux-sim/fake-llm.js';
import { expected as boundaryHookExpected, replay as boundaryHookReplay } from './ux-sim/sim-world/supervisors/LLM-REQUEST-BOUNDARY-HOOK.js';

test('access-only remote routes explicit Codex GPT model requests to the mirrored subscription provider', () => {
  const previous = process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
  const previousMode = process.env.ELANOUS_LLM_MODE;
  try {
    process.env.ELANOUS_LLM_MODE = 'real';
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    expect(getProvider('gpt-6.1-terra').name).toBe('openai');
    process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
    expect(getProvider('gpt-6.1-terra').name).toBe('openai-codex');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    else process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = previous;
    if (previousMode === undefined) delete process.env.ELANOUS_LLM_MODE;
    else process.env.ELANOUS_LLM_MODE = previousMode;
  }
});

test('credits-allowed Codex rotation records credit billing even when Codex auth is not inferred as OAuth', () => {
  // 인증 추론이 oauth 가 «아닌» 우주(빈 HOME·자격 미러 결손)를 고정한다 — oauth 우주에선
  // 수정 전 코드(auth === 'oauth' 조건)도 통과하므로 이 시험이 그 경로를 물지 못한다.
  const keys = ['HOME', 'ELANOUS_STATE_DIR', 'XDG_CONFIG_HOME', 'CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_CODEX_ACCOUNT_HOME'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const root = mkdtempSync(join(tmpdir(), 'llm-credit-billing-'));
  for (const k of ['HOME', 'ELANOUS_STATE_DIR', 'XDG_CONFIG_HOME', 'CODEX_HOME'] as const) process.env[k] = root;
  delete process.env.ELANOUS_CODEX_ACCOUNT;
  delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
  _resetCodexBillingDecisionForTesting();
  const spy = spyOn(debug, 'log');
  try {
    expect(codexOAuthAvailable()).toBe(false);
    // 결정이 없으면 기존 경로 그대로 — 크레딧이 아니다.
    expect(billingRouteForProvider('openai-codex', 'gpt-5.6-terra')).not.toBe('credit');
    noteCodexBillingDecision('credits-allowed');
    expect(billingRouteForProvider('openai-codex', 'gpt-5.6-terra')).toBe('credit');
    logAgentTurnUsage('gpt-5.6-terra', {
      provider: 'openai', inputTokens: 1_000_000, outputTokens: 0,
    }, { providerName: 'openai-codex', site: 'codex-credit-billing-test' });
    const row = spy.mock.calls.find((call) =>
      call[0] === 'llm.usage'
      && call[1] === 'llm-usage'
      && (call[2] as { site?: string })?.site === 'codex-credit-billing-test');
    expect(row).toBeDefined();
    expect(row![2]).toMatchObject({ billing: 'credit', billingProvider: 'openai-codex' });
    expect((row![2] as { cost: unknown }).cost).toMatchObject({ kind: 'credit', usd: null });
  } finally {
    spy.mockRestore();
    _resetCodexBillingDecisionForTesting();
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(root, { recursive: true, force: true });
  }
});

async function observeDone(run: () => Promise<unknown>) {
  const done: Record<string, unknown>[] = [];
  const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
    if (category === 'llm.router.done' && event === 'streamLLM') done.push((data ?? {}) as Record<string, unknown>);
  });
  try {
    await run();
    return done;
  } finally {
    log.mockRestore();
  }
}

test('streamLLM always consumes streamChat usage, aggregates raw fields, and preserves callback fail-softness', async () => {
  let chatCalls = 0;
  let streamCalls = 0;
  const provider: LLMProvider = {
    name: 'grok',
    defaultModel: 'grok-4.6',
    available: () => true,
    async *chat() { chatCalls++; yield 'fallback'; },
    async *streamChat() {
      streamCalls++;
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 3, cacheReadInputTokens: 2 } };
      yield { type: 'usage', usage: { inputTokens: 8, outputTokens: 4, cacheCreationInputTokens: 1 } };
      yield { type: 'text', delta: 'answer' };
    },
  };
  const usages: number[] = [];
  const chunks: string[] = [];
  let withCallback = '';
  let withoutCallback = '';
  const done = await observeDone(async () => {
    withCallback = await streamLLM([{ role: 'user', content: 'question' }], (delta) => chunks.push(delta), {
      provider,
      onUsage: ({ inputTokens }) => {
        usages.push(inputTokens ?? 0);
        throw new Error('telemetry unavailable');
      },
    });
    withoutCallback = await streamLLM([{ role: 'user', content: 'question' }], () => {}, { provider });
  });

  expect(withCallback).toBe('answer');
  expect(withoutCallback).toBe('answer');
  expect(usages).toEqual([12, 8]);
  expect(chunks).toEqual(['answer']);
  expect(chatCalls).toBe(0);
  expect(streamCalls).toBe(2);
  expect(done).toHaveLength(2);
  expect(done.map((entry) => entry.usage)).toEqual([
    { inputTokens: 20, outputTokens: 7, cacheReadInputTokens: 2, cacheCreationInputTokens: 1 },
    { inputTokens: 20, outputTokens: 7, cacheReadInputTokens: 2, cacheCreationInputTokens: 1 },
  ]);
});

test('streamLLM retains chat fallback and observes usage as unmeasured without streamChat', async () => {
  let chatCalls = 0;
  const provider: LLMProvider = {
    name: 'grok',
    defaultModel: 'grok-4.6',
    available: () => true,
    async *chat() { chatCalls++; yield 'fallback'; },
  };
  let text = '';
  const done = await observeDone(async () => {
    text = await streamLLM([{ role: 'user', content: 'question' }], () => {}, { provider });
  });

  expect(text).toBe('fallback');
  expect(chatCalls).toBe(1);
  expect(done).toHaveLength(1);
  expect(done[0]?.usage).toBe('unmeasured');
});

test('streamLLM preserves an injected unregistered provider at the streaming boundary', async () => {
  const provider: LLMProvider = {
    name: 'injected-test-provider',
    defaultModel: 'injected-model',
    available: () => true,
    async *chat() { yield 'injected'; },
  };

  await expect(streamLLM([{ role: 'user', content: 'question' }], () => {}, { provider }))
    .resolves.toBe('injected');
});

test('streamLLM reroutes an incompatible Codex provider and Grok model before streaming', async () => {
  const codex = PROVIDERS['openai-codex']!;
  const grok = PROVIDERS.grok!;
  const originalCodexStream = codex.streamChat;
  const originalGrokStream = grok.streamChat;
  let codexCalls = 0;
  let receivedModel = '';
  codex.streamChat = async function* () { codexCalls++; yield { type: 'text', delta: 'wrong-provider' }; };
  grok.streamChat = async function* (_messages, opts) {
    receivedModel = opts?.model ?? '';
    yield { type: 'text', delta: 'rerouted' };
  };
  try {
    const text = await streamLLM([{ role: 'user', content: 'question' }], () => {}, {
      provider: codex,
      model: 'grok-4.6',
    });
    expect(text).toBe('rerouted');
    expect(codexCalls).toBe(0);
    expect(receivedModel).toBe('grok-4.6');
  } finally {
    codex.streamChat = originalCodexStream;
    grok.streamChat = originalGrokStream;
  }
});

test('streamLLMWithTools reroutes an incompatible Codex provider and Grok model before streaming', async () => {
  const codex = PROVIDERS['openai-codex']!;
  const grok = PROVIDERS.grok!;
  const originalCodexStream = codex.streamChat;
  const originalGrokStream = grok.streamChat;
  let codexCalls = 0;
  let receivedModel = '';
  codex.streamChat = async function* () { codexCalls++; yield { type: 'text', delta: 'wrong-provider' }; };
  grok.streamChat = async function* (_messages, opts) {
    receivedModel = opts?.model ?? '';
    yield { type: 'text', delta: 'rerouted-tools' };
  };
  try {
    const text = await streamLLMWithTools(
      [{ role: 'user', content: 'question' }],
      { onText() {}, dispatchTool: async () => 'unused' },
      { provider: codex, model: 'grok-4.6', tools: [{ name: 'unused', description: 'unused', parameters: { type: 'object', properties: {} } }] },
    );
    expect(text).toBe('rerouted-tools');
    expect(codexCalls).toBe(0);
    expect(receivedModel).toBe('grok-4.6');
  } finally {
    codex.streamChat = originalCodexStream;
    grok.streamChat = originalGrokStream;
  }
});

test('streamLLMWithTools preserves compatible provider/model pairs before streaming', async () => {
  const grok = PROVIDERS.grok!;
  const originalGrokStream = grok.streamChat;
  let receivedModel = '';
  grok.streamChat = async function* (_messages, opts) {
    receivedModel = opts?.model ?? '';
    yield { type: 'text', delta: 'compatible' };
  };
  try {
    const text = await streamLLMWithTools(
      [{ role: 'user', content: 'question' }],
      { onText() {}, dispatchTool: async () => 'unused' },
      { provider: grok, model: 'grok-4.6', tools: [{ name: 'unused', description: 'unused', parameters: { type: 'object', properties: {} } }] },
    );
    expect(text).toBe('compatible');
    expect(receivedModel).toBe('grok-4.6');
  } finally {
    grok.streamChat = originalGrokStream;
  }
});

test('streamLLMWithTools sanitizes provider tool names and restores the original dispatch/history names', async () => {
  const originals = ['xcodebuild.session_show_defaults', 'xcodebuild_session_show_defaults', 'aside:repl'];
  const requests: Array<{ names: string[]; choice?: unknown; priorToolName?: string }> = [];
  const dispatched: string[] = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'tool-name-contract-test',
    defaultModel: 'test-model',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat(messages, opts) {
      calls++;
      const tools = opts?.tools ?? [];
      const previousTool = messages.flatMap((message) => Array.isArray(message.content)
        ? message.content.filter((block) => block.type === 'tool_use')
        : []).at(-1);
      requests.push({
        names: tools.map((tool) => tool.name),
        choice: opts?.toolChoice,
        ...(previousTool?.type === 'tool_use' ? { priorToolName: previousTool.name } : {}),
      });
      if (calls === 1) {
        yield { type: 'tool_call', id: 'call-unsafe-name', name: tools[0]!.name, args: { key: 'value' } };
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };

  const result = await streamLLMWithTools(
    [{ role: 'user', content: 'show defaults' }],
    {
      onText() {},
      dispatchTool: async (name, args) => {
        dispatched.push(name);
        expect(args).toEqual({ key: 'value' });
        return 'tool result';
      },
    },
    {
      provider,
      model: 'test-model',
      tools: originals.map((name) => ({ name, description: name, parameters: { type: 'object', properties: {} } })),
      toolChoice: { name: originals[0]! },
      maxTurns: 2,
    },
  );

  expect(result).toBe('done');
  expect(dispatched).toEqual([originals[0]]);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.names).toHaveLength(3);
    expect(request.names.every((name) => /^[a-zA-Z0-9_-]+$/.test(name))).toBe(true);
    expect(new Set(request.names).size).toBe(3);
  }
  expect(requests[0]?.choice).toEqual({ name: requests[0]?.names[0] });
  expect(requests[1]?.priorToolName).toBe(requests[0]?.names[0]);
});

test('skill_exec tool_result carries the complete output string to the parent model', async () => {
  const finalResponse = Array.from({ length: 320 }, (_, index) => `Section ${index + 1}: ${'full finding '.repeat(12)}`).join('\n');
  let calls = 0;
  let followupMessages: LLMMessage[] = [];
  const provider: LLMProvider = {
    name: 'skill-exec-result-contract-test',
    defaultModel: 'test-model',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat(messages, opts) {
      calls++;
      if (calls === 1) {
        yield { type: 'tool_call', id: 'skill-exec-full-result', name: opts?.tools?.[0]?.name ?? 'skill_exec', args: { skill: 'omni-digest', task: 'run' } };
        return;
      }
      followupMessages = messages;
      yield { type: 'text', delta: 'synthesized' };
    },
  };

  await streamLLMWithTools(
    [{ role: 'user', content: 'Use the subrun report.' }],
    {
      onText() {},
      dispatchTool: async () => ({ skill: 'omni-digest', ok: true, output: finalResponse }),
    },
    {
      provider,
      model: 'test-model',
      tools: [{ name: 'skill_exec', description: 'run skill', parameters: { type: 'object', properties: {} } }],
      maxTurns: 2,
    },
  );

  const toolResult = followupMessages
    .flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((block) => block.type === 'tool_result');
  expect(toolResult?.type === 'tool_result' ? toolResult.content : undefined).toBe(finalResponse);
});

test('streamLLMWithTools applies firstTurnTools only to routing and restores full tools afterward', async () => {
  const requests: string[][] = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'first-turn-tools-contract-test',
    defaultModel: 'test-model',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat(_messages, opts) {
      calls++;
      requests.push((opts?.tools ?? []).map((tool) => tool.name));
      if (calls === 1) {
        yield { type: 'tool_call', id: 'skill-route', name: 'skill_exec', args: { skill: 'omni-crawl' } };
        return;
      }
      if (calls === 2) {
        yield { type: 'tool_call', id: 'followup-search', name: 'WebSearch', args: { query: 'follow-up' } };
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };
  const dispatched: string[] = [];
  const result = await streamLLMWithTools([{ role: 'user', content: 'run skill then follow up' }], {
    onText() {},
    dispatchTool: async (name) => { dispatched.push(name); return 'ok'; },
  }, {
    provider,
    model: 'test-model',
    tools: [
      { name: 'skill_exec', description: 'run skill', parameters: { type: 'object', properties: {} } },
      { name: 'WebSearch', description: 'search', parameters: { type: 'object', properties: {} } },
    ],
    firstTurnTools: [
      { name: 'skill_exec', description: 'run skill', parameters: { type: 'object', properties: {} } },
    ],
    toolChoice: { name: 'skill_exec' },
    maxTurns: 3,
  });
  expect(result).toBe('done');
  expect(requests).toEqual([['skill_exec'], ['skill_exec', 'WebSearch'], ['skill_exec', 'WebSearch']]);
  expect(dispatched).toEqual(['skill_exec', 'WebSearch']);
});

test('skill_exec failure tool_result preserves its error for the parent model', async () => {
  let calls = 0;
  let followupMessages: LLMMessage[] = [];
  const failure = {
    skill: 'omni-digest',
    ok: false,
    output: '',
    error: 'skill run finished without a final assistant response',
  };
  const provider: LLMProvider = {
    name: 'skill-exec-failure-contract-test',
    defaultModel: 'test-model',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat(messages, opts) {
      calls++;
      if (calls === 1) {
        yield { type: 'tool_call', id: 'skill-exec-failure', name: opts?.tools?.[0]?.name ?? 'skill_exec', args: { skill: 'omni-digest', task: 'run' } };
        return;
      }
      followupMessages = messages;
      yield { type: 'text', delta: 'explained failure' };
    },
  };

  await streamLLMWithTools(
    [{ role: 'user', content: 'Use the subrun report.' }],
    {
      onText() {},
      dispatchTool: async () => failure,
    },
    {
      provider,
      model: 'test-model',
      tools: [{ name: 'skill_exec', description: 'run skill', parameters: { type: 'object', properties: {} } }],
      maxTurns: 2,
    },
  );

  const toolResult = followupMessages
    .flatMap((message) => Array.isArray(message.content) ? message.content : [])
    .find((block) => block.type === 'tool_result');
  expect(toolResult?.type === 'tool_result' ? toolResult.content : undefined).toBe(JSON.stringify(failure));
});

test('same-error retry guard permits repaired inputs and distinct tasks, and logs once per tool loop', async () => {
  const sequence = [
    ['SelfImplement', { goalFile: 'missing/GOAL-a.md' }],
    ['SelfImplement', { goalFile: 'missing/GOAL-a.md' }],
    ['SelfImplement', { goalFile: 'missing/GOAL-a.md' }],
    ['SelfImplement', { goalFile: 'valid/GOAL-fixed.md' }],
    ['SelfImplement', { goalFile: 'bad/GOAL-b.md' }],
    ['SelfImplement', { goalFile: 'bad/GOAL-c.md' }],
    ['SelfImplement', { goalFile: 'bad/GOAL-c.md' }],
    ['AgentOutput', { taskId: 'failed-task' }],
    ['AgentOutput', { taskId: 'failed-task' }],
    ['AgentOutput', { taskId: 'other-task' }],
    ['Probe', { key: 'repeat-failure' }],
    ['Probe', { key: 'repeat-failure' }],
    ['Probe', { key: 'repeat-failure' }],
    ['Probe', { key: 'recovery' }],
  ] as const;
  const dispatched: Array<[string, Record<string, unknown>]> = [];
  let repeatEventCount = 0;
  const repeatEvents = spyOn(debug, 'log').mockImplementation((category, event) => {
    if (category === 'llm.router' && event === 'tool-error-repeat-blocked') repeatEventCount++;
  });
  const provider: LLMProvider = {
    name: 'same-error-retry-guard-contract-test', defaultModel: 'test-model', available: () => true,
    async *chat() {},
    async *streamChat(_messages, opts) {
      if (dispatched.length === 0) {
        for (const [toolName, args] of sequence) {
          const exposedName = opts?.tools?.find((tool) => tool.name === toolName)?.name;
          yield { type: 'tool_call', id: `retry-guard-${dispatched.length}-${toolName}`, name: exposedName ?? toolName, args };
        }
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };
  try {
    await streamLLMWithTools([{ role: 'user', content: 'retry carefully' }], {
      onText() {},
      dispatchTool: async (name, args) => {
        dispatched.push([name, args]);
        if (name === 'SelfImplement') {
          return args.goalFile === 'valid/GOAL-fixed.md'
            ? { ok: true }
            : { isError: true, reason: 'SelfImplement goalFile preflight failed' };
        }
        if (name === 'AgentOutput') {
          return args.taskId === 'failed-task'
            ? { isError: true, output: 'AgentOutput: error · image wait failed' }
            : { output: 'AgentOutput: done', state: 'done' };
        }
        return args.key === 'repeat-failure'
          ? { isError: true, reason: 'Probe repeated failure' }
          : { ok: true };
      },
    }, {
      provider,
      model: 'test-model',
      tools: [
        { name: 'SelfImplement', description: 'start implementation', parameters: { type: 'object', properties: { goalFile: { type: 'string' } } } },
        { name: 'AgentOutput', description: 'retrieve a task', parameters: { type: 'object', properties: { taskId: { type: 'string' } } } },
        { name: 'Probe', description: 'successful recovery call', parameters: { type: 'object', properties: { key: { type: 'string' } } } },
      ],
      maxTurns: 3,
    });
    expect(dispatched.filter(([name]) => name === 'SelfImplement')).toHaveLength(5);
    expect(dispatched.filter(([name]) => name === 'AgentOutput')).toHaveLength(3);
    expect(dispatched.filter(([name]) => name === 'Probe')).toHaveLength(3);
    expect(dispatched.filter(([name, args]) => name === 'SelfImplement' && args.goalFile === 'missing/GOAL-a.md')).toHaveLength(2);
    expect(dispatched.filter(([name, args]) => name === 'SelfImplement' && args.goalFile === 'bad/GOAL-c.md')).toHaveLength(1);
    expect(dispatched.filter(([name, args]) => name === 'AgentOutput' && args.taskId === 'failed-task')).toHaveLength(2);
    expect(dispatched.filter(([name, args]) => name === 'Probe' && args.key === 'repeat-failure')).toHaveLength(2);
    expect(dispatched.some(([name, args]) => name === 'SelfImplement' && args.goalFile === 'valid/GOAL-fixed.md')).toBe(true);
    expect(dispatched.some(([name, args]) => name === 'AgentOutput' && args.taskId === 'other-task')).toBe(true);
    expect(repeatEventCount).toBe(1);
  } finally {
    repeatEvents.mockRestore();
  }
});

test('Anthropic request for Claude 5.5 includes interleaved-thinking beta', async () => {
  const originalKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const sent: { model: string; beta: string | null }[] = [];
  try {
    await withRealProviderFakeFetchDevice([{ url: '/v1/messages', method: 'POST', response: request => {
      const headers = new Headers(request.headers);
      sent.push({ model: JSON.parse(String(request.body)).model, beta: headers.get('anthropic-beta') });
      return new Response('data: {"type":"message_stop"}\n\n', { status: 200 });
    } }], async (device) => {
      for await (const _event of AnthropicProvider.streamChat!([{ role: 'user', content: 'hi' }], {
        model: 'claude-sonnet-5-5', promptCache: false,
      })) { /* consume the response */ }
      expect(sent).toHaveLength(1);
      expect(sent[0]?.model).toBe('claude-sonnet-5-5');
      expect(sent[0]?.beta?.split(',')).toContain('interleaved-thinking-2025-05-14');
      expect(device.calls()).toHaveLength(1);
    });
  } finally {
    if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalKey;
  }
});

// 🩸 2026-09-25 — 도구 루프 조립부가 reasoning 꺼진 adaptive 모델(claude-sonnet-5)에 temperature 를 보내 400.
import { anthropicTemperatureField } from './llm.js';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

test('adaptive thinking contract stays on 4.7+ and 5.x, not legacy 3.7/4.5', () => {
  for (const model of ['claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-4-7']) {
    expect(_usesAdaptiveThinkingForContractTest(model)).toBe(true);
  }
  for (const model of ['claude-3-7-sonnet', 'claude-sonnet-4-5-20250929', 'claude-3-5-haiku']) {
    expect(_usesAdaptiveThinkingForContractTest(model)).toBe(false);
  }
});

test('anthropic temperature field: adaptive models never get temperature, even with thinking off', () => {
  expect(anthropicTemperatureField('claude-sonnet-5', false, undefined)).toEqual({});
  expect(anthropicTemperatureField('claude-sonnet-5-6', false, undefined)).toEqual({});
  expect(anthropicTemperatureField('claude-opus-5-6', false, 0.7)).toEqual({});
  expect(anthropicTemperatureField('claude-opus-5', false, 0.7)).toEqual({});
  expect(anthropicTemperatureField('claude-sonnet-4-7', false, undefined)).toEqual({});
  expect(anthropicTemperatureField('claude-haiku-4-5-20251001', false, undefined)).toEqual({ temperature: 0.3 });
  expect(anthropicTemperatureField('claude-haiku-4-5-20251001', true, undefined)).toEqual({});
  expect(anthropicTemperatureField('claude-haiku-4-5-20251001', false, 0.9)).toEqual({ temperature: 0.9 });
});

// BACKLOG B7 — anthropic 기본 모델은 사다리 best(최신 Opus)에서 파생 · 옛 haiku 상수가 아니다(대표 09-25).
test('ANTHROPIC_MODEL defaults to the anthropic ladder best model (latest Opus), not the legacy haiku constant', () => {
  const env = { ...process.env };
  delete env.ANTHROPIC_MODEL;
  const r = Bun.spawnSync({
    cmd: [process.execPath, '-e', `import { ANTHROPIC_MODEL } from ${JSON.stringify(new URL('./config.ts', import.meta.url).href)}; import { lookupLlmTierSpec } from ${JSON.stringify(new URL('./model-tier/llm-tier-map.ts', import.meta.url).href)}; console.log(JSON.stringify({ got: ANTHROPIC_MODEL, want: lookupLlmTierSpec('anthropic', 'best').model }))`],
    env, stdout: 'pipe', stderr: 'pipe',
  });
  const { got, want } = JSON.parse(new TextDecoder().decode(r.stdout).trim());
  expect(got).toBe(want);
  expect(got).not.toContain('haiku');
});

async function runGpt6ToolCall(
  call: { name: string; args: Record<string, unknown> },
  options: {
    model?: string; maxTurns?: number; callsPerStream?: number; researchTurn?: boolean; flags?: Partial<Record<Gpt6CodexGuardId, boolean>>;
    /** 라운드마다 다른 호출(n번째 라운드 = sequence[n-1]) — 주면 call·callsPerStream 대신 쓴다. */
    sequence?: Array<{ name: string; args: Record<string, unknown> }>;
    /** true 를 돌려주면 그 dispatch 가 실패(throw)한다. */
    failDispatch?: (name: string, args: Record<string, unknown>) => boolean;
  } = {},
): Promise<{ result: string; toolResults: string[]; dispatches: number; toolBudgetExhaustions: number }> {
  let turn = 0;
  let dispatches = 0;
  let toolBudgetExhaustions = 0;
  const toolResults: string[] = [];
  const provider: LLMProvider = {
    name: 'gpt6-guard-test-provider',
    defaultModel: 'gpt-6-sol',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat() {
      if (options.sequence && turn < options.sequence.length) {
        const next = options.sequence[turn]!;
        turn++;
        yield { type: 'tool_call', id: `call-${turn}`, name: next.name, args: next.args };
        return;
      }
      if (!options.sequence && turn < (options.callsPerStream ?? 1)) {
        turn++;
        const args = call.name === 'Grep' && (options.callsPerStream ?? 1) > 1 && typeof call.args.pattern === 'string'
          ? { ...call.args, pattern: `${call.args.pattern}-${turn}` }
          : call.args;
        yield { type: 'tool_call', id: `call-${turn}`, name: call.name, args };
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };
  if (options.flags !== undefined) _setGpt6CodexGuardFlagsForTest(options.flags);
  try {
    const result = await streamLLMWithTools(
      [
        { role: 'system', content: `=== Collaboration guide (AGENTS.md @ .) ===\nAnchor text\n=== end AGENTS.md @ . ===` },
        { role: 'user', content: 'inspect' },
      ],
      {
        onText() {},
        onToolResult: ({ result }) => toolResults.push(String(result)),
        dispatchTool: async (name: string, args: Record<string, unknown>) => {
          dispatches++;
          if (options.failDispatch?.(name, args)) throw new Error(`${name}: ${String(args.pattern ?? "")} — No such file or directory`);
          return 'executed';
        },
      },
      {
        provider,
        model: options.model ?? 'gpt-6-sol',
        tools: [...new Set([call.name, ...(options.sequence ?? []).map((c) => c.name)])]
          .map((name) => ({ name, description: 'test tool', parameters: { type: 'object', properties: {} } })),
        maxTurns: options.maxTurns ?? 3,
        onToolBudgetExhausted: () => { toolBudgetExhaustions++; },
        researchTurn: options.researchTurn,
        slowToolTickMs: 60_000,
      },
    );
    return { result, toolResults, dispatches, toolBudgetExhaustions };
  } finally {
    if (options.flags !== undefined) _setGpt6CodexGuardFlagsForTest(undefined);
  }
}

test('GPT-6 anchor Read/Grep and literal Glob retain existing blocks while recording observations', async () => {
  const anchorPath = join(process.cwd(), 'AGENTS.md');
  const calls = [
    { name: 'Read', args: { file_path: anchorPath } },
    { name: 'Grep', args: { pattern: 'routing', glob: '**/AGENTS.md' } },
    { name: 'Glob', args: { pattern: 'src/llm.ts' } },
  ] as const;
  const guardIds = ['anchor-read', 'anchor-grep', 'literal-glob'] as const;
  expect(Object.values(getGpt6CodexGuardFlags()).every((enabled) => !enabled)).toBe(true);
  resetGpt6CodexGuardObservations();
  for (const call of calls) {
    const observed = await runGpt6ToolCall(call);
    expect(observed.dispatches).toBe(0);
  }
  const shadowStats = getGpt6CodexGuardStats();
  for (const id of guardIds) expect(shadowStats[id]).toEqual({ wouldBlock: 1, blocked: 1 });

  resetGpt6CodexGuardObservations();
  for (let index = 0; index < calls.length; index++) {
    const id = guardIds[index]!;
    const active = await runGpt6ToolCall(calls[index]!, { flags: { [id]: true } });
    expect(active.dispatches).toBe(0);
    expect(active.toolResults[0]).toContain(idleMessageForGuard(id));
    expect(getGpt6CodexGuardStats()[id]).toEqual({ wouldBlock: 1, blocked: 1 });
  }
});

function idleMessageForGuard(id: Gpt6CodexGuardId): string {
  if (id === 'anchor-read') return 'ANCHOR READ BLOCKED';
  if (id === 'anchor-grep') return 'ANCHOR GREP BLOCKED';
  return 'LITERAL-PATH GLOB BLOCKED';
}

test('GPT-6 exploration budget retains existing rejection through streamLLMWithTools', async () => {
  resetGpt6CodexGuardObservations();
  const shadow = await runGpt6ToolCall(
    { name: 'Grep', args: { pattern: 'candidate', path: 'src', output_mode: 'content' } },
    { maxTurns: 8, callsPerStream: 4 },
  );
  expect(shadow.dispatches).toBe(2);
  expect(getGpt6CodexGuardStats()['exploration-budget']).toEqual({ wouldBlock: 1, blocked: 1 });

  resetGpt6CodexGuardObservations();
  const enabled = await runGpt6ToolCall(
    { name: 'Grep', args: { pattern: 'candidate', path: 'src', output_mode: 'content' } },
    { maxTurns: 8, callsPerStream: 4, flags: { 'exploration-budget': true, 'search-only-streak': false } },
  );
  expect(enabled.dispatches).toBe(2);
  expect(enabled.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(true);
  expect(getGpt6CodexGuardStats()['exploration-budget']).toEqual({ wouldBlock: 1, blocked: 1 });
});

test('exploration budget counts only successful search rounds — failed/errored rounds do not burn it', async () => {
  const flags = { 'exploration-budget': true, 'search-only-streak': false } as const;
  const grep = (i: number) => ({ name: 'Grep', args: { pattern: `missing-${i}`, path: `~/nowhere-${i}`, output_mode: 'content' } });
  const failing = await runGpt6ToolCall(grep(0), {
    maxTurns: 10, flags, sequence: [grep(1), grep(2), grep(3), grep(4), grep(5)], failDispatch: () => true,
  });
  expect(failing.dispatches).toBe(5);
  expect(failing.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(false);
});

test('exploration budget never blocks a Read and resets on it', async () => {
  const flags = { 'exploration-budget': true, 'search-only-streak': false } as const;
  const grep = (i: number) => ({ name: 'Grep', args: { pattern: `found-${i}`, path: 'src', output_mode: 'content' } });
  const read = (file: string) => ({ name: 'Read', args: { file_path: join(process.cwd(), file) } });
  // 검색 두 라운드 뒤 Read 두 라운드(검색이 돌려준 경로) → 다시 검색 두 라운드 · 아무것도 막히지 않는다.
  const run = await runGpt6ToolCall(grep(0), {
    maxTurns: 12, flags,
    sequence: [grep(1), grep(2), read('src/llm.ts'), read('src/config.ts'), grep(3), grep(4)],
  });
  expect(run.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(false);
  expect(run.dispatches).toBe(6);
  // 대조: 같은 수의 연속 검색 라운드는 여전히 예산에 걸린다.
  const searches = await runGpt6ToolCall(grep(0), { maxTurns: 12, flags, sequence: [grep(1), grep(2), grep(3), grep(4), grep(5), grep(6)] });
  expect(searches.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(true);
});

test('research turn completes multiple discovery rounds without the early GPT-6 exploration block', async () => {
  const call = { name: 'Grep', args: { pattern: 'candidate', path: 'src', output_mode: 'content' } };
  const ordinary = await runGpt6ToolCall(call, { maxTurns: 8, callsPerStream: 4, flags: { 'exploration-budget': true, 'search-only-streak': false } });
  const research = await runGpt6ToolCall(call, { maxTurns: 8, callsPerStream: 4, researchTurn: true, flags: { 'exploration-budget': true, 'search-only-streak': false } });
  expect(ordinary.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(true);
  expect(research.toolResults.some((result) => result.includes('EXPLORATION BUDGET EXHAUSTED'))).toBe(false);
  expect(research.dispatches).toBeGreaterThan(ordinary.dispatches);
});

test('GPT-6 max-turn synthesis retains existing budget boundary', async () => {
  resetGpt6CodexGuardObservations();
  const shadow = await runGpt6ToolCall(
    { name: 'Bash', args: { command: 'printf one' } },
    { maxTurns: 10, callsPerStream: 10 },
  );
  expect(shadow.dispatches).toBe(8);
  expect(getGpt6CodexGuardStats()['max-turns']).toEqual({ wouldBlock: 2, blocked: 2 });

  resetGpt6CodexGuardObservations();
  const enabled = await runGpt6ToolCall(
    { name: 'Bash', args: { command: 'printf one' } },
    { maxTurns: 10, callsPerStream: 10, flags: { 'max-turns': true, 'force-synthesis': false } },
  );
  expect(enabled.dispatches).toBe(8);
  expect(enabled.toolResults.some((result) => result.includes('tool-loop budget exhausted'))).toBe(true);
  expect(getGpt6CodexGuardStats()['max-turns']).toEqual({ wouldBlock: 2, blocked: 2 });
});

test('the tool router signals a spent allowance once and leaves ordinary completion alone', async () => {
  const call = { name: 'Bash', args: { command: 'printf one' } };
  const capped = await runGpt6ToolCall(call, {
    maxTurns: 10, callsPerStream: 10, flags: { 'max-turns': true, 'force-synthesis': false },
  });
  expect(capped.result).toContain('[SYNTHESIS IGNORED]');
  expect(capped.toolBudgetExhaustions).toBe(1);

  const lastTurn = await runGpt6ToolCall(call, { maxTurns: 1, flags: { 'force-synthesis': false } });
  expect(lastTurn.result).toContain('[NO FINAL SYNTHESIS]');
  expect(lastTurn.toolBudgetExhaustions).toBe(1);

  const normal = await runGpt6ToolCall(call);
  expect(normal.result).toContain('done');
  expect(normal.toolBudgetExhaustions).toBe(0);
});

test('legacy Codex anchor Read blocking remains active independently of GPT-6 flags', async () => {
  resetGpt6CodexGuardObservations();
  const result = await runGpt6ToolCall(
    { name: 'Read', args: { file_path: join(process.cwd(), 'AGENTS.md') } },
    { model: 'gpt-5.4-codex' },
  );
  expect(result.dispatches).toBe(0);
  expect(result.toolResults[0]).toContain('ANCHOR READ BLOCKED');
  expect(getGpt6CodexGuardStats()['anchor-read']).toEqual({ wouldBlock: 0, blocked: 0 });
});

test('GPT-6 guard flags leave the ordinary GPT family tool behavior unchanged', async () => {
  resetGpt6CodexGuardObservations();
  const result = await runGpt6ToolCall(
    { name: 'Glob', args: { pattern: 'src/llm.ts' } },
    { model: 'gpt-4o' },
  );
  expect(result.dispatches).toBe(1);
  expect(result.result).toBe('done');
  expect(getGpt6CodexGuardStats()['literal-glob']).toEqual({ wouldBlock: 0, blocked: 0 });
});

// MODEL-FAMILY-GPT6-GUARDS-FU-COUNTERS — counters vs. events through the production
// streamLLMWithTools entry. `wouldBlock` = the guard predicate held this turn;
// `blocked` = the guard actually stopped/rejected (grace burn and arming are not blocks).
async function runGpt6GuardStream(options: {
  user: string;
  dispatchResult: string;
  callsPerStream: number;
  maxTurns?: number;
  flags?: Partial<Record<Gpt6CodexGuardId, boolean>>;
  synthesisText?: string;
  call?: { name: string; args: Record<string, unknown> };
}): Promise<{ result: string; events: Array<{ event: string; data: Record<string, unknown> }> }> {
  let turn = 0;
  const call = options.call ?? { name: 'Read', args: { file_path: 'src/llm.ts' } };
  const provider: LLMProvider = {
    name: 'gpt6-guard-counter-test-provider',
    defaultModel: 'gpt-6-sol',
    available: () => true,
    async *chat() { yield options.synthesisText ?? ''; },
    async *streamChat() {
      if (turn < options.callsPerStream) {
        turn++;
        yield { type: 'tool_call', id: `call-${turn}`, name: call.name, args: { ...call.args, offset: turn } };
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const spy = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: unknown) => {
    if (category === 'llm.router') events.push({ event, data: (data ?? {}) as Record<string, unknown> });
  }) as typeof debug.log);
  if (options.flags !== undefined) _setGpt6CodexGuardFlagsForTest(options.flags);
  try {
    const result = await streamLLMWithTools(
      [{ role: 'user', content: options.user }],
      { onText() {}, dispatchTool: async () => options.dispatchResult },
      {
        provider,
        model: 'gpt-6-sol',
        tools: [{ name: call.name, description: 'test tool', parameters: { type: 'object', properties: {} } }],
        maxTurns: options.maxTurns ?? 12,
        slowToolTickMs: 60_000,
      },
    );
    return { result, events };
  } finally {
    spy.mockRestore();
    if (options.flags !== undefined) _setGpt6CodexGuardFlagsForTest(undefined);
  }
}

const UNPARSED_AUTO_NARROWED = '[AUTO-NARROWED] partial window only';
const PARSED_AUTO_NARROWED = '[AUTO-NARROWED] Read(file_path="src/llm.ts")\n12  const value = computeValue();';
const INSPECT_FLAGS = { 'inspect-budget': true, 'followup-hard-stop': true } as const;

function eventNames(events: Array<{ event: string }>): string[] {
  return events.map((e) => e.event);
}

test('MODEL-FAMILY-GPT6-GUARDS-FU-COUNTERS: streamLLMWithTools connects orchestration id to blocked guard counters and event', async () => {
  resetGpt6CodexGuardObservations();
  const spy = spyOn(debug, 'log').mockImplementation((() => {}) as typeof debug.log);
  try {
    const { events } = await runGpt6GuardStream({
      user: 'inspect the module layout', dispatchResult: UNPARSED_AUTO_NARROWED, callsPerStream: 4, flags: INSPECT_FLAGS,
    });
    const records = events.filter((record) => record.event === 'streamLLMWithTools' || record.event === 'tool-loop.followup-hard-stop.guard-observed' || record.event === 'tool-loop.inspect-synthesis-phase.codex-immediate-stop');
    const entry = records.find((record) => record.event === 'streamLLMWithTools');
    const guard = records.filter((record) => record.event === 'tool-loop.followup-hard-stop.guard-observed').at(-1);
    const stop = records.find((record) => record.event === 'tool-loop.inspect-synthesis-phase.codex-immediate-stop');
    expect(entry?.data.orchestrationId).toEqual(expect.any(String));
    expect(guard?.data.orchestrationId).toBe(entry?.data.orchestrationId);
    expect(guard?.data).toMatchObject({ guard: 'followup-hard-stop', wouldBlock: 2, blocked: 1 });
    expect(stop?.data.orchestrationId).toBe(entry?.data.orchestrationId);
    expect(getGpt6CodexGuardStats()['followup-hard-stop']).toEqual({ wouldBlock: 2, blocked: 1 });
  } finally {
    spy.mockRestore();
    _setGpt6CodexGuardFlagsForTest(undefined);
  }
});

test('GPT-6 followup-hard-stop: grace>0 burn records wouldBlock without blocked', async () => {
  resetGpt6CodexGuardObservations();
  const { events } = await runGpt6GuardStream({
    user: 'inspect the module layout', dispatchResult: UNPARSED_AUTO_NARROWED, callsPerStream: 3, flags: INSPECT_FLAGS,
  });
  const names = eventNames(events);
  expect(names).toContain('tool-loop.inspect-synthesis-phase.codex-grace-burned');
  expect(names).not.toContain('tool-loop.inspect-synthesis-phase.codex-immediate-stop');
  expect(getGpt6CodexGuardStats()['followup-hard-stop']).toEqual({ wouldBlock: 1, blocked: 0 });
});

test('GPT-6 followup-hard-stop: grace=0 immediate stop is the only blocked increment', async () => {
  resetGpt6CodexGuardObservations();
  const { events } = await runGpt6GuardStream({
    user: 'inspect the module layout', dispatchResult: UNPARSED_AUTO_NARROWED, callsPerStream: 4, flags: INSPECT_FLAGS,
  });
  const names = eventNames(events);
  expect(names.filter((n) => n === 'tool-loop.inspect-synthesis-phase.codex-grace-burned')).toHaveLength(1);
  expect(names.filter((n) => n === 'tool-loop.inspect-synthesis-phase.codex-immediate-stop')).toHaveLength(1);
  expect(getGpt6CodexGuardStats()['followup-hard-stop']).toEqual({ wouldBlock: 2, blocked: 1 });
});

test('GPT-6 inspect-budget execution: arming is wouldBlock only, never blocked', async () => {
  resetGpt6CodexGuardObservations();
  const { events } = await runGpt6GuardStream({
    user: 'debug the crash in the module', dispatchResult: PARSED_AUTO_NARROWED, callsPerStream: 2, flags: INSPECT_FLAGS,
  });
  const armed = events.filter((e) => e.event === 'tool-loop.inspect-synthesis-armed');
  expect(armed).toHaveLength(1);
  expect(armed[0]!.data.reason).toBe('codex-inspect-budget-execution');
  expect(getGpt6CodexGuardStats()['inspect-budget']).toEqual({ wouldBlock: 1, blocked: 0 });
});

test('GPT-6 force-synthesis: unmet (natural end · empty synthesis) vs met events match counters', async () => {
  resetGpt6CodexGuardObservations();
  const natural = await runGpt6GuardStream({
    user: 'run it', dispatchResult: 'ok', callsPerStream: 1, call: { name: 'Bash', args: { command: 'printf one' } },
  });
  expect(eventNames(natural.events)).not.toContain('tool-loop.force-synthesis-pass.emitted');
  expect(eventNames(natural.events)).not.toContain('tool-loop.synthesis-ignored.hard-stop');
  expect(getGpt6CodexGuardStats()['force-synthesis']).toEqual({ wouldBlock: 0, blocked: 0 });

  resetGpt6CodexGuardObservations();
  const empty = await runGpt6GuardStream({
    user: 'run it', dispatchResult: 'ok', callsPerStream: 10, maxTurns: 10, synthesisText: 'short',
    call: { name: 'Bash', args: { command: 'printf one' } },
  });
  // max-turns synthesis phase hard-stops first (legacy-active) → W5-E force-synthesis on that hard stop.
  const emptyEnd = empty.events.find((e) => e.event === 'tool-loop.synthesis-ignored.hard-stop');
  expect(emptyEnd?.data.forceSynthesisAttempted).toBe(true);
  expect(eventNames(empty.events)).not.toContain('tool-loop.force-synthesis-pass.emitted');
  expect(getGpt6CodexGuardStats()['force-synthesis']).toEqual({ wouldBlock: 1, blocked: 1 });

  resetGpt6CodexGuardObservations();
  const met = await runGpt6GuardStream({
    user: 'run it', dispatchResult: 'ok', callsPerStream: 10, maxTurns: 10,
    synthesisText: 'A substantive synthesized final answer that is comfortably longer than fifty characters.',
    call: { name: 'Bash', args: { command: 'rg --files src' } },
  });
  expect(eventNames(met.events)).toContain('tool-loop.force-synthesis-pass.emitted');
  expect(eventNames(met.events)).not.toContain('tool-loop.synthesis-ignored.hard-stop');
  expect(getGpt6CodexGuardStats()['force-synthesis']).toEqual({ wouldBlock: 1, blocked: 1 });

  // TOOL-LOOP-SHELL-WORK-NOT-SEARCH — the same number of shell steps that do work run to the model's own end.
  for (const command of ['cat src/llm.ts', 'cd src && bun test ./llm.test.ts', 'git commit -m "fix"']) {
    const working = await runGpt6GuardStream({
      user: 'implement it', dispatchResult: 'ok', callsPerStream: 6, maxTurns: 12, call: { name: 'Bash', args: { command } },
      synthesisText: 'A substantive synthesized final answer that is comfortably longer than fifty characters.',
    });
    expect(eventNames(working.events)).not.toContain('tool-loop.force-synthesis-pass.emitted');
    expect(working.result).toBe('done');
  }
});

// Scope note: the GPT-6 guard counters are module-level (process-global). Two streams running
// concurrently in one process add into the SAME tally — there is no per-stream / per-run split.
test('GPT-6 guard counters are process-global: concurrent streams aggregate into one tally', async () => {
  resetGpt6CodexGuardObservations();
  await Promise.all([1, 2].map(() => runGpt6GuardStream({
    user: 'debug the crash in the module', dispatchResult: PARSED_AUTO_NARROWED, callsPerStream: 2, flags: INSPECT_FLAGS,
  })));
  expect(getGpt6CodexGuardStats()['inspect-budget']).toEqual({ wouldBlock: 2, blocked: 0 });
});

test('streamLLMWithTools carries request compaction into canonical history for the next provider round', async () => {
  const requests: string[][] = [];
  let calls = 0;
  const provider: LLMProvider = {
    name: 'request-compaction-history-test',
    defaultModel: 'test-model',
    available: () => true,
    async *chat() { yield 'unused'; },
    async *streamChat(messages, opts) {
      calls++;
      requests.push(messages.map((message) => typeof message.content === 'string'
        ? message.content
        : JSON.stringify(message.content)));
      if (calls === 1) {
        const guard = opts?.requestSizeGuard;
        expect(guard).toBeDefined();
        const compacted = await guard!.compactMessages(messages, {
          provider: provider.name, requestChars: 600_000, maxChars: 400_000,
        });
        expect(compacted).toBeDefined();
        messages.splice(0, messages.length, ...compacted!.messages);
        guard!.onCompacted?.(messages);
        yield { type: 'tool_call', id: 'call-read', name: 'read_file', args: { path: 'x' } };
        return;
      }
      yield { type: 'text', delta: 'done' };
    },
  };

  const result = await streamLLMWithTools(
    [{ role: 'user', content: `large history ${'x'.repeat(500_000)}` }],
    { onText() {}, dispatchTool: async () => 'tool evidence' },
    {
      provider,
      model: 'test-model',
      tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } }],
      requestSizeGuard: {
        maxChars: 400_000,
        compactMessages: async () => ({ messages: [{ role: 'user', content: 'persistent compact summary' }], reason: 'test-compact' }),
      },
    },
  );

  expect(result).toBe('done');
  expect(requests).toHaveLength(2);
  expect(requests[0]![0]).toContain('large history');
  expect(requests[1]!.join('\n')).toContain('persistent compact summary');
  expect(requests[1]!.join('\n')).not.toContain('large history');
  expect(requests[1]!.join('\n')).toContain('tool evidence');
});

// Provider wire expectations run with a fake HTTP transport, not the gate's default fake LLM.
let previousWireMode: string | undefined;
beforeEach(() => { previousWireMode = process.env.ELANOUS_LLM_MODE; process.env.ELANOUS_LLM_MODE = 'real'; });
afterEach(() => {
  if (previousWireMode === undefined) delete process.env.ELANOUS_LLM_MODE;
  else process.env.ELANOUS_LLM_MODE = previousWireMode;
});

test('SOLAR-OPTIMIZE bounds native tools by catalog output and preserves structured caller settings', async () => {
  const spec = [...getCatalog().models.values()].find(entry => isSolarPro4Model(entry.id))!;
  const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false };
  const tool = { name: 'lookup', description: '도시 조회', parameters: { ...schema, $comment: 'author note' } };
  const format = { type: 'json_schema' as const, json_schema: { name: 'city', strict: true as const, schema } };
  const messages = [{ role: 'user' as const, content: '서울을 조회해 주세요.' }];
  await withRealProviderFakeFetchDevice([{
    url: OPENROUTER_API_URL, method: 'POST',
    response: () => new Response('data: {"choices":[{"delta":{"content":"서울"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
  }], async device => {
    const config = getUserConfig();
    const provider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: 'openrouter', model: spec.id, apiKey: 'simulation-only', reasoningLevel: undefined } });
    for await (const _ of provider.streamChat!(messages, { maxTokens: spec.contextSize, tools: [tool] })) {}
    for await (const _ of provider.streamChat!(messages, { responseFormat: format, reasoningEffort: 'high' })) {}
    const longInput = '서울'.repeat(spec.contextSize! - spec.outputMaxTokens!);
    for await (const _ of provider.streamChat!([{ role: 'user', content: longInput }], {
      maxTokens: spec.outputMaxTokens, responseFormat: format,
    })) {}
    const requests = device.calls().map(call => JSON.parse(call.body!));
    const longRequest = requests.pop();
    expect(longRequest.max_tokens).toBeGreaterThan(0);
    expect(longRequest.max_tokens).toBeLessThan(spec.outputMaxTokens!);
    expect(longRequest).not.toHaveProperty('reasoning');
    expect(tool.parameters.$comment).toBe('author note');
    expect(requests).toEqual([
      expect.objectContaining({ max_tokens: spec.outputMaxTokens, tools: [{ type: 'function', function: { ...tool, parameters: schema } }] }),
      expect.objectContaining({ response_format: format, reasoning: { effort: 'high' } }),
    ]);
    expect(requests.at(0)).not.toHaveProperty('reasoning');
    expect(requests.at(-1)).not.toHaveProperty('max_tokens');
  });
});

test('SOLAR-OPTIMIZE overload failover uses configured fallbackChain instead of unconfigured grok in streamLLM and streamLLMWithTools', async () => {
  const savedOpenRouter = PROVIDERS.openrouter;
  const savedGlm = PROVIDERS.glm;
  const savedGrok = PROVIDERS.grok;
  const spec = [...getCatalog().models.values()].find(entry => isSolarPro4Model(entry.id))!;
  const calls: string[] = [];

  try {
    setUserConfigOverlay((config) => ({
      ...config,
      llm: { ...config.llm, provider: 'openrouter', model: spec.id, fallbackChain: ['zai'] },
    }));
    PROVIDERS.openrouter = {
      name: 'openrouter',
      defaultModel: spec.id,
      available: () => true,
      async *chat() {},
      async *streamChat() {
        calls.push('openrouter');
        throw new OverloadFailoverError({
          provider: 'openrouter',
          status: 503,
          kind: 'overloaded',
          streak: 3,
          cause: new Error('overloaded'),
        });
      },
    };
    PROVIDERS.glm = {
      ...testFakeLlmProvider,
      name: 'glm',
      defaultModel: 'glm-5.3',
      available: () => true,
      async *chat() {
        calls.push('glm');
        yield 'glm-ok';
      },
      async *streamChat(): AsyncGenerator<LLMStreamEvent, void, unknown> {
        calls.push('glm');
        yield { type: 'text', delta: 'glm-ok' };
        yield { type: 'finish', reason: 'stop' };
      },
    };
    PROVIDERS.grok = {
      ...testFakeLlmProvider,
      name: 'grok',
      defaultModel: 'grok-4',
      available: () => true,
      async *chat() {
        calls.push('grok');
        yield 'grok-unexpected';
      },
      async *streamChat(): AsyncGenerator<LLMStreamEvent, void, unknown> {
        calls.push('grok');
        yield { type: 'text', delta: 'grok-unexpected' };
        yield { type: 'finish', reason: 'stop' };
      },
    };

    const text = await streamLLM([{ role: 'user', content: 'hi' }], () => {}, {
      initialProvider: PROVIDERS.openrouter,
      model: spec.id,
    });
    expect(text).toBe('glm-ok');
    expect(calls).toEqual(['openrouter', 'glm']);

    calls.length = 0;
    const toolText = await streamLLMWithTools(
      [{ role: 'user', content: 'hi' }],
      { onText() {}, dispatchTool: async () => '' },
      {
        initialProvider: PROVIDERS.openrouter,
        model: spec.id,
        tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }],
      },
    );
    expect(toolText).toBe('glm-ok');
    expect(calls).toEqual(['openrouter', 'glm']);
  } finally {
    setUserConfigOverlay(null);
    PROVIDERS.openrouter = savedOpenRouter;
    PROVIDERS.glm = savedGlm;
    PROVIDERS.grok = savedGrok;
  }
});

for (const kind of ['size', 'retry', 'length', 'terminal'] as const) {
  test(`LLM-REQUEST-BOUNDARY-HOOK ${kind}`, async () => {
    expect(await boundaryHookReplay(kind)).toEqual(boundaryHookExpected[kind]);
  });
}

test('acp:claude keeps Claude-family model names without claude: prefix and warns when dropping another family', async () => {
  const { debug } = await import('./debug/log.js');
  const claudePicked = getProviderForConfig({ llm: { provider: 'acp:claude', model: 'claude-sonnet-5-6' } } as never);
  expect(claudePicked.name).toBe('acp:claude');
  expect(claudePicked.defaultModel).toBe('claude:claude-sonnet-5-6');

  const otherPicked = getProviderForConfig({ llm: { provider: 'acp:claude', model: 'gpt-6.1-terra' } } as never);
  expect(otherPicked.name).toBe('acp:claude');
  expect(otherPicked.defaultModel).toBe('claude:');
  const warn = debug.events(200).find((e) => e.category === 'llm.router' && e.event === 'acp-claude-non-claude-model-dropped');
  expect(warn?.level).toBe('warn');
  expect((warn?.data as { model?: string } | undefined)?.model).toBe('gpt-6.1-terra');
});
