import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { conversationAttachment } from '../browser-shared/browser-file-authority.js';
import type { InputSourceRef } from '../input/input-source-kind.js';
import { DaemonSessionHistory } from './daemon-runtime.js';
import { citedResearchSourceUsage, runDaemonPromptTurn } from './daemon-prompt-turn.js';
import * as coreTurnModule from '../core-turn/run-core-turn.js';
import { debug } from '../debug/log.js';
import { surfaceUxFromDispatchCtx } from '../agent/surface-ux/build.js';
import type { ConfirmChannel } from '../hitl/confirm.js';
import type { DaemonToolDispatchCtx, DaemonToolSurface } from './daemon-tools/types.js';
import { handlePromptStreamPost } from '../nexus/api/meta-api.js';
import * as llm from '../llm.js';
import * as researchTurn from '../auto-research/research-turn.js';
import { DaemonClient } from '../../apps/pwa/src/lib/daemon-client.js';
import { runChatTurnStreaming } from '../../apps/pwa/src/lib/chat-runtime.js';

afterEach(() => {
  mock.restore();
  spyOn(coreTurnModule, 'runCoreTurn').mockRestore();
  spyOn(debug, 'log').mockRestore();
});

test('source usage counts exact final citations and preserves query and trailing question mark', () => {
  const attribution = {
    'https://news.example/item?a=1&b=2': ['firecrawl' as const],
    'https://news.example/item?a=1': ['grok' as const],
    'https://reddit.com/r/stocks?': ['grok' as const],
    'eodhd:market.quote@1:SPY': ['market' as const],
  };
  expect(citedResearchSourceUsage(
    '근거: [뉴스](https://news.example/item?a=1&b=2), [레딧](https://reddit.com/r/stocks?) eodhd:market.quote@1:SPY',
    attribution,
  )).toEqual({ firecrawl: 1, grok: 1, market: 1 });
  expect(citedResearchSourceUsage('근거 링크 미제공', attribution))
    .toEqual({ firecrawl: 0, grok: 0, market: 0 });
  expect(citedResearchSourceUsage('출처 https://news.example/item?a=1&b=2. 레딧 https://reddit.com/r/stocks?는 표본이다.', attribution))
    .toEqual({ firecrawl: 1, grok: 1, market: 0 });
  expect(citedResearchSourceUsage('https://news.example/item?a=1&b=2.evil', attribution))
    .toEqual({ firecrawl: 0, grok: 0, market: 0 });
  expect(citedResearchSourceUsage('https://news.example/item?a=1&b=2?', attribution))
    .toEqual({ firecrawl: 0, grok: 0, market: 0 });
});

test('internal ladder evidence reaches the PWA message through the real core turn and nexus stream', async () => {
  const previousFetch = globalThis.fetch;
  const source = 'https://example.org/season';
  const question = '2026년 11월 리조트의 공식 시즌 계획은 무엇인가요? 출처를 알려 주세요.';
  spyOn(llm, 'streamLLMWithTools').mockResolvedValue(`공식 계획입니다. ${source}`);
  spyOn(researchTurn, 'runResearchQuestionLadder').mockImplementation(async (_request, options) => {
    options?.onRoute?.({ needsFreshFacts: true, needsCitations: true, localOnly: false, reason: 'dated public fact' });
    return {
      ok: true, output: `공식 발표: ${source}`,
      ladder: {
        request: question,
        questions: [{ id: 'q1', level: 1, prompt: question, searchTerms: ['season'] }],
        evidence: [{ questionId: 'q1', sourceKind: 'web-search:firecrawl', source,
          content: '공식 시즌 계획', outcome: 'complete', truncated: false }],
      },
    } as Awaited<ReturnType<typeof researchTurn.runResearchQuestionLadder>>;
  });
  const toolSurface: DaemonToolSurface = { kind: 'chat', specs: [{ name: 'WebSearch', description: 'search', parameters: { type: 'object', properties: {} } }],
    dispatch: async () => ({ ok: true }) };
  let requests = 0;
  globalThis.fetch = (async (input, init) => {
    requests += 1;
    return handlePromptStreamPost(new Request(String(input), init), {
      noAuth: true, history: new DaemonSessionHistory(), toolSurface, toolCwd: process.cwd(),
    });
  }) as typeof fetch;
  try {
    const client = new DaemonClient({ baseUrl: 'http://localhost:31415', token: 'tok', provider: 'anthropic' });
    const { message } = await runChatTurnStreaming(question, {
      client, sessionId: 'internal-sources-integration', provider: 'anthropic', setSessionId: () => {},
    });
    expect(message.text).toContain(source);
    expect(message.sourceUsage).toEqual({ firecrawl: 1, grok: 0, market: 0 });
    expect(requests).toBe(1);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

describe('runDaemonPromptTurn surface dispatch context', () => {
  test('forwards Android surface and original Korean user text to every daemon tool', async () => {
    let dispatch: ((name: string, args: Record<string, unknown>, ctx?: { callId: string }) => Promise<unknown>) | undefined;
    const runCoreTurn = spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      dispatch = ctx.dispatchTool;
      return { stopReason: 'end_turn', finalText: 'done' };
    });
    const received: DaemonToolDispatchCtx[] = [];
    const toolSurface: DaemonToolSurface = {
      kind: 'chat',
      specs: [],
      async dispatch(_name, _args, ctx) {
        received.push(ctx);
        return { ok: true };
      },
    };

    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(),
      request: {
        sessionId: 'android-turn',
        userText: '하니스로 구현해줘',
        userContent: null,
        source: { kind: 'native', platform: 'android' },
        effectiveSystemPrompt: undefined,
        tools: null,
      },
      toolSurface,
      toolCwd: process.cwd(),
      surface: 'android',
      surfaceResolutionReason: 'resolved',
      dispatchToolErrorMessage: 'unused',
    });
    await dispatch!('SelfImplement', {}, { callId: 'call-android' });

    expect(runCoreTurn).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      surface: 'android',
      userText: '하니스로 구현해줘',
      toolCallId: 'call-android',
    });
  });

  test('attaches provided HITL channels so SurfaceUx is interactive and omits them otherwise', async () => {
    let dispatch: ((name: string, args: Record<string, unknown>, ctx?: { callId: string }) => Promise<unknown>) | undefined;
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      dispatch = ctx.dispatchTool;
      return { stopReason: 'end_turn', finalText: 'done' };
    });
    const received: DaemonToolDispatchCtx[] = [];
    const toolSurface: DaemonToolSurface = {
      kind: 'chat',
      specs: [],
      async dispatch(_name, _args, ctx) {
        received.push(ctx);
        return { ok: true };
      },
    };
    const channel: ConfirmChannel = { name: 'test', request: async () => false, cancel: () => {} };
    const request = {
      sessionId: 'hitl-turn', userText: 'ask me', userContent: null,
      source: null, effectiveSystemPrompt: undefined, tools: null,
    };

    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(), request, toolSurface, toolCwd: process.cwd(),
      surfaceHitlChannels: [channel], dispatchToolErrorMessage: 'unused',
    });
    await dispatch!('SelfImplement', {});
    expect(received).toHaveLength(1);
    expect(received[0]!.surfaceHitlChannels).toEqual([channel]);
    expect(surfaceUxFromDispatchCtx(received[0]!).interactive).toBe(true);

    received.length = 0;
    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(), request, toolSurface, toolCwd: process.cwd(),
      dispatchToolErrorMessage: 'unused',
    });
    await dispatch!('SelfImplement', {});
    expect(received).toHaveLength(1);
    expect('surfaceHitlChannels' in received[0]!).toBe(false);
    expect(surfaceUxFromDispatchCtx(received[0]!).interactive).toBe(false);
  });

  test('an attached file belongs to the conversation only when a person sent the turn', async () => {
    spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const file = join(mkdtempSync(join(tmpdir(), 'turn-file-')), 'quote.csv');
    writeFileSync(file, 'a,b');
    const owns = async (session: string, source: InputSourceRef | null) => {
      await runDaemonPromptTurn({
        nobodyToAsk: false,
        history: new DaemonSessionHistory(), dispatchToolErrorMessage: 'unused',
        request: { sessionId: session, userText: 'look', userContent: null, source, effectiveSystemPrompt: undefined, tools: null },
        promptBlocks: [{ type: 'text', text: 'look' }, { type: 'resource_link', name: 'quote.csv', uri: `file://${file}` }],
      });
      return conversationAttachment(session, file) !== null;
    };
    try {
      expect(await owns(`${file}-person`, { kind: 'pwa' } as InputSourceRef)).toBe(true);
      expect(await owns(`${file}-schedule`, { kind: 'scheduled' } as InputSourceRef)).toBe(false);
      expect(await owns(`${file}-tool`, { kind: 'llm-tool' } as InputSourceRef)).toBe(false);
      expect(await owns(`${file}-agent`, { kind: 'daemon-api', route: '/a2a' } as InputSourceRef)).toBe(false);
    } finally { rmSync(dirname(file), { recursive: true, force: true }); }
  });

  test('emits exactly one surface-resolved observation per turn', async () => {
    spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const log = spyOn(debug, 'log').mockImplementation(() => {});

    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(),
      request: {
        sessionId: 'surface-observation',
        userText: '',
        userContent: null,
        source: null,
        effectiveSystemPrompt: undefined,
        tools: null,
      },
      surface: 'unknown',
      surfaceResolutionReason: 'absent',
      dispatchToolErrorMessage: 'unused',
    });

    expect(log.mock.calls.filter(([category, event]) => category === 'daemon-prompt-turn' && event === 'surface-resolved')).toEqual([
      ['daemon-prompt-turn', 'surface-resolved', { surface: 'unknown', reason: 'absent', hasUserText: false }],
    ]);
  });

  test('derives an omitted resolution reason from the actual request source', async () => {
    spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    const cases = [
      { source: null, surface: undefined, expected: { surface: 'unknown', reason: 'absent' } },
      { source: { kind: 'native', platform: 'android' } as const, surface: 'android' as const, expected: { surface: 'android', reason: 'resolved' } },
      { source: { kind: 'glass' } as const, surface: undefined, expected: { surface: 'unknown', reason: 'unmapped' } },
    ];

    for (const [index, current] of cases.entries()) {
      await runDaemonPromptTurn({
        nobodyToAsk: false,
        history: new DaemonSessionHistory(),
        request: {
          sessionId: `source-resolution-${index}`,
          userText: '',
          userContent: null,
          source: current.source,
          effectiveSystemPrompt: undefined,
          tools: null,
        },
        ...(current.surface ? { surface: current.surface } : {}),
        dispatchToolErrorMessage: 'unused',
      });
    }

    expect(log.mock.calls
      .filter(([category, event]) => category === 'daemon-prompt-turn' && event === 'surface-resolved')
      .map(([, , data]) => data)).toEqual([
      { surface: 'unknown', reason: 'absent', hasUserText: false },
      { surface: 'android', reason: 'resolved', hasUserText: false },
      { surface: 'unknown', reason: 'unmapped', hasUserText: false },
    ]);
  });
});

describe('short question daemon turn wiring', () => {
  const specs = [{ name: 'Read', description: 'Read a file', parameters: { type: 'object' as const, properties: {} } }];
  const toolSurface: DaemonToolSurface = {
    kind: 'chat', specs,
    async dispatch() { return { ok: true }; },
  };
  const request = (sessionId: string, userText: string) => ({
    sessionId, userText, userContent: null, source: null,
    effectiveSystemPrompt: 'Original system prompt', tools: null,
  });

  test('fast KTX question starts without tools and adds one-line verification guidance', async () => {
    const turn = spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    const history = new DaemonSessionHistory();

    await runDaemonPromptTurn({ nobodyToAsk: false, history, request: request('ktx-turn', '서울에서 부산까지 KTX 로 대략 몇 시간? 한 줄로.'),
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools' });

    expect(turn).toHaveBeenCalledTimes(1);
    expect(turn.mock.calls[0]![0].tools).toEqual([]);
    expect(turn.mock.calls[0]![0].messages[0]).toEqual({
      role: 'system', content: 'Original system prompt\n확인이 필요하면 "확인해 볼까요?" 한 줄로 끝낸다',
    });
    await expect(turn.mock.calls[0]![0].dispatchTool('Read', {})).rejects.toThrow('no tools');
    expect(log.mock.calls.filter(([category, event]) => category === 'chat.fast-path' && event === 'decided'))
      .toEqual([['chat.fast-path', 'decided', { fast: true, reason: 'question', toolsBefore: 1, toolsAfter: 0 }]]);
  });

  test('real core turn: a failed check stays in the tool results; the saved answer, the reply and the live text carry the answer only', async () => {
    const answer = '카페 홈페이지를 만들었습니다.';
    const turns: llm.LLMStreamEvent[][] = [
      [{ type: 'tool_call', id: 'e', name: 'Edit', args: { file_path: '/tmp/index.html', old_string: 'a', new_string: 'b' } }],
      [{ type: 'tool_call', id: 'v', name: 'RunShell', args: { command: ['bun', 'test', 'index.test.ts'] } }],
      [{ type: 'text', delta: answer }],
    ];
    let call = 0;
    const provider: llm.LLMProvider = { name: 'check-lines', defaultModel: 'gpt-5.6', available: () => true, chat: async function* () {},
      streamChat: async function* () { for (const event of turns[call++] ?? [{ type: 'text', delta: answer } as llm.LLMStreamEvent]) yield event; } };
    const realStream = llm.streamLLMWithTools, supplements: string[] = [];
    spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, handlers, options = {}) => realStream(messages,
      { ...handlers, onFinalAnswerSupplement: (info) => { supplements.push(info.supplement); handlers.onFinalAnswerSupplement?.(info); } }, { ...options, provider }));
    const history = new DaemonSessionHistory(), live: string[] = [];
    const tools: DaemonToolSurface = { kind: 'chat', specs: ['Edit', 'RunShell'].map(name => ({ name, description: name, parameters: { type: 'object', properties: {} } })),
      dispatch: async (name) => name === 'Edit' ? { ok: true } : { ok: false, exitCode: 127, stderr: 'bun: command not found' } };
    const reply = await runDaemonPromptTurn({ nobodyToAsk: false, history, request: request('check-lines', '/tmp/index.html 고쳐 줘'),
      toolSurface: tools, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools', onTextDelta: (_delta, full) => { live.push(full); } });
    expect(supplements.join('')).toContain('변경 파일'); // the runtime did add its notes
    expect(reply.text).toBe(answer);
    expect(live.at(-1)).toBe(answer);
    expect(live.join('')).not.toContain('변경 파일');
    const saved = history.get('check-lines');
    expect(JSON.stringify(saved.at(-1))).toContain(answer);
    expect(JSON.stringify(saved.at(-1)?.content)).not.toContain('변경 파일');
    expect(saved.at(-1)?.finalAnswerCheckText).toContain('변경 파일');
    expect(JSON.stringify(saved)).toContain('bun: command not found');
  });

  test('real core turn: a wrong total is never streamed; the last words, the reply and the saved answer say the same', async () => {
    const answer = '표입니다.\n\n```csv\n품목,금액\n사과,100\n배,200\n합계,900\n```\n', right = answer.replace('900', '300');
    const provider: llm.LLMProvider = { name: 'sums', defaultModel: 'gpt-5.6', available: () => true, chat: async function* () {},
      streamChat: async function* () { for (const delta of answer.match(/[\s\S]{1,4}/gu)!) yield { type: 'text', delta } as llm.LLMStreamEvent; } };
    const realStream = llm.streamLLMWithTools;
    spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, handlers, options = {}) => realStream(messages, handlers, { ...options, provider }));
    const history = new DaemonSessionHistory(), live: string[] = [];
    let added = '';
    const reply = await runDaemonPromptTurn({ nobodyToAsk: false, history, request: { ...request('sums', '과일 값 표'), chatWidgets: true },
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools', onTextDelta: (delta, full) => { added = delta ? added + delta : full; live.push(full); } });
    expect(live.some((one) => one.includes('900'))).toBe(false);
    expect(live.at(-1)!.trim()).toBe(right.trim());
    expect(added).toBe(live.at(-1)!);
    expect(reply.text.trim()).toBe(right.trim());
    expect(JSON.stringify(history.get('sums').at(-1))).toContain('합계,300');
  });

  test('chat.fastPath off keeps the tools on the same KTX question (SW2 switch)', async () => {
    const turn = spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    const history = new DaemonSessionHistory();

    await runDaemonPromptTurn({ nobodyToAsk: false, history, request: request('ktx-off', '서울에서 부산까지 KTX 로 대략 몇 시간? 한 줄로.'),
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools', fastPathEnabled: false });

    expect(turn.mock.calls[0]![0].tools).toHaveLength(1);
    expect(log.mock.calls.filter(([category, event]) => category === 'chat.fast-path' && event === 'decided'))
      .toEqual([['chat.fast-path', 'decided', { fast: false, reason: 'disabled', toolsBefore: 1, toolsAfter: 1 }]]);
  });

  test('fast guidance is present on a later turn without persisting into history', async () => {
    const turn = spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const history = new DaemonSessionHistory();
    history.append('later-turn', [{ role: 'user', content: 'Earlier question' }]);

    await runDaemonPromptTurn({ nobodyToAsk: false, history, request: request('later-turn', '안녕'),
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools' });

    expect(turn.mock.calls[0]![0].messages[0]).toEqual({ role: 'system', content: '확인이 필요하면 "확인해 볼까요?" 한 줄로 끝낸다' });
    expect(history.get('later-turn')[0]).toEqual({ role: 'user', content: 'Earlier question' });
  });

  test('task and attachment turns retain the original tools and system prompt', async () => {
    const turn = spyOn(coreTurnModule, 'runCoreTurn').mockResolvedValue({ stopReason: 'end_turn', finalText: 'done' });
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    await runDaemonPromptTurn({ nobodyToAsk: false, history: new DaemonSessionHistory(), request: request('task-turn', '테스트 돌려줘'),
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools' });
    await runDaemonPromptTurn({ nobodyToAsk: false, history: new DaemonSessionHistory(),
      request: { ...request('attachment-turn', '안녕'), userContent: [{ type: 'image', data: 'a', mimeType: 'image/png' }] },
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools' });
    await runDaemonPromptTurn({ nobodyToAsk: false, history: new DaemonSessionHistory(),
      request: request('prompt-blocks-turn', '안녕'),
      promptBlocks: [{ type: 'image', data: 'a', mimeType: 'image/png' }],
      toolSurface, toolCwd: process.cwd(), dispatchToolErrorMessage: 'no tools' });

    expect(turn).toHaveBeenCalledTimes(3);
    for (const [ctx] of turn.mock.calls) {
      expect(ctx.tools).toBe(specs);
      expect(ctx.messages[0]).toEqual({ role: 'system', content: 'Original system prompt' });
      await expect(ctx.dispatchTool('Read', {})).resolves.toEqual({ ok: true });
    }
    expect(log.mock.calls.filter(([category, event]) => category === 'chat.fast-path' && event === 'decided'))
      .toEqual([
        ['chat.fast-path', 'decided', { fast: false, reason: 'request', toolsBefore: 1, toolsAfter: 1 }],
        ['chat.fast-path', 'decided', { fast: false, reason: 'attachment', toolsBefore: 1, toolsAfter: 1 }],
        ['chat.fast-path', 'decided', { fast: false, reason: 'attachment', toolsBefore: 1, toolsAfter: 1 }],
      ]);
  });

  test('stream retains turn-begin → text-delta → turn-end for a fast question', async () => {
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      expect(ctx.tools).toEqual([]);
      ctx.callbacks?.onText?.('안녕', '안녕');
      return { stopReason: 'end_turn', finalText: '안녕', providerFinishReason: 'stop' };
    });
    const response = await handlePromptStreamPost(new Request('http://localhost/v1/prompt/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'fast-stream-test', userText: '안녕' }),
    }), { noAuth: true, history: new DaemonSessionHistory(), toolSurface, toolCwd: process.cwd() });
    expect(response.status).toBe(200);
    const sse = await response.text();
    const events = sse.split('\n').filter((line) => line.startsWith('event: ')).map((line) => line.slice(7));
    expect(events.filter((event) => event !== 'feedback')).toEqual(['turn-begin', 'text-delta', 'turn-end']);
    expect(sse).toContain('"providerFinishReason":"stop"');
  });

  test('stream keeps the same event order for a non-fast task', async () => {
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      expect(ctx.tools).toBe(specs);
      ctx.callbacks?.onText?.('완료', '완료');
      return { stopReason: 'end_turn', finalText: '완료' };
    });
    const response = await handlePromptStreamPost(new Request('http://localhost/v1/prompt/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'task-stream-test', userText: '테스트 돌려줘' }),
    }), { noAuth: true, history: new DaemonSessionHistory(), toolSurface, toolCwd: process.cwd() });
    expect(response.status).toBe(200);
    const events = (await response.text()).split('\n').filter((line) => line.startsWith('event: ')).map((line) => line.slice(7));
    expect(events.filter((event) => event !== 'feedback')).toEqual(['turn-begin', 'text-delta', 'turn-end']);
  });
});

// DIR-ROUTE-PIN-COORD r1g — a daemon prompt hands runCoreTurn the origin its input source already says: Automations
// (`scheduled`) and `llm-tool` are machine turns (registered cell ids are removed before route-pin intent), a person's
// device is human, an absent source stays unknown.
test('daemon prompt turn carries the input-source origin into the core turn', async () => {
  const origins: Array<string | undefined> = [];
  spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
    origins.push(ctx.turnOrigin);
    return { stopReason: 'end_turn', finalText: 'done' };
  });
  for (const source of [{ kind: 'scheduled' }, { kind: 'telegram' }, null] as const) {
    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(),
      request: {
        sessionId: `origin-${source?.kind ?? 'none'}`, userText: '[scheduled] resource optimize — APP-BUILD-TOOLS-IN-DAEMON-TURN 처리',
        userContent: null, source: source as never, effectiveSystemPrompt: undefined, tools: null,
      },
      dispatchToolErrorMessage: 'unused',
    });
  }
  expect(origins).toEqual(['machine', 'human', undefined]);
});
