// DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT (대표 12-08 · DESKTOP-SHELL-REDESIGN §4f) — the Terminal mode's top-right chat conducts
// the open terminals: a turn there carries the open cells (⚠ first · same conversation), the conductor tools send a line to
// the chosen cells once each, sum the cells up in one line each and suggest one cell (nothing runs until a click); with no
// cell the tools are off; past `conductor.max_cells` the rest is «+n more»; back in the Chat mode it is the same conversation
// with the tools off and no cell context on the turn. Real CellShell · real ConductorBar · real runChatTurnAcp · real policy
// YAML · synthetic pane events (the Overview read) and a fake ACP connection.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type Check = { name: string; ok: boolean; observed: unknown };

type Pane = { terminalId: string; state: string; tail: string[] };
const terminalCell = (id: string, launcher: string) => ({ id, kind: 'terminal', terminalId: `t-${id}`, launcher });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT',
  title: 'The Terminal mode chat conducts the open terminals and stays the same conversation',
  async run(ctx) {
    const { window: win } = new JSDOM('<main></main>', { url: 'http://device/app/chat/?project=demo&mode=terminal', pretendToBeVisual: true });
    win.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const globals = globalThis as Record<string, unknown>;
    // The page reads the DOM's own classes and storage from the global scope, as in a browser tab.
    const domGlobals = ['HTMLElement', 'Element', 'Node', 'HTMLInputElement', 'HTMLTextAreaElement', 'KeyboardEvent', 'MouseEvent', 'MutationObserver',
      'getComputedStyle', 'localStorage', 'sessionStorage', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia'] as const;
    const winRecord = win as unknown as Record<string, unknown>;
    // JSDOM lays nothing out: scrolling the history is a no-op (overview-render does the same).
    win.HTMLElement.prototype.scrollTo = function scrollTo() {};
    if (typeof winRecord.matchMedia !== 'function') winRecord.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
    const keys = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', ...domGlobals] as const;
    const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globals, key));
    const values: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, IS_REACT_ACT_ENVIRONMENT: true };
    for (const key of domGlobals) values[key] = typeof winRecord[key] === 'function' && /^[a-z]/.test(key) ? (winRecord[key] as (...a: unknown[]) => unknown).bind(win) : winRecord[key];
    for (const key of keys) Object.defineProperty(globals, key, { value: values[key], configurable: true, writable: true });
    const react = requirePwa('react') as {
      createElement(c: unknown, p: object | null, ...k: unknown[]): unknown; act(run: () => void | Promise<void>): Promise<void>;
      useState<T>(initial: T): [T, (next: (prev: T) => T) => void]; useEffect(run: () => void | (() => void), deps: unknown[]): void;
    };
    const { createElement, act } = react;
    const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: Element): { render(element: unknown): void; unmount(): void } };
    const root = createRoot(win.document.querySelector('main')!);
    const checks: Check[] = [];
    const check = (name: string, ok: boolean, observed: unknown) => checks.push({ name, ok, observed });
    try {
      // PWA modules load by path at run time (the PWA's own compiler settings — `@/` paths, JSX — stay out of the root project).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's types are checked by its own project
      const pwa = (path: string): Promise<any> => import(`../../../../apps/pwa/src/${path}`);
      const { cellLayoutPolicy, saveCellState, defaultCellState, openCell } = await pwa('lib/cell-layout.ts');
      const { conductorPolicy } = await pwa('lib/conductor-view.ts');
      const { runChatTurnAcp } = await pwa('lib/chat-runtime.ts');
      const { CellShell } = await pwa('components/cells/CellShell.tsx');
      const { CONDUCTOR_NOTE_EVENT, conductorNoteFor, useConductorTurnMeta } = await pwa('lib/conductor-view.ts');
      // The conversation: the chat history keeps every conductor note on the same event ChatLayout listens to (ChatLayout's own
      // handling of that event is proven on the real ChatLayout in ChatLayout.test.tsx — mounting the full chat here would leave
      // its lazily-loaded parts resolved for the other test files of the same process).
      // What each mounted chat would put on its next turn (the chat reads it from its own shell at send time).
      const turnMetaOf = new Map<string, () => unknown>();
      const ChatHistoryStub = ({ sessionId }: { sessionId: string }) => {
        turnMetaOf.set(sessionId, useConductorTurnMeta());
        const [notes, setNotes] = react.useState<string[]>([]);
        react.useEffect(() => {
          const receive = (event: Event) => {
            const note = conductorNoteFor((event as CustomEvent).detail, sessionId);
            if (note) setNotes((prev) => [...prev, note.text]);
          };
          win.addEventListener(CONDUCTOR_NOTE_EVENT, receive);
          return () => win.removeEventListener(CONDUCTOR_NOTE_EVENT, receive);
        }, []);
        return createElement('ol', { 'data-chat-history': '' }, ...notes.map((note, i) => createElement('li', { key: i }, note)));
      };
      const { DaemonContext } = await pwa('components/providers/DaemonProvider.tsx');
      const { SELECT_DESKTOP_MODE_EVENT } = await pwa('lib/desktop-space.ts');
      const policy = cellLayoutPolicy();
      const conductor = conductorPolicy();

      let panes: Pane[] = [];
      const inputs: Array<{ terminalId: string; line: string }> = [];
      let unreachable = '';
      // One fake daemon for the chat and the cells: only the ACP / HTTP boundary is synthetic.
      const acpFor = (sessionId: string) => ({
        ready: Promise.resolve(sessionId),
        on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {}, onState: () => () => {}, close: () => {},
        send: async (method: string, params: { terminalId: string; line: string }) => {
          if (method === 'terminal/line' && params.terminalId === unreachable) throw new Error('socket closed');
          if (method === 'terminal/line') { inputs.push({ terminalId: params.terminalId, line: params.line }); return { state: 'sent' }; }
          return method === 'elanous/skills/list' ? { entries: [] } : { stopReason: 'end_turn' };
        },
      });
      const client = {
        fetchJson: async (path: string) => (path.startsWith('/v1/desktop/overview') ? { panes } : path === '/v1/projects' ? { projects: [] } : { messages: [] }),
        fetchResponse: async () => new Response(JSON.stringify({ decisions: [], items: [] }), { status: 200 }),
        connectAcp: (options?: { sessionId?: string }) => acpFor(options?.sessionId ?? 'conv-1'),
        subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
        promptStream: async () => ({ sessionId: 'conv-1', text: '', stopReason: 'end_turn' }),
        voiceWsUrl: () => '', voiceCost: async () => ({}),
      };
      const daemonFor = (sessionId: string) => ({ client, config: { baseUrl: 'http://device', token: '', provider: 'sim' }, sessionId, setConfig: () => {}, setSessionId: () => {} });
      const daemon = daemonFor('conv-1');
      const Terminal = ({ terminalId }: { terminalId: string }) => createElement('pre', { 'data-fake-terminal': terminalId });
      const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
      const mount = async (cells: ReturnType<typeof terminalCell>[], nextPanes: Pane[]) => {
        await act(async () => root.render(null));
        panes = nextPanes;
        let state = defaultCellState(policy, (kind: string) => `${kind}-main`);
        for (const cell of cells) state = openCell(state, cell as never, policy);
        saveCellState(win.localStorage, policy, 'demo', state);
        win.history.replaceState(null, '', '/app/chat/?project=demo&mode=terminal');
        await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon },
          createElement(CellShell, { desktopSpaces: true, Terminal, children: createElement(ChatHistoryStub, { sessionId: 'conv-1' }) }))));
        await settle();
      };
      const doc = win.document;
      const bar = () => doc.querySelector('[data-el="conductor-view"]');
      const promptMetas: unknown[] = [];
      const turn = async (text: string, sessionId = 'conv-1') => {
        const acp = { on: () => () => {}, onState: () => () => {}, send: async (method: string, params: Record<string, unknown>) => {
          if (method === 'session/prompt') promptMetas.push({ sessionId: params.sessionId, meta: params._meta ?? null });
          return { stopReason: 'end_turn' };
        } };
        await runChatTurnAcp(acp as never, text, { client: client as never, sessionId, provider: 'sim', setSessionId: () => {} },
          { conductor: (turnMetaOf.get(sessionId) ?? (() => null))() });
        return promptMetas.at(-1) as { sessionId: string; meta: { elanous?: { conductor?: { cells: Array<{ body: string; state: string; lastLine: string }>; more: number } } } | null };
      };

      const main = doc.querySelector('main')!;
      const chatText = (host: Element = main) => host.querySelector('[aria-label="Conversation"]')?.textContent ?? '';
      const typeLine = async (text: string) => {
        const line = doc.querySelector('[data-el="conductor-line"]') as HTMLInputElement;
        await act(async () => {
          Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(line, text);
          line.dispatchEvent(new win.Event('input', { bubbles: true }));
        });
      };

      // (a) three cells: codex working · claude needs you · shell idle → the turn's context lists claude first, 3 rows, same conversation.
      const three = [terminalCell('codex', 'codex'), terminalCell('claude', 'claude'), terminalCell('shell', 'shell')];
      await mount(three, [
        { terminalId: 't-codex', state: 'running', tail: ['bun test', 'running 3/9'] },
        { terminalId: 't-claude', state: 'needs-reply', tail: ['Allow this edit? (y/n)'] },
        { terminalId: 't-shell', state: 'idle', tail: ['$ ', ''] },
      ]);
      const sent = await turn('왼쪽 칸에 테스트 돌려줘');
      ctx.recorder.event('desktop.conductor.turn-meta', { meta: sent.meta });
      const rows = sent.meta?.elanous?.conductor?.cells ?? [];
      check('a context claude first', sent.sessionId === 'conv-1' && rows.map((r) => r.body).join(',') === 'claude,codex,shell'
        && rows[0]?.state === 'needs-reply' && rows[0]?.lastLine === 'Allow this edit? (y/n)' && rows[1]?.lastLine === 'running 3/9'
        && main.querySelector('[aria-label="Conversation"]')?.getAttribute('data-chat-view') === 'conductor'
        && bar()?.querySelector('[data-el="conductor-label"]')?.textContent === 'Conductor', { sessionId: sent.sessionId, rows });

      // (a2) a second window open at the same time on another conversation (Chat mode): its turn carries no cells, this one's still does.
      const secondHost = doc.createElement('div');
      doc.body.appendChild(secondHost);
      const second = createRoot(secondHost);
      win.history.replaceState(null, '', '/app/chat/?project=other&mode=chat');
      await act(async () => second.render(createElement(DaemonContext.Provider, { value: daemonFor('conv-2') },
        createElement(CellShell, { desktopSpaces: true, Terminal, children: createElement(ChatHistoryStub, { sessionId: 'conv-2' }) }))));
      await settle();
      const other = await turn('elsewhere', 'conv-2');
      const still = await turn('and here?', 'conv-1');
      check('a2 other conversation no context', other.sessionId === 'conv-2' && other.meta?.elanous?.conductor === undefined
        && secondHost.querySelector('[aria-label="Conversation"]')?.getAttribute('data-chat-view') === 'plain'
        && still.meta?.elanous?.conductor?.cells.length === 3, { other: other.meta, still: still.meta?.elanous?.conductor?.cells.length });

      // (b) «run the tests in all three» with two chosen → one line per chosen cell, once each; the receipt is in the real chat.
      await act(async () => { (doc.querySelector('[data-el="conductor-cell"][data-cell="shell"] input') as HTMLInputElement).click(); });
      await typeLine('bun test');
      await act(async () => { (doc.querySelector('[data-el="conductor-send"]') as HTMLButtonElement).click(); });
      await settle();
      check('b send to chosen cells once', JSON.stringify(inputs) === JSON.stringify([
        { terminalId: 't-claude', line: 'bun test' }, { terminalId: 't-codex', line: 'bun test' },
      ]) && chatText().includes('Sent «bun test» to 2 of 2 cells.'), { inputs, chat: chatText().slice(-200) });
      // The second window's conversation got none of it.
      check('b3 other window chat untouched', (secondHost.querySelector('[data-chat-history]')?.children.length ?? -1) === 0
        && chatText().includes('Sent «bun test»'), { other: secondHost.querySelector('[data-chat-history]')?.textContent });
      await act(async () => second.unmount());
      secondHost.remove();
      // One chosen cell cannot be reached: the conversation says so (the other still gets its line).
      unreachable = 't-codex';
      await typeLine('echo hi');
      await act(async () => { (doc.querySelector('[data-el="conductor-send"]') as HTMLButtonElement).click(); });
      await settle();
      unreachable = '';
      check('b2 failed write said in the chat', inputs.length === 3 && inputs[2]?.terminalId === 't-claude'
        && chatText().includes('Sent «echo hi» to 1 of 2 cells. 1 could not be reached.'), { inputs: inputs.length, chat: chatText().slice(-200) });

      // (c) summary → one line per cell, into the same (real) conversation.
      await act(async () => { (doc.querySelector('[data-el="conductor-summary"]') as HTMLButtonElement).click(); });
      await settle();
      const summary = ['claude · Waiting for you · Allow this edit? (y/n)', 'codex · Running · running 3/9', 'shell · Idle · $'];
      check('c summary one line per cell', summary.every((row) => chatText().includes(row)), chatText().slice(-300));

      // (d) suggest → one picker item, nothing runs until the click.
      const before = inputs.length;
      await act(async () => { (doc.querySelector('[data-el="conductor-suggest"]') as HTMLButtonElement).click(); });
      const items = doc.querySelectorAll('[data-el="conductor-suggestion"]');
      check('d suggest one item no run', items.length === 1 && items[0]?.getAttribute('data-cell') === 'claude' && inputs.length === before,
        { items: items.length, cell: items[0]?.getAttribute('data-cell'), inputs: inputs.length - before });

      // (g) back to the Chat mode → the same conversation, the summary still in its history, the tools off, no cell context.
      await act(async () => { win.dispatchEvent(new win.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'chat' })); });
      await settle();
      const chatTurn = await turn('back in chat');
      const section = main.querySelector('[aria-label="Conversation"]');
      check('g chat mode same conversation', section?.getAttribute('data-conversation-id') === 'conv-1' && section?.getAttribute('data-chat-view') === 'plain'
        && !bar() && chatTurn.sessionId === 'conv-1' && chatTurn.meta?.elanous?.conductor === undefined && turnMetaOf.get('conv-1')?.() === null
        && summary.every((row) => chatText().includes(row)) && chatText().includes('Sent «bun test» to 2 of 2 cells.'),
      { view: section?.getAttribute('data-chat-view'), bar: !!bar(), meta: chatTurn.meta, chat: chatText().slice(-300) });

      // (e) no cell → the tools are off and one line says why.
      await mount([], []);
      const emptyTurn = await turn('anything open?');
      check('e no cells tools off', bar()?.getAttribute('data-conductor-tools') === 'off' && !doc.querySelector('[data-el="conductor-send"]')
        && doc.querySelectorAll('[data-el="conductor-empty"]').length === 1 && doc.querySelector('[data-el="conductor-empty"]')?.textContent === conductor.emptyNote
        && emptyTurn.meta?.elanous?.conductor === undefined, { tools: bar()?.getAttribute('data-conductor-tools'), meta: emptyTurn.meta });

      // (f) max_cells + 2 cells → max_cells rows and «+2 more».
      const many = Array.from({ length: conductor.maxCells + 2 }, (_, i) => terminalCell(`c${i}`, 'shell'));
      await mount(many, many.map((cell) => ({ terminalId: cell.terminalId, state: 'idle', tail: ['$'] })));
      const capped = await turn('status?');
      check('f capped with more', capped.meta?.elanous?.conductor?.cells.length === 6 && capped.meta?.elanous?.conductor?.more === 2
        && doc.querySelectorAll('[data-el="conductor-cell"]').length === 6 && doc.querySelector('[data-el="conductor-more"]')?.textContent === '+2 more',
      { cells: capped.meta?.elanous?.conductor?.cells.length, more: capped.meta?.elanous?.conductor?.more });

      for (const entry of checks) ctx.recorder.event('desktop.conductor.check', entry);
      const failed = checks.find((entry) => !entry.ok);
      return failed ? { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` } : { ok: true };
    } finally {
      await act(async () => root.unmount());
      keys.forEach((key, index) => {
        const descriptor = saved[index];
        if (descriptor) Object.defineProperty(globals, key, descriptor);
        else delete globals[key];
      });
      win.close();
    }
  },
}];
