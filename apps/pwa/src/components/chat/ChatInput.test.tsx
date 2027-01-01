// ChatInput — seat requests, local commands, skills, and the minimal composer (WEB-CHAT-MINIMAL-SURFACE).

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { dispatchMeta, META_COMMANDS } from '@/lib/chat-runtime';
import { ChatInput } from './ChatInput';
import { KoreanDictation } from './KoreanDictation';
import { takeSpoken } from '@/voice/spoken-answers';
import { harness } from '../../../../../src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen';
import { DaemonClient, SeatRequestError } from '@/lib/daemon-client';
import { createScreenChatGate, type ScreenChatEvent } from '@/lib/chat-screen-gate';

describe('RTCU-CHAT-VOICE-SCREEN-REPAIR · ChatInput gatekeeper edges', () => {
  test('second instruction submitted during execution shows a rejection and preserves its draft', async () => {
    let finish!: (card: ReturnType<typeof import('@/lib/chat-screen-gate').makeBlockedCard>) => void;
    let executions = 0;
    const pending = new Promise<ReturnType<typeof import('@/lib/chat-screen-gate').makeBlockedCard>>(resolve => { finish = resolve; });
    const gate = createScreenChatGate({
      providers: { screen: 'test', voice: 'test' },
      consent: { granted: () => true, grant: () => {} },
      ask: async () => true, confirm: async () => true, emit: () => {},
      run: () => { executions++; return pending; },
    });
    const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
      config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
    let tree!: ReturnType<typeof create>;
    try {
      await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
        <ChatInput screenGate={gate} onSubmit={() => { throw new Error('unexpected chat'); }} />
      </DaemonContext.Provider>); });
      const type = async (value: string) => act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value } }); });
      const send = async () => act(async () => { tree.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      await type(':screen Notes: write first');
      await send();
      expect(executions).toBe(1);
      expect(gate.running()).toBe(true);
      await type(':screen Notes: write second');
      await send();
      expect(executions).toBe(1);
      expect(tree.root.findByType('textarea').props.value).toBe(':screen Notes: write second');
      expect(tree.root.findAllByProps({ role: 'alert' }).some(node => node.children.join('').includes('screen task is already running'))).toBe(true);
      const { makeBlockedCard } = await import('@/lib/chat-screen-gate');
      await act(async () => { finish(makeBlockedCard('finished', 'none')); await pending; });
      expect(tree.root.findByType('textarea').props.value).toBe(':screen Notes: write second');
    } finally { if (tree) await act(async () => { tree.unmount(); }); }
  });
  test('Esc twice while awaiting consent or confirmation results in zero executions and leaves a stopped card', async () => {
    for (const phase of ['consent', 'confirmation'] as const) {
      let answer!: (value: boolean) => void;
      const pending = new Promise<boolean>(resolve => { answer = resolve; });
      const events: ScreenChatEvent[] = [];
      let executions = 0;
      const gate = createScreenChatGate({
        providers: { screen: 'test', voice: 'test' },
        consent: { granted: () => phase === 'confirmation', grant: () => {} },
        ask: () => pending, confirm: () => pending, emit: event => events.push(event),
        run: async () => { executions++; throw new Error('unexpected execution'); },
      });
      const result = gate.submit({ text: phase === 'consent' ? ':screen Notes: write hello' : ':screen Notes: delete note', via: 'text' });
      expect(events.map(event => event.type)).toEqual([phase === 'consent' ? 'disclosure' : 'confirm']);
      expect(gate.escape()).toBe('armed');
      expect(gate.escape()).toBe('stopping');
      expect(await result).toMatchObject({ state: 'stopped', card: { stopped: true } });
      answer(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(executions).toBe(0);
      expect(events.filter(event => event.type === 'card')).toHaveLength(1);
      expect(events.find(event => event.type === 'card')).toMatchObject({ card: { stopped: true } });
    }
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_INPUT_SRC = readFileSync(join(HERE, 'ChatInput.tsx'), 'utf8');

describe('ChatInput · seat requests', () => {
  test('storage failure still displays replies and recovers the same browser id after remount', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    const originalHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    class SyntheticHTMLElement {}
    let cookie = '';
    let nextId = 0;
    const ids: string[] = [];
    const acked: string[] = [];
    const storage = { getItem: () => { throw Error('disabled'); }, setItem: () => { throw Error('disabled'); } };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      sessionStorage: storage, HTMLElement: SyntheticHTMLElement, addEventListener() {}, removeEventListener() {},
    } });
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: SyntheticHTMLElement });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: {
      get cookie() { return cookie; }, set cookie(value: string) { cookie = value; },
    } });
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
      randomUUID: () => `a0000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`,
    } });
    const client = {
      listSeatRequests: async () => ({ items: [], seats: [] }),
      listSeatAskAnswers: async (id: string) => {
        ids.push(id);
        return { items: [{ id: 'answer-1', text: 'CTO 답변: 완료' }] };
      },
      acknowledgeSeatAskAnswers: async (id: string) => { acked.push(id); },
    };
    const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' },
      sessionId: '', setSessionId: () => {}, setConfig: () => {} };
    let tree: ReturnType<typeof create> | undefined;
    const mount = async () => { await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}><ChatInput onSubmit={() => {}} /></DaemonContext.Provider>);
    }); };
    try {
      await mount();
      expect(tree!.root.findAllByProps({ role: 'status' }).some((node) => node.children.join('').includes('CTO 답변: 완료'))).toBe(true);
      await act(async () => { tree!.unmount(); });
      tree = undefined;
      await mount();
      expect(ids).toEqual([ids[0], ids[0]]);
      expect(acked).toEqual([]);
      expect(tree!.root.findAllByProps({ role: 'status' }).some((node) => node.children.join('').includes('CTO 답변: 완료'))).toBe(true);
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else delete (globalThis as { window?: Window }).window;
      if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
      else delete (globalThis as { document?: Document }).document;
      if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
      else delete (globalThis as { crypto?: Crypto }).crypto;
      if (originalHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', originalHTMLElement);
      else Reflect.deleteProperty(globalThis, 'HTMLElement');
    }
  });
  test('a selection sends a structured recipient and attachment, preserving literal text', async () => {
    const posts: unknown[] = [];
    const client = { connectAcp: () => ({
      ready: Promise.resolve('chat'), close() {},
      async send(method: string, args: unknown) {
        if (method === 'elanous/mail/thread') return { seats: [{ id: 'OP', title: 'COO' }], items: [] };
        posts.push(args);
        return { id: 42, items: [{ id: 42, from: 'HUMAN-WEB', to: 'OP', body: '@MK 그대로' }] };
      },
    }) };
    const daemon = { client: client as never, config: { baseUrl: 'http://daemon', token: '', provider: '' },
      sessionId: 'chat', setSessionId: () => {}, setConfig: () => {} };
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
      <ChatInput onSubmit={() => { throw new Error('unexpected chat'); }} attachments={[{ id: 'att-a-b', filename: 'note' } as never]} />
    </DaemonContext.Provider>); });
    try {
      const type = async (value: string) => act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value } }); });
      await type('@o');
      await act(async () => { tree.root.findByProps({ 'aria-label': '받는 자리' }).findByType('button').props.onClick(); });
      expect(tree.root.findByType('textarea').props.value).toBe('');
      await type('@MK 그대로');
      await act(async () => { tree.root.findByProps({ 'aria-label': 'Send' }).props.onClick(); });
      expect(posts).toEqual([{ sessionId: 'chat', recipientId: 'OP', body: '@MK 그대로', attachmentIds: ['att-a-b'] }]);
      expect(tree.root.findByProps({ role: 'log' }).findByType('strong').children.join('')).toContain('OP');
    } finally { await act(async () => { tree.unmount(); }); }
  });
  test('daemon client sends authenticated GET/POST with the request key and surfaces server errors', async () => {
    const original = globalThis.fetch;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let status = 202;
    globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(init.method === 'POST'
        ? status === 202 ? { receiptId: 'R-1', seat: 'MK', queuedAt: 'now' } : { error: 'unknown-seat', seats: [{ id: 'MK', title: 'CMO' }] }
        : { items: [], seats: [{ id: 'MK', title: 'CMO' }] }),
      { status: init.method === 'POST' ? status : 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const client = new DaemonClient({ baseUrl: 'http://daemon', token: 'secret', provider: '' });
      expect((await client.listSeatRequests({ seat: 'MK', limit: 4 })).seats).toEqual([{ id: 'MK', title: 'CMO' }]);
      expect(calls[0]!.url).toBe('http://daemon/v1/seat-requests?seat=MK&limit=4');
      expect((await client.submitSeatRequest({ seat: 'MK', text: 'draft' }, 'key-1')).receiptId).toBe('R-1');
      expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ seat: 'MK', text: 'draft' });
      expect(calls[1]!.init.headers).toMatchObject({ 'Idempotency-Key': 'key-1', authorization: 'Bearer secret' });
      status = 400;
      try { await client.submitSeatRequest({ text: '@cfo draft' }, 'key-2'); throw new Error('expected rejection'); }
      catch (error) { expect(error).toBeInstanceOf(SeatRequestError); expect((error as SeatRequestError).seats[0]!.title).toBe('CMO'); }
    } finally { globalThis.fetch = original; }
  });

  test('keeps literal @ text in chat without a chip', async () => {
    const chats: string[] = [];
    const calls: Array<{ seat?: string; text: string }> = [];
    const client = {
      listSeatRequests: async () => ({ items: [], seats: [{ id: 'MK', title: 'CMO' }] }),
      submitSeatRequest: async (request: { seat?: string; text: string }) => {
        calls.push(request);
        return { receiptId: 'R-1', seat: 'MK', queuedAt: 'now' };
      },
    };
    const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' },
      sessionId: '', setSessionId: () => {}, setConfig: () => {} };
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatInput onSubmit={(text) => chats.push(text)} /></DaemonContext.Provider>); });
    try {
      expect(tree.root.findAllByType('button').filter((button) => button.props['aria-pressed'] === true)).toHaveLength(0);
      await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: '@cmo 작업\n' } }); });
      await act(async () => { tree.root.findAllByType('button').at(-1)!.props.onClick(); });
      expect(calls).toEqual([]);
      expect(chats).toEqual(['@cmo 작업']);
    } finally { await act(async () => { tree.unmount(); }); }
  });

});

describe('ChatInput · local command menu', () => {
  test('uses the runtime handler catalog instead of a separate slash list', () => {
    expect(CHAT_INPUT_SRC).not.toContain('SLASH_COMMANDS');
    expect(CHAT_INPUT_SRC).toContain('META_COMMANDS');
    expect(CHAT_INPUT_SRC).toContain('chatCommandSource(META_COMMANDS)');
    expect(CHAT_INPUT_SRC).toContain('setValue(`:${cmd.name} `)');
  });

  test('accepts new prefill after mount and drains the shared handoff', () => {
    expect(CHAT_INPUT_SRC).toContain('takeSharePrefill()');
    expect(CHAT_INPUT_SRC).toContain('setValue(prefill.text)');
  });

  test('mounted menu offers runtime commands and selecting one enters a local meta command', async () => {
    const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    } });
    const daemon = {
      client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
      config: { baseUrl: '', token: '', provider: '' },
      sessionId: '', setSessionId: () => {}, setConfig: () => {},
    };
    let mounted: ReturnType<typeof create> | undefined;
    try {
      await act(async () => {
        mounted = create(<DaemonContext.Provider value={daemon}>
          <ChatInput onSubmit={() => {}} />
        </DaemonContext.Provider>);
      });
      await act(async () => {
        mounted!.root.findByType('textarea').props.onChange({ target: { value: '/' } });
      });
      const entries = mounted!.root.findAll((node) => node.type === 'li'
        && typeof node.props.onMouseDown === 'function');
      expect(entries).toHaveLength(META_COMMANDS.length);
      for (const cmd of META_COMMANDS) {
        expect(entries.some((entry) => entry.findAll((node) => node.type === 'span'
          && node.children.join('') === `:${cmd.name}`).length === 1)).toBe(true);
      }
      await act(async () => { entries[0]!.props.onMouseDown({ preventDefault() {} }); });
      expect(mounted!.root.findByType('textarea').props.value).toBe(`:${META_COMMANDS[0]!.name} `);
    } finally {
      if (mounted) {
        const tree = mounted;
        await act(async () => { tree.unmount(); });
      }
      if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });
});

describe('ChatInput · PCH-12 skill confirmation', () => {
  test('selecting a $ skill sends the explicit /run-skill command with the typed task, not a plain prompt', async () => {
    const originalFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    globalThis.requestAnimationFrame = (callback) => { callback(0); return 1; };
    const sent: string[] = [];
    const queries: string[] = [];
    const originalFetch = globalThis.fetch;
    const requests: Array<{ skill: string; task: string }> = [];
    const urls: string[] = [];
    const id = '123e4567-e89b-12d3-a456-426614174000';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // This test asserts the skill-execution contract. Background PWA
      // telemetry shares global fetch in the browser, so accept its batch
      // posts without mixing them into the skill request expectations.
      if (url === '/v1/debug-logs/batch') return new Response(null, { status: 204 });
      urls.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer secret');
      if (init?.body) requests.push(JSON.parse(String(init.body)));
      return Response.json(init?.body ? { id } : { status: 'done', ok: true, output: '수집 완료' }, { status: init?.body ? 202 : 200 });
    }) as typeof fetch;
    const daemon = {
      client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
      config: { baseUrl: '', token: '', provider: '' },
      sessionId: '', setSessionId: () => {}, setConfig: () => {},
    };
    let tree: ReturnType<typeof create> | undefined;
    let executed: ReturnType<typeof dispatchMeta> | undefined;
    try {
      await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatInput
        onSubmit={(text) => {
          sent.push(text);
          if (text.includes('오늘 뉴스')) executed = dispatchMeta(text, {
            client: daemon.client, sessionId: 'test', provider: '', setSessionId: () => {},
            daemon: { baseUrl: 'http://fake', token: 'secret' },
          });
        }}
        onListSkills={async (query) => { queries.push(query); return { entries: [{ name: 'omni-crawl', description: '웹 수집' }] }; }}
      /></DaemonContext.Provider>); });
      await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: '$omni' } }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
      expect(queries).toEqual(['omni']);
      if (!tree) throw new Error('ChatInput did not mount');
      const mounted = tree;
      const entry = mounted.root.findAllByType('li').find((node) => node.findAllByType('span').some((span) => span.children.join('') === 'omni-crawl'))!;
      await act(async () => { entry.props.onMouseDown({ preventDefault() {} }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(mounted.root.findByType('textarea').props.value).toBe('/run-skill omni-crawl ');
      await act(async () => { mounted.root.findByType('textarea').props.onChange({ target: { value: '/run-skill omni-crawl 오늘 뉴스' } }); });
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(sent).toEqual(['/run-skill omni-crawl 오늘 뉴스']);
      expect(mounted.root.findByType('textarea').props.value).toBe('');
      await act(async () => { mounted.root.findByType('textarea').props.onChange({ target: { value: '오늘 뉴스 $omni' } }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(mounted.root.findByType('textarea').props.value).toBe('/run-skill omni-crawl 오늘 뉴스 ');
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(sent).toEqual(['/run-skill omni-crawl 오늘 뉴스', '/run-skill omni-crawl 오늘 뉴스']);
      await act(async () => { mounted.root.findByType('textarea').props.onChange({ target: { value: '오늘 뉴스 $omni' } }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {} }); });
      expect(mounted.root.findByType('textarea').props.value).toBe('오늘 뉴스 $omni-crawl');
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(mounted.root.findByType('textarea').props.value).toBe('/run-skill omni-crawl 오늘 뉴스 ');
      await act(async () => { mounted.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(sent).toEqual(Array(3).fill('/run-skill omni-crawl 오늘 뉴스'));
      expect(await executed).toEqual({ text: '수집 완료' });
      expect(requests).toEqual(Array(3).fill({ skill: 'omni-crawl', task: '오늘 뉴스' }));
      expect(urls).toEqual(Array(3).fill(['http://fake/v1/skills/exec', `http://fake/v1/skills/exec/${id}`]).flat());
    } finally {
      if (tree) {
        const mounted = tree;
        await act(async () => { mounted.unmount(); });
      }
      globalThis.fetch = originalFetch;
      if (originalFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', originalFrame);
      else delete (globalThis as { requestAnimationFrame?: typeof requestAnimationFrame }).requestAnimationFrame;
    }
  });
});

describe('WEB-CHAT-MINIMAL-SURFACE · composer', () => {
  test('the tools row contains attachments, drawing (where a drawing sheet is), the call of a bot and Korean dictation', () => {
    const tools = CHAT_INPUT_SRC.slice(CHAT_INPUT_SRC.indexOf('data-elanous-composer-tools'));
    const row = tools.slice(0, tools.indexOf('</div>'));
    expect(row.match(/<[A-Z][A-Za-z]*/g)).toEqual(['<FileAttachButton', '<Button', '<PenLine', '<Button', '<Crop', '<Button', '<AtSign', '<LookButton']); // LookButton draws nothing outside the desktop app
    expect(row).toContain('{dictation}');
    expect(CHAT_INPUT_SRC.match(/<KoreanDictation/g)).toHaveLength(1);
    // No route-prediction label next to the attach button either (self-review #38183).
    for (const removed of ['CameraAttachButton', 'SaveAsNoteButton', 'ShowroomVoiceIntake', 'ElanousProviderChip', 'SeatPicker', 'chat-voice-toggle-inline', 'prediction.mission', 'useMissionRouter']) {
      expect(CHAT_INPUT_SRC).not.toContain(removed);
      expect(CHAT_INPUT_SRC).not.toContain('<ChatSnippets');
    }
  });
});

test('RTCU voice callback sends one screen task without pressing Send', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'chat-voice-callback-'));
  const voice = harness(universe, 1);
  const chat: string[] = [];
  const calls: Array<{ text: string; via: 'voice' | 'text' }> = [];
  const gate = { ...voice.gate, submit: (input: { text: string; via: 'voice' | 'text' }) => { calls.push(input); return voice.gate.submit(input); } };
  const daemon = {
    client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
    config: { baseUrl: '', token: '', provider: '' }, sessionId: '',
    setSessionId: () => {}, setConfig: () => {},
  };
  let tree: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}>
        <ChatInput screenGate={gate} onSubmit={(text) => { chat.push(text); }} />
      </DaemonContext.Provider>);
    });
    await act(async () => {
      await tree!.root.findByType(KoreanDictation).props.onTranscript(':screen Notes: new note');
    });
    expect(voice.runs()).toBe(1);
    expect(calls).toEqual([{ text: ':screen Notes: new note', via: 'voice' }]);
    expect(voice.events.filter(event => event.type === 'card')).toHaveLength(1);
    expect(tree!.root.findByType('textarea').props.value).toBe('');
    expect(chat).toEqual([]);
    await act(async () => {
      await tree!.root.findByType(KoreanDictation).props.onTranscript('ordinary dictated words');
    });
    expect(tree!.root.findByType('textarea').props.value).toBe('ordinary dictated words');
    expect(voice.runs()).toBe(1);
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    rmSync(universe, { recursive: true, force: true });
  }
});

test('ordinary words that were dictated reach the chat when Send is pressed, and are marked as spoken', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'chat-dictated-send-')), voice = harness(universe, 1), chat: string[] = [];
  const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
    config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
  let tree: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ChatInput screenGate={voice.gate} onSubmit={(text) => { chat.push(text); }} /></DaemonContext.Provider>); });
    const send = async () => act(async () => { tree!.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
    await act(async () => { await tree!.root.findByType(KoreanDictation).props.onTranscript('이 표에서 가장 큰 값이 뭐야'); });
    expect(chat).toEqual([]);
    await send();
    expect(chat).toEqual(['이 표에서 가장 큰 값이 뭐야']);
    expect(takeSpoken(chat[0]!)).toBe(true);
    expect(tree!.root.findByType('textarea').props.value).toBe('');
    await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: '글로 쓴 말' } }); });
    await send();
    expect(chat[1]).toBe('글로 쓴 말');
    expect(takeSpoken(chat[1]!)).toBe(false);
    expect(voice.runs()).toBe(0);
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    rmSync(universe, { recursive: true, force: true });
  }
});

test('onListFiles populates @ file picker and inserts selected relPath', async () => {
  const queries: string[] = [];
  const daemon = {
    client: {} as never,
    config: { baseUrl: '', token: '', provider: '' }, sessionId: '',
    setSessionId: () => {}, setConfig: () => {},
  };
  let tree: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}>
        <ChatInput onSubmit={() => {}} onListFiles={async (q) => {
          queries.push(q);
          return { cwd: '/repo', entries: [{ name: 'README.md', isDir: false, relPath: 'README.md' }] };
        }} />
      </DaemonContext.Provider>);
    });
    await act(async () => {
      tree!.root.findByType('textarea').props.onChange({ target: { value: '@read' } });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    expect(queries).toEqual(['']);
    await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: '@README' } }); });
    expect(queries).toEqual(['']);
    const items = tree!.root.findAll((node) => node.type === 'li' && node.props?.role === 'button');
    expect(items).toHaveLength(1);
    await act(async () => {
      items[0]!.props.onMouseDown({ preventDefault() {} });
    });
    expect(tree!.root.findByType('textarea').props.value).toBe('@README.md ');
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
  }
});

test('busy screen task keeps the submitted draft and reports why', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'chat-screen-busy-'));
  const voice = harness(universe, 1);
  const gate = { ...voice.gate, submit: async () => ({ state: 'busy' as const }) };
  const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
    config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
  let tree!: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
      <ChatInput screenGate={gate} onSubmit={() => { throw new Error('unexpected chat'); }} />
    </DaemonContext.Provider>); });
    await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: ':screen Notes: type "hello"' } }); });
    await act(async () => { tree.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
    expect(tree.root.findByType('textarea').props.value).toBe(':screen Notes: type "hello"');
    expect(tree.root.findAllByProps({ role: 'alert' }).some(node => node.children.join('').includes('screen task is already running'))).toBe(true);
  } finally {
    if (tree) await act(async () => { tree.unmount(); });
    rmSync(universe, { recursive: true, force: true });
  }
});

test('addressed browser voice command with active screen gate and empty draft routes to browser widget', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'chat-voice-browser-'));
  const voice = harness(universe, 1);
  const calls: Array<{ text: string; via: 'voice' | 'text' }> = [];
  const gate = { ...voice.gate, submit: (input: { text: string; via: 'voice' | 'text' }) => { calls.push(input); return voice.gate.submit(input); } };
  const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
    config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevInfo = console.info;
  const infoLines: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { userAgent: 'Mozilla/5.0 Electron/30.0.0' } });
  console.info = (...args: unknown[]) => { infoLines.push(String(args[0] ?? '')); };
  let tree!: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
      <ChatInput screenGate={gate} onSubmit={() => { throw new Error('unexpected chat'); }} />
    </DaemonContext.Provider>); });
    await act(async () => {
      await tree.root.findByType(KoreanDictation).props.onTranscript('엘라누스, 브라우저 열어줘');
    });
    expect(infoLines).toEqual(['elanous-browser-widget {"kind":"expand"}']);
    expect(calls).toEqual([]);
    expect(voice.events).toEqual([]);
    expect(tree.root.findByType('textarea').props.value).toBe('');
    // Existing non-empty draft guard: keeps draft and does not trigger browser widget again.
    await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: 'unfinished draft' } }); });
    await act(async () => {
      await tree.root.findByType(KoreanDictation).props.onTranscript('엘라누스, 브라우저 열어줘');
    });
    expect(infoLines).toEqual(['elanous-browser-widget {"kind":"expand"}']);
    expect(tree.root.findByType('textarea').props.value).toBe('unfinished draft 엘라누스, 브라우저 열어줘');
  } finally {
    if (tree) await act(async () => { tree.unmount(); });
    console.info = prevInfo;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as { navigator?: unknown }).navigator;
    rmSync(universe, { recursive: true, force: true });
  }
});

test('desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE · chat microphone then typed task', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalSpeech = Object.getOwnPropertyDescriptor(globalThis, 'SpeechRecognition');
  const originalWebkit = Object.getOwnPropertyDescriptor(globalThis, 'webkitSpeechRecognition');
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (() => { fetches++; throw new Error('unexpected network'); }) as typeof fetch;
  const root = mkdtempSync(join(tmpdir(), 'voice-no-engine-'));
  let tree: ReturnType<typeof create> | undefined;
  const restore = (key: string, descriptor: PropertyDescriptor | undefined) => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  };
  try {
    for (const [language, expected] of [
      ['en-US', 'On-device speech recognition is unavailable. Type the task instead.'],
      ['ko-KR', '이 기기에서 음성 인식을 사용할 수 없습니다. 대신 작업을 입력해 주세요.'],
    ]) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      Reflect.deleteProperty(globalThis, 'SpeechRecognition');
      Reflect.deleteProperty(globalThis, 'webkitSpeechRecognition');
      const voice = harness(join(root, language), 1);
      const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
        config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
      await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
        <ChatInput screenGate={voice.gate} onSubmit={() => { throw new Error('unexpected chat'); }} />
      </DaemonContext.Provider>); });
      const mic = () => tree!.root.findByType(KoreanDictation).findByType('button');
      await act(async () => { mic().props.onClick(); });
      expect(tree!.root.findAllByProps({ role: 'status' }).some(n => n.children.join('') === expected)).toBe(true);
      expect(voice.runs()).toBe(0);
      expect(voice.events).toEqual([]);
      expect(fetches).toBe(0);
      await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: ':screen Pages: make the cover title bold' } }); });
      await act(async () => { tree!.root.findByType('textarea').props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault() {} }); });
      expect(voice.events.map(e => e.type)).toEqual(['disclosure', 'thinking', 'card']);
      expect(voice.runs()).toBe(1);
      expect(fetches).toBe(0);
      await act(async () => { tree!.unmount(); });
      tree = undefined;
    }

    // A browser with a local engine reports a synthetic permission refusal.
    class RefusedRecognition {
      processLocally = false;
      onerror: ((event: { error: string; message: string }) => void) | null = null;
      start() { this.onerror?.({ error: 'not-allowed', message: '' }); }
      stop() {} abort() {}
    }
    Object.defineProperty(globalThis, 'SpeechRecognition', { configurable: true, value: RefusedRecognition });
    const voice = harness(join(root, 'refused'), 1);
    const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never,
      config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
    await act(async () => { tree = create(<DaemonContext.Provider value={daemon}>
      <ChatInput screenGate={voice.gate} onSubmit={() => { throw new Error('unexpected chat'); }} />
    </DaemonContext.Provider>); });
    await act(async () => { tree!.root.findByType(KoreanDictation).findByType('button').props.onClick(); });
    expect(tree!.root.findAllByProps({ role: 'status' }).some(n => n.children.join('') === '마이크 사용이 허락되지 않았습니다.')).toBe(true); // the last language of the loop
    // The notice can be closed, and the composer is as it was before the press.
    const dictation = () => tree!.root.findByType(KoreanDictation);
    await act(async () => { dictation().findAll(n => n.type === 'button' && n.props['aria-label'] === '닫기')[0]!.props.onClick(); });
    expect(dictation().findAll(n => n.type === 'button')).toHaveLength(1);
    expect(dictation().findAllByProps({ role: 'status' })).toHaveLength(0);
    expect(voice.events).toEqual([]);
    expect(voice.runs()).toBe(0);
    expect(fetches).toBe(0);
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    restore('navigator', originalNavigator); restore('SpeechRecognition', originalSpeech); restore('webkitSpeechRecognition', originalWebkit);
    globalThis.fetch = originalFetch;
    rmSync(root, { recursive: true, force: true });
  }
});
