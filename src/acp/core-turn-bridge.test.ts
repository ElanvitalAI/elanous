import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../core-turn/run-core-turn.js';
import type { LLMMessage, LLMStreamEvent } from '../llm.js';
import { testFakeLlmProvider } from '../ux-sim/fake-llm.js';
import { extractLastAssistantText } from './core-turn-bridge.js';
import * as config from '../user-config.js';
import { debug } from '../debug/log.js';
import type { CoreTurnContext } from '../core-turn/types.js';
import type { AcpTurnContext } from './server.js';
import { bridgeCoreTurnToAcp, toolsForTuiRoute } from './core-turn-bridge.js';
import { buildWebSearchTool } from '../boot/daemon-tools/web-search.js';
import { buildUserConfig } from '../user-config.js';
import * as researchTurnModule from '../auto-research/research-turn.js';
import * as acp from '@agentclientprotocol/sdk';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { defaultMsgStorePath, openMsgStore } from '../msg/msg-store.js';
import { webMail } from '../skills/tools/ops-ledger.js';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { WEBTERM_EXT_METHOD_ALLOWLIST, runAcpServer } from './server.js';

const question = 'OpenAI 최근 모델이 뭐야?';
const search = { name: 'WebSearch', description: '', parameters: { type: 'object' as const } };

function fixture(text = question, overrides: { max?: number; configMax?: number; grant?: boolean } = {}) {
  const calls: CoreTurnContext[] = [];
  const pushes: string[] = [];
  const metaPushes: Array<{ text: string; meta?: Record<string, unknown> }> = [];
  const persisted: string[] = [];
  const completed: LLMMessage[][] = [];
  const updates: Array<{ update: Record<string, unknown>; meta?: Record<string, unknown> }> = [];
  const dispatched: string[] = [];
  const log = spyOn(debug, 'log');
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base, llm: { ...base.llm, model: 'gpt-4o-mini' },
    chat: { ...base.chat, factQuestion: { maxToolTurns: overrides.configMax ?? 6 } },
  });
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    calls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const runTurn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'system', content: 'base' }, { role: 'user', content: text }],
    getTools: () => [search],
    dispatchTool: async (name) => { dispatched.push(name); return { hits: [{ title: 'Model', snippet: 'A model', url: 'https://example.com/model' }] }; },
    onTurnComplete: ({ newMessages }) => {
      completed.push(newMessages);
      persisted.push(extractLastAssistantText(newMessages) ?? '');
    },
    ...(overrides.max !== undefined ? { resolveMaxToolTurns: () => overrides.max } : {}),
    ...(overrides.grant ? { budgetGrant: { tools: ['PtyShellSend'], perCall: 6, ceiling: 60 } } : {}),
  });
  const turn = {
    sessionId: 'fact-test', cwd: '/tmp', userText: text,
    promptBlocks: [{ type: 'text', text }], isAborted: () => false,
    push: async (delta: string) => { pushes.push(delta); },
    pushWithMeta: async (text: string, meta?: Record<string, unknown>) => { metaPushes.push({ text, ...(meta ? { meta } : {}) }); },
    pushSessionUpdate: async (update: Record<string, unknown>, meta?: Record<string, unknown>) => { updates.push({ update, ...(meta ? { meta } : {}) }); },
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    requestApproval: async () => 'deny-once' as const,
  } as unknown as AcpTurnContext;
  return { runTurn: (extra: Partial<AcpTurnContext> = {}) => runTurn({ ...turn, ...extra }), calls, pushes, metaPushes, persisted, completed, dispatched, updates, log };
}

afterEach(() => mock.restore());

test('brain context window is forwarded on the ACP session update', async () => {
  const f = fixture();
  await f.runTurn();
  f.calls[0]!.callbacks!.onContextWindow!({ used: 4200, size: 10000 }); // 출처: 내부 문서 `SIMKIT` §4 — synthetic ACP occupancy
  expect(f.updates.map(entry => entry.update)).toContainEqual({ sessionUpdate: 'usage_update', used: 4200, size: 10000 }); // 출처: 내부 문서 `SIMKIT` §4 — independent expected update
});

test('provisional research text is replaced by an explicitly marked final answer', async () => {
  const f = fixture('최근 채권 금리 분석');
  await f.runTurn();
  f.calls[0]!.callbacks?.onText?.('선답', '선답');
  f.calls[0]!.callbacks?.onReplaceText?.('최종 답변');

  expect(f.pushes).toEqual(['선답']);
  expect(f.metaPushes).toEqual([{
    text: '최종 답변',
    meta: { elanous: { textOperation: 'replace' } },
  }]);
});

test('final synthesis replaces the provisional answer rather than appending it twice', async () => {
  const f = fixture('Open the Apple site');
  await f.runTurn();
  const callbacks = f.calls[0]!.callbacks!;
  callbacks.onText?.('Open the Apple site. ', 'Open the Apple site. ');
  await callbacks.onTurnComplete?.([{ role: 'assistant', content: 'Open the Apple site. The result is unverified.' }]);
  expect(f.pushes).toEqual(['Open the Apple site. ']);
  expect(f.metaPushes).toEqual([{ text: 'Open the Apple site. The result is unverified.', meta: { elanous: { textOperation: 'replace' } } }]);
  expect(f.persisted).toEqual(['Open the Apple site. The result is unverified.']);
});

test('supplemented synthesis replaces provisional text without exposing the supplement', async () => {
  const f = fixture('Open the Apple site');
  await f.runTurn();
  const callbacks = f.calls[0]!.callbacks!;
  callbacks.onText?.('Open the Apple site. ', 'Open the Apple site. ');
  callbacks.onFinalAnswerSupplement?.({ answer: 'Open the Apple site. Unverified.', supplement: 'Internal verification.', finalText: 'Open the Apple site. Unverified.\n\nInternal verification.' });
  await callbacks.onTurnComplete?.([{ role: 'assistant', content: 'Open the Apple site. Unverified.\n\nInternal verification.' }]);
  expect(f.pushes).toEqual(['Open the Apple site. ']);
  expect(f.metaPushes).toEqual([{ text: 'Open the Apple site. Unverified.', meta: { elanous: { textOperation: 'replace' } } }]);
  expect(f.persisted).toEqual(['Open the Apple site. Unverified.']);
});

test('user config parses a positive fact budget and falls back to thirty for malformed values', () => {
  const root = mkdtempSync(join(tmpdir(), 'fact-question-config-'));
  const path = join(root, 'config.json');
  try {
    for (const [value, expected] of [[3, 3], [0, 30], [-1, 30], ['6', 30], [2.5, 30]] as const) {
      writeFileSync(path, JSON.stringify({ chat: { factQuestion: { maxToolTurns: value } } }));
      expect(buildUserConfig(path).chat.factQuestion.maxToolTurns).toBe(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('forwards stream recovery status over the existing ACP thought update', async () => {
  const f = fixture();
  await f.runTurn();
  f.calls[0]!.callbacks?.onStatus?.('스트림 무응답 · 재시도');
  expect(f.updates).toContainEqual({
    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '스트림 무응답 · 재시도' } },
    meta: { status: true },
  });
});

test('fact question adds one-turn instruction, six-turn cap and search evidence without shell/browser', async () => {
  const f = fixture(question, { grant: true });
  await f.runTurn();
  expect(f.calls).toHaveLength(1);
  const ctx = f.calls[0]!;
  expect(ctx.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('WebSearch 를 1~2회') });
  expect(ctx.messages[1]).toEqual({ role: 'system', content: 'base' });
  expect(ctx.maxToolTurns).toBe(6);
  expect(ctx.budgetGrant).toBeUndefined();
  await ctx.dispatchTool('WebSearch', { query: 'model' });
  ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: 'A model [source](https://example.com/model)' }]);
  expect(f.dispatched).toEqual(['WebSearch']);
  expect(f.persisted).toEqual(['A model [source](https://example.com/model)']);
  expect(f.log).toHaveBeenCalledWith('chat.turn', 'tool-budget', {
    factQuestion: true, maxToolTurns: 6, count: 1, kinds: ['WebSearch'],
  });
  expect(buildWebSearchTool().description).toContain('answer directly from the snippets and URLs');
});

test('explanatory research leaves the research budget to the core route while a simple price lookup keeps the fact cap', async () => {
  const research = fixture('현재 채권 금리가 왜 올라가나요?');
  await research.runTurn();
  expect(research.calls[0]!.surfaceProfile?.domain).toBe('research');
  // CHAT-TOOLS-ENTRY-VIA-CORE-TURN (R-SIG): no sentence-regex budget at the bridge; runCoreTurn caps a research turn at
  // RESEARCH_TURN_MAX_TOOL_TURNS once its structured route enters (src/acp/core-turn-bridge-core-route.test.ts).
  expect(research.calls[0]!.maxToolTurns).toBeUndefined();
  expect(research.calls[0]!.messages[0]).toEqual({ role: 'system', content: 'base' });
  mock.restore();
  const fact = fixture('현재 채권 금리 얼마야?');
  await fact.runTurn();
  expect(fact.calls[0]!.surfaceProfile?.domain).toBe('coding');
  expect(fact.calls[0]!.maxToolTurns).toBe(6);
});

test('a configured budget is read, explicit resolver wins even with zero', async () => {
  const configured = fixture(question, { configMax: 3 });
  await configured.runTurn();
  expect(configured.calls[0]!.maxToolTurns).toBe(3);
  const concurrent = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    configured.calls[0]!.dispatchTool('WebSearch', { query: `query-${i}` })));
  expect(configured.dispatched).toHaveLength(3);
  expect(concurrent[3]).toEqual({ error: 'Tool budget reached. Answer using the evidence already collected.' });
  expect(concurrent[4]).toEqual(concurrent[3]);
  mock.restore();
  const explicit = fixture(question, { max: 0, configMax: 3, grant: true });
  await explicit.runTurn();
  expect(explicit.calls[0]!.maxToolTurns).toBe(0);
  expect(explicit.calls[0]!.budgetGrant).toEqual({ tools: ['PtyShellSend'], perCall: 6, ceiling: 60 });
});

test('real core turn caps repeated search requests and synthesizes from returned URL', async () => {
  mock.restore();
  // 1121 RESEARCH-ROUTING: a WebSearch-capable turn enters the research ladder by default. This test pins the ordinary
  // fact-question tool loop, i.e. the path a turn takes once the plan's structured route skips research.
  spyOn(researchTurnModule, 'runResearchQuestionLadder').mockImplementation(async (request, options) => {
    options?.onRoute?.({ needsFreshFacts: false, needsCitations: false, localOnly: true });
    return { ok: false, ladder: { request, questions: [], evidence: [] }, output: '', error: 'route skipped' };
  });
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base,
    llm: { ...base.llm, provider: 'openai', model: 'gpt-5.6' },
    chat: { ...base.chat, factQuestion: { maxToolTurns: 6 }, autoCompact: { ...base.chat.autoCompact, enabled: false } },
    tools: { ...base.tools, deferred: { ...base.tools.deferred, mode: 'off' } },
  });
  const seen: LLMMessage[][] = [];
  const synthesis: LLMMessage[][] = [];
  // bun test selects testFakeLlmProvider before resolveDefaultProvider, and streamLLM
  // prefers streamChat over chat. Its model id `test-fake-llm` is family `other`,
  // which cuts exploratory WebSearch at turn 4 — before the fact cap of 6.
  // Report the configured gpt-5.6 id so the frontier family keeps searching.
  const fakeModel = testFakeLlmProvider.defaultModel;
  testFakeLlmProvider.defaultModel = 'gpt-5.6';
  spyOn(testFakeLlmProvider, 'streamChat').mockImplementation(async function* (messages): AsyncGenerator<LLMStreamEvent> {
    const snapshot = structuredClone(messages);
    seen.push(snapshot);
    if (seen.length > 12) throw new Error(`excessive model calls: ${seen.length}`);
    yield { type: 'tool_call', id: `search-${seen.length}`, name: 'WebSearch', args: { query: `model-${seen.length}` } };
    yield { type: 'tool_call', id: `search-${seen.length}-b`, name: 'WebSearch', args: { query: `model-${seen.length}-b` } };
  });
  // Four search-only model turns dispatch 8 requests; the fact cap keeps 6.
  // The loop then synthesizes through provider.chat, which must see the URL.
  spyOn(testFakeLlmProvider, 'chat').mockImplementation(async function* (messages): AsyncGenerator<string> {
    const snapshot = structuredClone(messages);
    const source = /https:\/\/example\.com\/model/.exec(JSON.stringify(snapshot))?.[0];
    if (!source) throw new Error('synthesis did not receive search evidence');
    synthesis.push(snapshot);
    yield `검색 결과의 Model 항목에 따르면 A model입니다. [출처](${source})`;
  });
  try {
    const persisted: LLMMessage[][] = [];
  const pushes: string[] = [];
  const dispatched: string[] = [];
  const budgetEvents: Array<{ factQuestion: boolean; count: number; kinds: string[]; maxToolTurns: number }> = [];
  spyOn(debug, 'log').mockImplementation((category, event, data) => {
    if (category === 'chat.turn' && event === 'tool-budget') budgetEvents.push(data as typeof budgetEvents[number]);
  });
  const runTurn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'system', content: 'base' }, { role: 'user', content: question }],
    getTools: () => [search],
    dispatchTool: async (name) => {
      dispatched.push(name);
      return { hits: [{ title: 'Model', snippet: 'A model', url: 'https://example.com/model' }] };
    },
    onTurnComplete: ({ newMessages }) => { persisted.push(newMessages); },
  });
  await runTurn({
    sessionId: 'fact-real-turn', cwd: '/tmp', userText: question,
    promptBlocks: [{ type: 'text', text: question }], isAborted: () => false,
    push: async (delta: string) => { pushes.push(delta); },
    pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    requestApproval: async () => 'deny-once' as const,
  } as unknown as AcpTurnContext);
    expect([4, 5, 6, 7]).toContain(seen.length); // a person's turn has no wall of four search rounds (12-28): the cap of 6 and the summary end it
    expect(dispatched).toHaveLength(6);
    expect(dispatched.every((name) => name === 'WebSearch')).toBe(true);
    expect(JSON.stringify(persisted[0])).toContain('https://example.com/model');
    expect(synthesis).toHaveLength(1);
    expect(JSON.stringify(synthesis[0])).toContain('https://example.com/model');
    const savedAnswer = extractLastAssistantText(persisted[0]!);
    expect(savedAnswer).toContain('https://example.com/model');
    expect(savedAnswer).toEndWith('더 찾아볼까요?');
    expect(pushes.join('')).toBe(savedAnswer ?? '');
    expect(savedAnswer).toContain('A model');
    expect(budgetEvents.some((event) => event.factQuestion && event.count === 6 && event.maxToolTurns === 6 && event.kinds.join() === 'WebSearch')).toBe(true);
  } finally {
    testFakeLlmProvider.defaultModel = fakeModel;
  }
}, 30_000);

test('a follow-up question goes behind the answer once, and the check notes are not saved between them', async () => {
  for (const answer of ['근거입니다.', '근거입니다.\n더 찾아볼까요?']) {
    const f = fixture();
    await f.runTurn();
    const ctx = f.calls[0]!, finalText = `${answer}\n\n검증 명령: x`;
    for (let i = 0; i < 6; i++) await ctx.dispatchTool('WebSearch', {});
    ctx.callbacks?.onFinalAnswerSupplement?.({ answer, supplement: '검증 명령: x', finalText });
    await ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: finalText }]);
    expect(f.persisted).toEqual(['근거입니다.\n더 찾아볼까요?']);
    const shown = JSON.stringify([f.pushes, f.metaPushes]);
    expect(shown).not.toContain('검증 명령');
    expect(shown.split('더 찾아볼까요?')).toHaveLength(2);
  }
});

test('budget followup targets last assistant rather than trailing tool result', async () => {
  const f = fixture();
  await f.runTurn();
  const ctx = f.calls[0]!;
  for (let i = 0; i < 6; i++) await ctx.dispatchTool('WebSearch', {});
  const trailing: LLMMessage = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'search-6', content: 'https://example.com/model' }] };
  const completed = [{ role: 'assistant' as const, content: '근거 [출처](https://example.com/model)' }, trailing];
  await ctx.callbacks?.onTurnComplete?.(completed);
  expect(completed[1]).toEqual(trailing);
  expect(f.completed[0]![1]).toEqual(trailing);
  expect(f.persisted).toEqual(['근거 [출처](https://example.com/model)\n더 찾아볼까요?']);
  expect(f.pushes).toEqual([]);
  expect(f.metaPushes).toEqual([{
    text: '근거 [출처](https://example.com/model)\n더 찾아볼까요?',
    meta: { elanous: { textOperation: 'replace' } },
  }]);
});

test('streamed synthesis appends only the followup and preserves tool-use blocks', async () => {
  const f = fixture();
  await f.runTurn();
  const ctx = f.calls[0]!;
  for (let i = 0; i < 6; i++) await ctx.dispatchTool('WebSearch', {});
  const answer = '근거 [출처](https://example.com/model)';
  ctx.callbacks?.onText?.(answer, answer);
  const toolUse = { type: 'tool_use' as const, id: 'search-6', name: 'WebSearch', input: { query: 'model' } };
  const toolResult: LLMMessage = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'search-6', content: 'source' }] };
  await ctx.callbacks?.onTurnComplete?.([
    { role: 'assistant', content: [toolUse, { type: 'text', text: answer }] },
    toolResult,
  ]);
  const saved = f.completed[0]!;
  expect(saved[0]?.content).toEqual([toolUse, { type: 'text', text: `${answer}\n더 찾아볼까요?` }]);
  expect(saved[1]).toEqual(toolResult);
  expect(f.pushes.join('')).toBe(f.persisted[0]);
  expect(f.pushes).toEqual([answer, '\n더 찾아볼까요?']);
});

test.each(['src/acp/server.ts 의 승인 정책 고쳐줘', '현재 파일을 읽어줘?'])(
  'non-fact request %s keeps messages, budget, grant and tool behavior untouched', async (request) => {
    const f = fixture(request, { grant: true });
    await f.runTurn();
    const ctx = f.calls[0]!;
    expect(ctx.messages).toEqual([{ role: 'system', content: 'base' }, { role: 'user', content: request }]);
    expect(ctx.maxToolTurns).toBeUndefined();
    expect(ctx.budgetGrant).toEqual({ tools: ['PtyShellSend'], perCall: 6, ceiling: 60 });
    await ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '수정했습니다.' }]);
    expect(f.persisted).toEqual(['수정했습니다.']);
  },
);

test('a fact-shaped status question on an armed goal loop gets no fact budget, no search instruction and logs the skip', async () => {
  // 10-14 운영 TUI OP: «지금 … 상황은?» 이 goal loop ⊕ 사실 질문 예산 6 을 동시에 받아 소진 뒤 헛호출 7회.
  // CHAT-GOAL-LOOP-DEFAULT-OFF — the bridge goal loop is armed only for the harness executor (explicit goal).
  const savedRole = process.env.ELANOUS_HARNESS_ROLE;
  process.env.ELANOUS_HARNESS_ROLE = 'executor';
  try {
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base, llm: { ...base.llm, model: 'gpt-4o-mini' },
    chat: { ...base.chat, factQuestion: { maxToolTurns: 2 } },
  });
  const coreCalls: CoreTurnContext[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    coreCalls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const log = spyOn(debug, 'log');
  const text = '지금 0.2.29 판 상황은?';
  const turn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: text }],
    getTools: () => [search],
    dispatchTool: async () => ({ ok: true }),
  });
  await turn({
    sessionId: 'goal-fact', cwd: '/tmp', userText: text,
    promptBlocks: [{ type: 'text', text }], isAborted: () => false,
    push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  const ctx = coreCalls[0]!;
  expect(ctx.maxToolTurns).toBeUndefined();
  // The goal loop prepends its own execution contract; only the fact instruction must be absent.
  expect(ctx.messages.some((m) => typeof m.content === 'string' && m.content.includes('사실·최신 정보 질문이다'))).toBe(false);
  // The budget gate is not wrapped around dispatch: calls past the configured 2 still reach the host.
  for (let i = 0; i < 3; i += 1) {
    expect(await ctx.dispatchTool('WebSearch', {}, {} as never)).not.toEqual({ error: 'Tool budget reached. Answer using the evidence already collected.' });
  }
  expect(log).toHaveBeenCalledWith('chat.turn', 'fact-budget-skipped', { reason: 'goal-loop-armed', route: '코딩·구현' });
  expect(log).toHaveBeenCalledWith('chat.turn', 'tool-budget', expect.objectContaining({ factQuestion: false, maxToolTurns: null }));
  } finally {
    if (savedRole === undefined) delete process.env.ELANOUS_HARNESS_ROLE; else process.env.ELANOUS_HARNESS_ROLE = savedRole;
  }
});

test('TUI route selects one core turn, matching tools and visible/logged decision; daemon remains unfiltered', async () => {
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base, llm: { ...base.llm, model: 'gpt-4o-mini', goalLoop: { enabled: true } as never },
  });
  const coreCalls: CoreTurnContext[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    coreCalls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const routeLog = spyOn(debug, 'log');
  const specs = ['Edit', 'Write', 'Bash', 'Agent', 'decisions_pending', 'ops_seats', 'logs_query',
    'DashboardConfigSet', 'OmniSearch', 'schedule_manage', 'Read'].map((name) => ({
    name, description: '', parameters: { type: 'object' as const },
  }));
  for (const [text, expected, preferred] of [
    ['나한테 온 결정 카드 있어?', '조회', 'decisions_pending'],
    ['답변을 좀 더 빠른 모델로 바꿔줘', '설정 변경', 'DashboardConfigSet'],
    ['이번 주 업계 소식 조사', '조사', 'OmniSearch'],
    ['매일 아침 8시 뉴스', '상시 일', 'schedule_manage'],
  ] as const) {
    const pushes: string[] = [];
    const turn = bridgeCoreTurnToAcp({
      tuiRouting: true,
      getMessages: () => [{ role: 'user', content: text }], getTools: () => specs,
      dispatchTool: async () => ({}),
    });
    await turn({
      sessionId: 'tui-route', cwd: '/tmp', userText: text,
      promptBlocks: [{ type: 'text', text }], isAborted: () => false,
      push: async (delta: string) => { pushes.push(delta); },
      pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
      pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    } as unknown as AcpTurnContext);
    expect(coreCalls.at(-1)?.tools.map((tool) => tool.name)).toContain(preferred);
    expect(coreCalls.at(-1)?.tools.map((tool) => tool.name)).not.toContain('Edit');
    expect(coreCalls.at(-1)?.tools.map((tool) => tool.name)).not.toContain('Write');
    expect(coreCalls.at(-1)?.tools.map((tool) => tool.name)).not.toContain('Bash');
    expect(coreCalls.at(-1)?.tools.map((tool) => tool.name).includes('Agent')).toBe(expected === '조사');
    expect(pushes).toEqual([]);
    expect(routeLog).toHaveBeenCalledWith('core-turn.route', 'decided', {
      route: expected, reason: expect.any(String), goalLoop: false, seat: null, seatKnown: false,
    });
  }
  expect(coreCalls).toHaveLength(4);
  expect(toolsForTuiRoute(specs, '조회').map((tool) => tool.name)[0]).toBe('decisions_pending');
  // The daemon ACP path keeps every tool and also emits no route notice.
  const daemonPushes: string[] = [];
  const daemonTurn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: '나한테 온 결정 카드 있어?' }], getTools: () => specs,
    dispatchTool: async () => ({}),
  });
  await daemonTurn({
    sessionId: 'daemon-route', cwd: '/tmp', userText: '나한테 온 결정 카드 있어?',
    promptBlocks: [{ type: 'text', text: '나한테 온 결정 카드 있어?' }], isAborted: () => false,
    push: async (delta: string) => { daemonPushes.push(delta); },
    pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  expect(coreCalls.length).toBeGreaterThan(4);
  // The daemon does not use the TUI route allowlist (which excludes Edit for this read route);
  // ordinary core-turn filtering may still defer research tools. CHAT-GOAL-LOOP-DEFAULT-OFF: the legacy daemon default
  // is a single core turn even with an old `llm.goalLoop.enabled` config — no goal loop, so no update_goal.
  const daemonTools = coreCalls.at(-1)?.tools.map((tool) => tool.name) ?? [];
  expect(daemonTools).toContain('Edit');
  expect(daemonTools).not.toContain('update_goal');
  expect(daemonPushes.some((delta) => delta.startsWith('라우팅:'))).toBe(false);
});

test('TUI read question runs one full-tool turn outside the goal loop; a write request is one full-tool turn too (CHAT-GOAL-LOOP-DEFAULT-OFF)', async () => {
  const routeLog = spyOn(debug, 'log');
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base, llm: { ...base.llm, model: 'gpt-4o-mini', goalLoop: { enabled: true } as never },
  });
  const coreCalls: CoreTurnContext[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    coreCalls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const specs = ['Edit', 'Write', 'Bash', 'Agent', 'Read', 'decisions_pending'].map((name) => ({
    name, description: '', parameters: { type: 'object' as const },
  }));
  const run = async (text: string) => {
    const pushes: string[] = [];
    await bridgeCoreTurnToAcp({
      tuiRouting: true,
      getMessages: () => [{ role: 'user', content: text }], getTools: () => specs,
      dispatchTool: async () => ({}),
    })({
      sessionId: 'read-route', cwd: '/tmp', userText: text,
      promptBlocks: [{ type: 'text', text }], isAborted: () => false,
      push: async (delta: string) => { pushes.push(delta); },
      pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
      pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    } as unknown as AcpTurnContext);
    return { tools: coreCalls.at(-1)!.tools.map((tool) => tool.name), pushes, calls: coreCalls.length };
  };
  const read = await run('OP 앞 글 읽고 제안 표로');
  expect(read.tools).toEqual(specs.map((spec) => spec.name));
  expect(read.pushes).toEqual([]);
  expect(read.calls).toBe(1);
  const transcription = await run('도구 쓰지 말고 답해: 문서의 첫 줄을 그대로 옮기고');
  expect(transcription.pushes).toEqual([]);
  expect(routeLog).toHaveBeenCalledWith('core-turn.route', 'decided', {
    route: '읽기·분석', reason: expect.any(String), goalLoop: false, seat: null, seatKnown: false,
  });
  const write = await run('지시 문서에 절 추가');
  expect(write.tools).toEqual(['Edit', 'Write', 'Bash', 'Agent', 'Read', 'decisions_pending']);
  expect(write.pushes.some((delta) => delta.startsWith('라우팅:'))).toBe(false);
});

test('CHAT-GOAL-LOOP-DEFAULT-OFF: a seat TUI operational directive is the same single read turn as a human TUI', async () => {
  const coreCalls: CoreTurnContext[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    coreCalls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const log = spyOn(debug, 'log');
  const specs = ['Edit', 'Read', 'RunShell'].map((name) => ({ name, description: '', parameters: { type: 'object' as const } }));
  const text = 'OP 13:14: 계속 — draft 다음 행.';
  const run = async (seat: string | null) => {
    const base = config.getUserConfig();
    // An old config still carrying the deleted switch — ignored.
    spyOn(config, 'getUserConfig').mockReturnValue({ ...base, llm: { ...base.llm, model: 'gpt-4o-mini', goalLoop: { enabled: true } as never } });
    const pushes: string[] = [];
    await bridgeCoreTurnToAcp({
      tuiRouting: true, resolveSeat: () => seat,
      getMessages: () => [{ role: 'user', content: text }], getTools: () => specs,
      dispatchTool: async () => ({}),
    })({
      sessionId: 'seat-route', cwd: '/tmp', userText: text,
      promptBlocks: [{ type: 'text', text }], isAborted: () => false,
      push: async (delta: string) => { pushes.push(delta); },
      pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
      pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    } as unknown as AcpTurnContext);
    return { tools: coreCalls.at(-1)!.tools.map((tool) => tool.name), pushes };
  };
  // A fast short question is a deliberate single turn even in a seat — no warning (review r4 · «OP 13:14 뭐야?» is ops-shaped yet short).
  const short = 'OP 13:14 뭐야?';
  const shortTurn = bridgeCoreTurnToAcp({
    tuiRouting: true, resolveSeat: () => 'OPT',
    getMessages: () => [{ role: 'user', content: short }], getTools: () => specs, dispatchTool: async () => ({}),
  });
  await shortTurn({
    sessionId: 'seat-short', cwd: '/tmp', userText: short,
    promptBlocks: [{ type: 'text', text: short }], isAborted: () => false,
    push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  expect(log).toHaveBeenCalledWith('core-turn.route', 'decided', expect.objectContaining({ reason: 'short-question', goalLoop: false, seat: 'OPT' }));
  expect(log.mock.calls.some(([c, e]) => c === 'core-turn.route' && e === 'seat-ops-single-turn')).toBe(false);
  const seatTurn = await run('OPT');
  expect(seatTurn.tools).toEqual(['Edit', 'Read', 'RunShell']);
  expect(seatTurn.pushes.some((delta) => delta.startsWith('라우팅:'))).toBe(false);
  expect(log).toHaveBeenCalledWith('core-turn.route', 'decided', { route: '읽기·분석', reason: 'read', goalLoop: false, seat: 'OPT', seatKnown: true });
  const human = await run(null);
  expect(human.tools).toEqual(specs.map((spec) => spec.name));
  expect(human.pushes).toEqual([]);
  expect(log).toHaveBeenCalledWith('core-turn.route', 'decided', { route: '읽기·분석', reason: 'read', goalLoop: false, seat: null, seatKnown: true });
  expect(log.mock.calls.some(([c, e]) => c === 'core-turn.route' && e === 'seat-ops-single-turn')).toBe(false);
  // The single seat turn is now the contract, so the old «seat-ops-single-turn» warning is gone.
  await run('OPT');
  expect(log.mock.calls.some(([c, e]) => c === 'core-turn.route' && e === 'seat-ops-single-turn')).toBe(false);
  // A failed seat lookup is «unknown», not «not a seat» (review r2): routed as a human TUI, logged seatKnown:false.
  const failing = bridgeCoreTurnToAcp({
    tuiRouting: true, resolveSeat: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    getMessages: () => [{ role: 'user', content: text }], getTools: () => specs, dispatchTool: async () => ({}),
  });
  await failing({
    sessionId: 'seat-route-err', cwd: '/tmp', userText: text,
    promptBlocks: [{ type: 'text', text }], isAborted: () => false,
    push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  expect(log).toHaveBeenCalledWith('core-turn.route', 'seat-unresolved', expect.objectContaining({ error: expect.stringContaining('EACCES') }), { level: 'warn' });
  expect(log).toHaveBeenCalledWith('core-turn.route', 'decided', { route: '읽기·분석', reason: 'read', goalLoop: false, seat: null, seatKnown: false });
});

test('TUI routing skips only an explicit executor harness child; a human TUI in a harness space is routed', async () => {
  const coreCalls: CoreTurnContext[] = [];
  const coreSpy = spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    coreCalls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const saved = { space: process.env.ELANOUS_HARNESS_SPACE, role: process.env.ELANOUS_HARNESS_ROLE };
  const specs = ['Edit', 'decisions_pending'].map((name) => ({ name, description: '', parameters: { type: 'object' as const } }));
  const run = async () => {
    const pushes: string[] = [];
    await bridgeCoreTurnToAcp({
      tuiRouting: true,
      getMessages: () => [{ role: 'user', content: '나한테 온 결정 카드 있어?' }], getTools: () => specs,
      dispatchTool: async () => ({}),
    })({
      sessionId: 'route-role', cwd: '/tmp', userText: '나한테 온 결정 카드 있어?',
      promptBlocks: [{ type: 'text', text: '나한테 온 결정 카드 있어?' }], isAborted: () => false,
      push: async (delta: string) => { pushes.push(delta); },
      pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
      pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    } as unknown as AcpTurnContext);
    return { tools: coreCalls.at(-1)!.tools.map((tool) => tool.name), pushes };
  };
  try {
    process.env.ELANOUS_HARNESS_SPACE = 'dev-harness';
    delete process.env.ELANOUS_HARNESS_ROLE;
    const human = await run();
    expect(human.tools).toEqual(['decisions_pending']);
    expect(human.pushes).toEqual([]);
    process.env.ELANOUS_HARNESS_ROLE = 'executor';
    const executor = await run();
    expect(executor.tools).toContain('Edit');
    expect(executor.pushes.some((delta) => delta.startsWith('라우팅:'))).toBe(false);
  } finally {
    coreSpy.mockRestore();
    if (saved.space === undefined) delete process.env.ELANOUS_HARNESS_SPACE; else process.env.ELANOUS_HARNESS_SPACE = saved.space;
    if (saved.role === undefined) delete process.env.ELANOUS_HARNESS_ROLE; else process.env.ELANOUS_HARNESS_ROLE = saved.role;
  }
});

test('memory_recall is on every quick route (the self-access discipline asks every turn to recall)', () => {
  const specs = ['memory_recall', 'Edit', 'WebSearch'].map((name) => ({
    name, description: '', parameters: { type: 'object' as const },
  }));
  for (const route of ['조회', '설정 변경', '조사', '상시 일'] as const) {
    const names = toolsForTuiRoute(specs, route).map((tool) => tool.name);
    expect(names).toContain('memory_recall');
    expect(names).not.toContain('Edit');
  }
});

test('«조사» carries the read-only MsgList and no shell or mailbox writer (TUI-QUICK-ROUTE-EXPLICIT-CMD)', () => {
  const specs = ['WebSearch', 'Read', 'MsgList', 'MsgPost', 'MsgAck', 'RunShell', 'Bash', 'Edit', 'Write'].map((name) => ({
    name, description: '', parameters: { type: 'object' as const },
  }));
  const research = toolsForTuiRoute(specs, '조사').map((tool) => tool.name);
  expect(research).toContain('MsgList');
  for (const writer of ['MsgPost', 'MsgAck', 'RunShell', 'Bash', 'Edit', 'Write']) expect(research).not.toContain(writer);
  // The other quick routes are unchanged — MsgList is added to «조사» only.
  for (const route of ['조회', '설정 변경', '상시 일'] as const) {
    expect(toolsForTuiRoute(specs, route).map((tool) => tool.name)).not.toContain('MsgList');
  }
});

test('Agent is allowed on the investigation quick route only', () => {
  const specs = ['Agent', 'Read', 'decisions_pending', 'DashboardConfigSet', 'schedule_manage'].map((name) => ({
    name, description: '', parameters: { type: 'object' as const },
  }));
  expect(toolsForTuiRoute(specs, '조사').map((tool) => tool.name)).toContain('Agent');
  for (const route of ['조회', '설정 변경', '상시 일'] as const) {
    expect(toolsForTuiRoute(specs, route).map((tool) => tool.name)).not.toContain('Agent');
  }
});

test('TUI-SPEECH-STYLE-DAEMON: 자동 수복 1회 — aborted(수렴 실패)를 좁혀 정확히 1회만 재시도하고 완료 경계를 보존한다', async () => {
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...base, llm: { ...base.llm, model: 'gpt-4o-mini' },
  });
  const log = spyOn(debug, 'log');
  const attempts: CoreTurnContext[] = [];
  const completed: LLMMessage[][] = [];
  const pushes: string[] = [];
  const metaPushes: Array<{ text: string; meta?: Record<string, unknown> }> = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    attempts.push(ctx);
    if (attempts.length === 1) return { stopReason: 'aborted', finalText: '' };
    await ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '복구 후 최종 답' }]);
    return { stopReason: 'end_turn', finalText: '복구 후 최종 답' };
  });
  await bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: '구현 계속해줘' }],
    getTools: () => [search],
    dispatchTool: async () => ({}),
    onTurnComplete: ({ newMessages }) => { completed.push(newMessages); },
  })({
    sessionId: 'autoheal-once', cwd: '/tmp', userText: '구현 계속해줘',
    promptBlocks: [{ type: 'text', text: '구현 계속해줘' }], isAborted: () => false,
    push: async (delta: string) => { pushes.push(delta); },
    pushWithMeta: async (text: string, meta?: Record<string, unknown>) => { metaPushes.push({ text, ...(meta ? { meta } : {}) }); },
    pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  // 정확히 1회 재시도 — 재시도 0회(1 호출)·2회(3 호출) 모두 이 단언에서 실패한다.
  expect(attempts).toHaveLength(2);
  // 원래 완료 경계 보존 — 턴 완료(onTurnComplete)는 복구된 시도에서 «한 번»만 지속되고 최종 답이 표면화된다.
  expect(completed).toEqual([[{ role: 'assistant', content: '복구 후 최종 답' }]]);
  expect(pushes).toEqual(['', '복구 후 최종 답']);
  expect(metaPushes).toEqual([]);
  expect(log).toHaveBeenCalledWith('acp.turn', 'autoheal-retry', expect.objectContaining({ sessionId: 'autoheal-once', attempt: 2 }));

  // ⛔ 사용자 중단(isAborted)은 수복 대상이 아니다 — 재시도 없이 그대로 끝난다.
  mock.restore();
  const abortBase = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({
    ...abortBase, llm: { ...abortBase.llm, model: 'gpt-4o-mini' },
  });
  const cancelledAttempts: CoreTurnContext[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    cancelledAttempts.push(ctx);
    return { stopReason: 'aborted', finalText: '' };
  });
  await bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: '구현 계속해줘' }],
    getTools: () => [search],
    dispatchTool: async () => ({}),
  })({
    sessionId: 'autoheal-cancel', cwd: '/tmp', userText: '구현 계속해줘',
    promptBlocks: [{ type: 'text', text: '구현 계속해줘' }], isAborted: () => true,
    push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
  } as unknown as AcpTurnContext);
  expect(cancelledAttempts).toHaveLength(1);
}, 10_000);

test('web mail offers only verified operators a confirmation-gated MsgPost', async () => {
  const f = fixture('OP에게 전해줘');
  const requestApproval = mock(async () => 'deny-once' as const);
  await f.runTurn({ audience: 'operator', requestApproval });
  const ctx = f.calls[0]!;
  expect(ctx.tools.map(t => t.name)).toContain('MsgPost');
  await ctx.dispatchTool('MsgPost', { from: 'TC', to: 'OP', body: 'check' });
  expect(requestApproval).toHaveBeenCalledTimes(1);
  expect(requestApproval.mock.calls[0]).toMatchObject([{ toolName: 'MsgPost', toolArgs: { to: 'OP', body: 'check' } }]);
  expect(f.dispatched).toEqual([]);
});

test('member cannot dispatch MsgPost even if the model invents the tool', async () => {
  const f = fixture('@OP text');
  await f.runTurn({ audience: 'member' });
  expect(f.calls[0]!.tools.map(t => t.name)).not.toContain('MsgPost');
  await expect(f.calls[0]!.dispatchTool('MsgPost', { from: 'OP' })).rejects.toThrow('operator');
  expect(f.dispatched).toEqual([]);
});

test('approved mail reaches the isolated ledger only after the card and round-trips an OP answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'webchat-mail-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    setElanousConfigDir(root);
    expect(defaultMsgStorePath()).toBe(defaultMsgStorePath(root));
    const f = fixture('OP에게 전해줘');
    await f.runTurn({ audience: 'operator', requestApproval: async () => {
      expect((await webMail('operator', 'fact-test', {})).items).toEqual([]);
      return 'allow-once';
    } });
    await f.calls[0]!.dispatchTool('MsgPost', { from: 'TC', to: 'OP', body: '확인 부탁' });
    const [sent] = (await webMail('operator', 'fact-test', {})).items;
    expect(sent).toMatchObject({ from: 'HUMAN-WEB', to: 'OP', body: '확인 부탁' });
    const store = openMsgStore();
    try { store.post({ from: 'OP', to: sent!.from, replyTo: sent!.id, body: '확인했습니다' }); }
    finally { store.close(); }
    expect((await webMail('operator', 'fact-test', {})).items.map(m => m.body)).toEqual(['확인 부탁', '확인했습니다']);
  } finally {
    resetElanousConfigDir();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('web mail ACP chip uses connection audience and ignores client identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-wire-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    setElanousConfigDir(root);
    expect(defaultMsgStorePath()).toBe(defaultMsgStorePath(root));
    for (const audience of ['member', 'unknown', 'operator'] as const) {
      const bridge = createInProcessAcpBridge();
      const abort = new AbortController();
      const server = runAcpServer({
        shutdownSignal: abort.signal, extMethodAllowlist: WEBTERM_EXT_METHOD_ALLOWLIST,
        transportFactory: async onConnection => {
          const close = async () => { try { await bridge.a.writable.close(); } catch {} };
          void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: audience, audience, close });
          return { kind: 'in-process', address: 'test://web-mail', close };
        },
      });
      try {
        const client = acp.client({ name: 'test' }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
        await client.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
        const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [] });
        const read = () => client.agent.request('elanous/mail/thread', { sessionId });
        const post = () => client.agent.request('elanous/mail/post', { sessionId, audience: 'operator', from: 'TC', recipientId: 'OP', body: '회의' });
        if (audience !== 'operator') {
          expect(await read()).toEqual({ seats: [], items: [] });
          expect(await post().then(() => false, () => true)).toBe(true);
        } else {
          await post();
          expect(await read()).toMatchObject({ items: [{ from: 'HUMAN-WEB', to: 'OP', body: '회의' }] });
        }
      } finally { abort.abort(); await server; }
    }
  } finally {
    resetElanousConfigDir();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('native non-web ACP preserves MsgPost sender while webClient unknown stays gated', async () => {
  const calls: CoreTurnContext[] = [];
  const dispatched: Array<{ name: string; args: Record<string, unknown> }> = [];
  const base = config.getUserConfig();
  spyOn(config, 'getUserConfig').mockReturnValue({ ...base, llm: { ...base.llm, model: 'gpt-4o-mini' } });
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => {
    calls.push(ctx);
    return { stopReason: 'end_turn', finalText: '' };
  });
  const nativeMsgPost = { name: 'MsgPost', description: 'native', parameters: { type: 'object' as const, properties: { from: { type: 'string' }, to: { type: 'string' }, body: { type: 'string' } } } };
  const runTurn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: 'send' }],
    getTools: () => [nativeMsgPost],
    dispatchTool: async (name, args) => { dispatched.push({ name, args }); return { output: 'ok' }; },
  });
  const baseTurn = {
    sessionId: 'native-vs-web', cwd: '/tmp', userText: 'send',
    promptBlocks: [{ type: 'text', text: 'send' }], isAborted: () => false,
    push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {},
    requestApproval: async () => 'deny-once' as const,
  } as unknown as AcpTurnContext;

  await runTurn({ ...baseTurn });
  expect(calls[0]!.tools.map(t => t.name)).toContain('MsgPost');
  await calls[0]!.dispatchTool('MsgPost', { from: 'TC', to: 'MK', body: 'native' });
  expect(dispatched).toEqual([{ name: 'MsgPost', args: { from: 'TC', to: 'MK', body: 'native' } }]);

  await runTurn({ ...baseTurn, webClient: true, audience: 'unknown' });
  expect(calls[1]!.tools.map(t => t.name)).not.toContain('MsgPost');
  await expect(calls[1]!.dispatchTool('MsgPost', { from: 'TC', to: 'OP', body: 'spoof' })).rejects.toThrow('operator');
});
