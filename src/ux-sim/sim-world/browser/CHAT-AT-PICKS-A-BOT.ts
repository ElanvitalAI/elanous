// Exercise the real chat layout and composer against simulated daemon devices.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { parsePersonaYaml } from '../../../persona/loader';
import { selectChatPersona } from '../../../../apps/pwa/src/lib/chat-persona';
import { ChatLayout } from '../../../../apps/pwa/src/components/chat/ChatLayout';
import { ChatInput } from '../../../../apps/pwa/src/components/chat/ChatInput';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { NexusProvider } from '../../../../apps/pwa/src/nexus/hooks/use-nexus-context';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client';
import { onAPage, startOwnDaemon, startScriptedBrain } from './support/own-daemon.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act, useState } = requirePwa('react');
const { create } = requirePwa('react-test-renderer');

type Bot = { personaId: string; displayName: string; description: string; bot: { memory: boolean; connections: string[]; automations: string[]; callableBy: 'me'; enabled: boolean } };
const bot = (personaId: string, displayName: string, enabled: boolean): Bot => ({
  personaId, displayName, description: `Helps with ${displayName}`,
  bot: { memory: true, connections: [], automations: [], callableBy: 'me', enabled },
});

/** The same press against the real program: its bots, its conversation, its turn. Only the brain is scripted. */
async function pickOnTheRealDaemon(root: string): Promise<void> {
  const says = 'You speak for the harbour office.';
  const brain = startScriptedBrain((request) => ({ say: JSON.stringify(request.messages).includes(says) ? 'The harbour opens at six.' : 'Nobody in particular answers.' }));
  let daemon: Awaited<ReturnType<typeof startOwnDaemon>> | undefined;
  try {
    daemon = await startOwnDaemon(root, brain.config, (universe) => {
      mkdirSync(join(universe, 'personas'), { recursive: true });
      const bot = (id: string, name: string, enabled: boolean): void => writeFileSync(join(universe, 'personas', `${id}.yaml`), [
        `personaId: ${id}`, `displayName: ${name}`, `description: Helps with the ${id}`, `systemPrompt: ${enabled ? says : 'You are asleep.'}`,
        `bot: {memory: true, connections: [], automations: [], callableBy: me, enabled: ${enabled}}`, ''].join('\n'));
      bot('harbour', '항구 도우미', true);
      bot('sleeper', 'Sleeping Office', false);
    });
    const own = daemon;
    await onAPage(`${own.origin}/app/chat/`, async () => {
      const { acp, sessionId } = await own.converse();
      const provider = { client: own.client, config: { baseUrl: own.origin, token: own.token, provider: '' }, sessionId, daemonAvailable: true, setConfig() {}, setSessionId() {} };
      const nexus = createNexusClient({ baseUrl: own.origin, token: own.token });
      let tree: any;
      const textOf = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(textOf).join('');
      const until = async (ready: () => boolean, what: string): Promise<void> => {
        const end = Date.now() + 25_000;
        while (!ready()) { assert.ok(Date.now() < end, `${what}; the page says: ${textOf(tree.root).slice(-600)}`); await act(async () => { await Bun.sleep(50); }); }
      };
      const open = () => act(async () => { tree = create(createElement(NexusProvider, { client: nexus }, createElement(DaemonContext.Provider, { value: provider }, createElement(ChatLayout)))); });
      try {
        await open();
        const input = () => tree.root.findByType(ChatInput);
        const type = async (text: string) => act(async () => { input().findByType('textarea').props.onChange({ target: { value: text } }); });
        const row = () => tree.root.findAll((node: any) => node.type === 'button' && textOf(node).includes('항구 도우미') && !node.props['aria-label'])[0];
        await type('@ㅎㄱ');
        await until(() => !!row(), 'the bot of the real daemon is not offered');
        assert.ok(!textOf(tree.root).includes('Sleeping Office'), 'a stopped bot is not offered');
        await act(async () => row().props.onClick());
        assert.ok(tree.root.findByProps({ 'data-elanous-composer': true }).findAllByProps({ 'aria-label': 'Remove bot recipient' }).length > 0, 'the chosen bot stands inside the box');
        await type('When do you open?');
        await act(async () => { input().findAllByProps({ 'aria-label': 'Send' })[0].props.onClick(); });
        await until(() => textOf(tree.root).includes('The harbour opens at six.'), 'the bot did not answer');
        const answers = (): number => tree.root.findAllByProps({ 'data-elanous-persona': 'harbour' }).filter((node: any) => textOf(node).includes('항구 도우미')).length;
        const say = async (text: string): Promise<void> => { await type(text); await act(async () => { input().findAllByProps({ 'aria-label': 'Send' })[0].props.onClick(); }); };
        const answeredBy = async (): Promise<string | undefined> => (await own.client.fetchJson<{ sessions: { id: string; answeredBy?: string }[] }>('/v1/sessions/store')).sessions.find(card => card.id === sessionId)?.answeredBy;
        await until(() => answers() === 1, 'the answer does not carry the bot');
        // Opened again, the answer is still the bot's, and the list knows who answered last.
        await act(async () => tree.unmount());
        await open();
        await until(() => textOf(tree.root).includes('The harbour opens at six.') && answers() === 1, 'the answer lost its bot when the conversation was opened again');
        assert.equal(await answeredBy(), 'harbour');
        // Called by its whole name in one go: the bot gets the words after its name.
        await say('@항구 도우미 And on Sunday?');
        await until(() => answers() === 2, 'a bot called by name did not get the message');
        assert.ok(!textOf(tree.root).includes('Nobody in particular answers.') && !textOf(tree.root).includes('@항구 도우미'), 'the name is the address, not a part of the message');
        // No such bot: Elanous answers and says why.
        await say('@등대 And you?');
        await until(() => textOf(tree.root).includes('Nobody in particular answers.') && tree.root.findAllByProps({ 'data-elanous-no-such-bot': true }).some((node: any) => textOf(node).includes('등대')), 'a name nobody has is not said');
        assert.equal(answers(), 2);
        assert.equal(await answeredBy(), undefined);
        // «Start a conversation» on the bot's own page: the service gives the conversation another id, and the bot goes along.
        await act(async () => tree.unmount());
        selectChatPersona('begun-on-the-bots-page', 'harbour', localStorage);
        window.history.replaceState(null, '', '/app/chat/?session=begun-on-the-bots-page');
        const Begun = () => { const [id, setId] = useState('begun-on-the-bots-page'); return createElement(DaemonContext.Provider, { value: { ...provider, sessionId: id, setSessionId: setId } }, createElement(ChatLayout)); };
        await act(async () => { tree = create(createElement(NexusProvider, { client: nexus }, createElement(Begun))); });
        await until(() => localStorage.getItem('elanous:chat:persona:begun-on-the-bots-page') === null, 'the conversation kept the id the service does not know');
        await say('Are you there?');
        await until(() => answers() === 1, 'a conversation begun on the page of a bot is not answered by the bot');
        const named = new URLSearchParams(window.location.search).get('session') ?? '';
        assert.equal(localStorage.getItem(`elanous:chat:persona:${named}`), 'harbour', 'a reload of the address opens another conversation');
      } finally { if (tree) await act(async () => tree.unmount()); acp.close(); }
    });
  } finally { await daemon?.stop(); brain.stop(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-AT-PICKS-A-BOT',
  title: 'Pick a bot in chat with one press',
  async run(ctx) {
    try { await pickOnTheRealDaemon(ctx.universeRoot); } catch (error) { return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error)); }
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/app/chat/' });
    const keys = ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Event', 'CustomEvent', 'IS_REACT_ACT_ENVIRONMENT', 'requestAnimationFrame', 'fetch'] as const;
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    let tree: any;
    let bots: Bot[] = [];
    let holdBotRead: Promise<{ personas: Bot[]; count: number }> | null = null;
    const turns: any[] = [];
    const listeners = new Set<(frame: unknown) => void>();
    const files = [{ name: 'note.txt', relPath: 'note.txt', isDir: false }];
    try {
      for (const key of keys) {
        const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'fetch' ? async () => new Response('{}', { status: 200 }) : key === 'requestAnimationFrame'
          ? (fn: () => void) => { fn(); return 1; } : dom.window[key as keyof Window];
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }
      const acp = {
        ready: Promise.resolve('chat-1'), close() {}, onAny: () => () => {}, onRequest: () => () => {},
        on(kind: string, cb: (frame: unknown) => void) { if (kind === 'sessionUpdate') listeners.add(cb); return () => listeners.delete(cb); },
        async send(method: string, body: any) {
          if (method === 'elanous/mail/thread') return { seats: [{ id: 'OP', title: 'Operations' }], items: [] };
          if (method === 'elanous/fs/list') return { cwd: '/work', entries: files.filter(f => f.name.startsWith(body.query)) };
          if (method === 'elanous/skills/list') return { entries: [] };
          if (method === 'session/prompt') {
            turns.push(body);
            for (const listener of listeners) listener({ params: { sessionId: 'chat-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello from the bot' } } } });
          }
          return { stopReason: 'end_turn' };
        },
      };
      const daemon = {
        connectAcp: () => acp, voiceWsUrl: () => '', voiceCost: async () => ({}),
        subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {},
        fetchResponse: async () => new Response(JSON.stringify({ decisions: [], items: [] }), { status: 200 }),
        fetchJson: async (path: string) => {
          if (path.startsWith('/v1/personas/')) {
            const id = decodeURIComponent(path.slice('/v1/personas/'.length));
            const found = bots.find(b => b.personaId === id);
            if (!found) throw new Error('HTTP 404');
            return { persona: found };
          }
          if (path === '/v1/personas') return { personas: bots, count: bots.length };
          return { messages: [] };
        },
        promptStream: async (body: unknown) => { turns.push(body); return { sessionId: 'chat-1', text: 'Hello from the bot', stopReason: 'end_turn' }; },
      };
      const nexus = { baseUrl: 'http://localhost', getPersonas: async () => holdBotRead ?? ({ personas: [...bots], count: bots.length }), getBotControl: async () => ({ stopped: false }) };
      const provider = { client: daemon, config: { baseUrl: 'http://localhost', token: '', provider: '' }, sessionId: 'chat-1', daemonAvailable: true, setConfig() {}, setSessionId() {} };
      const mount = async () => { await act(async () => {
        tree = create(createElement(NexusProvider, { client: nexus }, createElement(DaemonContext.Provider, { value: provider }, createElement(ChatLayout))));
      }); };
      const unmount = async () => { if (tree) await act(async () => tree.unmount()); tree = undefined; dom.window.localStorage.clear(); dom.window.sessionStorage.clear(); };
      const composer = () => tree.root.findByType(ChatInput).findByType('textarea');
      const type = async (text: string) => act(async () => { composer().props.onChange({ target: { value: text } }); });
      const showFiles = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
      const snapshot = () => JSON.stringify(tree.toJSON());
      const pick = async (name: string) => {
        const textOf = (n: any): string => typeof n === 'string' ? n : (n.children ?? []).map(textOf).join('');
        const node = tree.root.findAll((n: any) => (n.type === 'button' || n.props.role === 'button') && textOf(n).includes(name))[0];
        assert.ok(node, `missing bot row ${name}`);
        await act(async () => { if (node.props.onClick) node.props.onClick(); else node.props.onMouseDown({ preventDefault() {} }); });
      };
      const send = async () => act(async () => { tree.root.findByType(ChatInput).findByProps({ 'aria-label': 'Send' }).props.onClick(); await Promise.resolve(); });

      // C1: The disabled bot must not be shown, and the active bot precedes files.
      bots = [bot('helper', 'Helper', true), bot('sleeping', 'Sleeping', false)];
      await mount();
      await type('@'); await showFiles();
      let rendered = snapshot();
      assert.ok(rendered.includes('Helper'), 'the active bot is offered');
      assert.ok(rendered.includes('Helps with Helper'), 'the row explains the bot');
      assert.ok(!rendered.includes('Sleeping'), 'the disabled bot is not offered');
      // The fixture must describe something the production persona loader can actually store.
      const stored = parsePersonaYaml('personaId: sleeping\ndisplayName: Sleeping\nbot: {memory: true, connections: [], automations: [], callableBy: me, enabled: false}\n', 'sleeping.yaml');
      assert.ok(stored.ok && (stored.profile.bot as { enabled?: boolean } | undefined)?.enabled === false, 'the stopped bot state survives the production persona loader');
      assert.ok(rendered.includes('note.txt') && rendered.indexOf('Helper') < rendered.indexOf('note.txt'), 'bot row precedes file row');
      await type('@Hel'); await showFiles();
      assert.ok(snapshot().includes('Helper'), 'bot name filters the list');
      await type('@'); await showFiles();
      await pick('Helper');
      await type('Please help'); await send();
      assert.equal(turns.length, 1, 'one turn is sent');
      const wire = JSON.stringify(turns[0]);
      assert.ok(wire.includes('helper') && wire.includes('Please help') && wire.includes('chat-1'), 'turn carries the bot, unchanged text, and current conversation');
      rendered = snapshot();
      assert.ok(rendered.includes('Hello from the bot'), 'answer is visible');
      const identity = tree.root.findAllByProps({ 'data-elanous-persona': 'helper' });
      assert.ok(identity.some((node: any) => node.findAllByType('span').some((span: any) => span.children.includes('Helper'))), 'answer carries the bot name');
      await unmount();

      // C2: no bots leaves the existing file picker usable.
      bots = []; turns.length = 0;
      await mount(); await type('@'); await showFiles();
      rendered = snapshot();
      assert.ok(rendered.includes('note.txt') && rendered.includes('Operations'), 'existing seat and file rows remain');
      assert.ok(rendered.indexOf('Operations') < rendered.indexOf('note.txt'), 'existing seat remains above files');
      assert.ok(!rendered.includes('Helper') && !rendered.includes('Sleeping'), 'no bot rows');
      await unmount();

      // Korean initials, Enter, composition, and chip removal use the same picker.
      bots = [bot('korean', '도우미', true)];
      await mount(); await type('@ㄷㅇㅁ'); await showFiles();
      const koreanRow = tree.root.findAllByType('button').find((node: any) => node.children.some((child: any) => child?.children?.includes('도우미')));
      assert.ok(koreanRow, 'Korean initials find the bot');
      assert.ok(koreanRow.props.className.includes('min-h-11'), 'bot row has a 44px minimum');
      await act(async () => composer().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} }));
      assert.equal(composer().props.value, '@ㄷㅇㅁ', 'composition does not select a row');
      await act(async () => composer().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} }));
      assert.equal(composer().props.value, '', 'Enter selects the bot');
      await act(async () => tree.root.findByProps({ 'aria-label': 'Remove bot recipient' }).props.onClick());
      assert.equal(tree.root.findAllByProps({ 'aria-label': 'Remove bot recipient' }).length, 0, 'the chip can be removed');
      await unmount();

      // E1: deletion after selection must not send or erase the draft.
      bots = [bot('helper', 'Helper', true)]; turns.length = 0;
      await mount(); await type('@'); await showFiles(); await pick('Helper');
      await type('Keep this draft'); bots = []; await send();
      assert.equal(turns.length, 0, 'no turn is sent after deletion');
      assert.equal(composer().props.value, 'Keep this draft', 'draft stays in the box');
      assert.ok(tree.root.findAllByProps({ role: 'alert' }).length > 0 || tree.root.findAllByProps({ role: 'status' }).some((n: any) => JSON.stringify(n.children).includes('bot')), 'one plain notice explains the missing bot');
      await unmount();

      // A late validation response must not send after the person removes the chip.
      bots = [bot('helper', 'Helper', true)]; turns.length = 0;
      await mount(); await type('@'); await showFiles(); await pick('Helper'); await type('Still here');
      let finishRead!: (result: { personas: Bot[]; count: number }) => void;
      holdBotRead = new Promise(resolve => { finishRead = resolve; });
      await send();
      await act(async () => tree.root.findByProps({ 'aria-label': 'Remove bot recipient' }).props.onClick());
      await act(async () => { finishRead({ personas: bots, count: bots.length }); await holdBotRead; });
      holdBotRead = null;
      assert.equal(turns.length, 0, 'removing the chip cancels the pending selection');
      assert.equal(composer().props.value, 'Still here', 'late validation keeps the draft');
      await unmount();

      // Leaving the conversation while validation is in flight must not send later.
      await mount(); await type('@'); await showFiles(); await pick('Helper'); await type('Do not send later');
      holdBotRead = new Promise(resolve => { finishRead = resolve; });
      await send(); await unmount();
      await act(async () => { finishRead({ personas: bots, count: bots.length }); await holdBotRead; });
      holdBotRead = null;
      assert.equal(turns.length, 0, 'unmount cancels a pending bot selection');
      ctx.recorder.event('chat.at.bot', { activeBotFirst: true, noBotPreservesFiles: true, removedDraftPreserved: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
    } finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
      dom.window.close();
    }
  },
}];
