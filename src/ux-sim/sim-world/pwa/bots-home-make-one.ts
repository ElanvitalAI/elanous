// BOTS-HOME-MAKE-ONE — SimKit evidence for the real bot-home state machine.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { BOT_HOME_WORDS, BOT_STARTERS, BotHomeModel } from '../../../../apps/pwa/src/lib/bots-home.js';

const modelScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTS-HOME-MODEL',
  title: 'One home for creating and managing bots',
  async run(ctx) {
    try {
      ctx.recorder.event('product', { file: 'apps/pwa/src/lib/bots-home.ts', bytes: ctx.readProduct('apps/pwa/src/lib/bots-home.ts').length });

      // C1: four independent literal checks for the four design states.
      if (BOT_HOME_WORDS.initial !== 'Create your first bot. It takes 30 seconds.') return simWorldFailure('C1 initial wording mismatch');
      if (BOT_HOME_WORDS.loading !== 'Loading your bots…') return simWorldFailure('C1 loading wording mismatch');
      if (BOT_HOME_WORDS.ready !== 'Your bots') return simWorldFailure('C1 ready wording mismatch');
      if (BOT_HOME_WORDS.error !== 'Could not load your bots.') return simWorldFailure('C1 error wording mismatch');
      ctx.recorder.event('check', { id: 'C1', states: 4 });

      const model = new BotHomeModel();
      let createCalls = 0;
      model.chooseStarter(BOT_STARTERS[0]!); // press one: choose the starter card
      const created = await model.createSelected({
        createPersona: async body => {
          createCalls += 1;
          return { personaId: `assistant-${ctx.seed}`, displayName: body.name, description: 'Keeps your schedule and mail in order' };
        },
      }); // press two: confirm the creation sheet
      if (createCalls !== 1 || created.displayName !== 'Assistant' || model.snapshot().bots.length !== 1) return simWorldFailure('C2 starter did not create exactly one listed bot');
      ctx.recorder.event('check', { id: 'C2', presses: 2, listed: created.personaId });

      model.addMemory(created.personaId, { id: 'keep', text: 'Keep this note', source: 'chat' });
      model.addMemory(created.personaId, { id: 'remove', text: 'Remove this note', source: 'chat' });
      model.removeMemory(created.personaId, 'remove');
      const nextTurn = model.nextTurnMemory(created.personaId);
      if (nextTurn.some(note => note.id === 'remove') || !nextTurn.some(note => note.id === 'keep')) return simWorldFailure('C3 removed note loaded in next turn');
      ctx.recorder.event('check', { id: 'C3', nextTurnNoteIds: nextTurn.map(note => note.id) });

      model.stopAll();
      const blocked = model.runTurn(created.personaId);
      if (blocked || model.snapshot().turnCount !== 0) return simWorldFailure('C4 bot ran after Stop all bots');
      model.startAll();
      if (!model.runTurn(created.personaId) || model.snapshot().turnCount !== 1) return simWorldFailure('C4 explicit restart did not resume one turn');
      ctx.recorder.event('check', { id: 'C4', blocked, resumed: true });

      // E1: removing a bot says what is removed while its conversations remain.
      const conversation = model.addConversation(created.personaId, 'A conversation to keep');
      const removal = model.removeBot(created.personaId);
      if (!removal.includes('bot and its memory') || model.conversations(created.personaId).length !== 1 || conversation !== 'A conversation to keep') return simWorldFailure('E1 removal did not preserve conversations');
      ctx.recorder.event('check', { id: 'E1', removal });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'scene exception');
    }
  },
}];

import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveBotNote, recallBotNotes } from '../../../bot-memory/recall.js';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

/** The home observations use the real PWA component with a controlled Nexus boundary. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTS-HOME-MAKE-ONE',
  title: 'Make and look after a bot in one place',
  async run(ctx) {
    const modelResult = await modelScenarios[0]!.run(ctx);
    if (!modelResult.ok) return modelResult;
    const root = join(ctx.universeRoot, `bots-home-${ctx.seed}`);
    const oldWindow = (globalThis as Record<string, unknown>).window;
    const globalAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    let tree: any;
    let resetRegistry: (() => void) | undefined;
    let resetConfig: (() => void) | undefined;
    let resetGate: (() => void) | undefined;
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousPersonas = process.env.ELANOUS_PERSONAS_DIR;
    try {
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { NexusProvider } = await import('../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js');
      const { default: BotsPage } = await import('../../../../apps/pwa/src/app/bots/page.js');
      const { dispatchPersonaRoute } = await import('../../../nexus/api/personas.js');
      const { dispatchBotControl } = await import('../../../nexus/api/bot-control.js');
      const { botTurnStop } = await import('../../../bots/turn-stop.js');
      const { setElanousConfigDir, resetElanousConfigDir } = await import('../../../elanous-config-dir.js');
      setElanousConfigDir(root);
      resetConfig = resetElanousConfigDir;
      resetGate = () => botTurnStop.start();
      const { reloadGlobalPersonaRegistry, getGlobalPersonaRegistry, _resetGlobalPersonaRegistryForTest } = await import('../../../persona/global-registry.js');
      resetRegistry = _resetGlobalPersonaRegistryForTest;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
      await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
      const personaApi = async (method: string, path: string, body?: unknown) => {
        const response = await dispatchPersonaRoute(new Request(`http://local${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), path);
        if (!response?.ok) throw new Error(`persona API: ${response?.status}`);
        return response.json();
      };
      const controlApi = async (action?: 'stop' | 'start') => {
        const path = '/v1/bots/control';
        const response = await dispatchBotControl(new Request(`http://local${path}`, action ? { method: 'POST', body: JSON.stringify({ action }) } : {}), path);
        if (!response?.ok) throw new Error(`bot control API: ${response?.status}`);
        return response.json();
      };
      let rejectLoad: (error: Error) => void = () => {};
      let attempts = 0;
      const created: unknown[] = [];
      const client = {
        getBotControl: async () => controlApi(),
        setBotControl: async (action: 'stop' | 'start') => controlApi(action),
        getPersonas: () => ++attempts === 1 ? new Promise((_, reject) => { rejectLoad = reject; }) : personaApi('GET', '/v1/personas'),
        createPersona: async (input: { name: string; preset: string }) => {
          created.push(input);
          return personaApi('POST', '/v1/personas', input);
        },
      };
      await act(async () => { tree = create(createElement(NexusProvider, { client }, createElement(BotsPage))); });
      if (tree.root.findByProps({ role: 'status' }).props['aria-label'] !== 'Loading bots…') throw new Error('loading state missing');
      await act(async () => { rejectLoad(new Error('offline')); });
      if (!JSON.stringify(tree.toJSON()).includes('Could not read your bots.')) throw new Error('error state missing');
      const button = (word: string) => tree.root.findAllByType('button').find((b: any) => b.props.children === word);
      await act(async () => { button('Try again').props.onClick(); });
      if (!JSON.stringify(tree.toJSON()).includes('Make your first bot. It takes 30 seconds.')) throw new Error('first and empty state missing');
      const card = tree.root.findAllByType('button').find((b: any) => b.findAllByType('strong').some((n: any) => n.children.join('') === 'Secretary'));
      await act(async () => { card.props.onClick(); });
      if (tree.root.findByType('input').props.value !== 'Secretary') throw new Error('starter name not prefilled');
      await act(async () => { button('Create').props.onClick(); for (let i = 0; i < 30 && !getGlobalPersonaRegistry().list().some(p => p.bot); i++) await new Promise(resolve => setTimeout(resolve, 5)); await new Promise(resolve => setTimeout(resolve, 5)); });
      if (JSON.stringify(created) !== JSON.stringify([{ preset: 'secretary', name: 'Secretary' }])) throw new Error('starter creation mismatch');
      const made = getGlobalPersonaRegistry().list().find(p => p.bot);
      if (!made || !tree.root.findAllByType('a').some((a: any) => String(a.props.href).includes(encodeURIComponent(made.personaId)))) throw new Error('created bot not in list');
      const botId = made.personaId;
      ctx.recorder.event('pwa.bots-home.observed', { loading: true, error: true, empty: true, starter: true });
      const active = botTurnStop.begin();
      await act(async () => { button('Stop all bots').props.onClick(); await new Promise(resolve => setTimeout(resolve, 20)); });
      if (!active.signal.aborted || !JSON.stringify(tree.toJSON()).includes('All bots are stopped.')) throw new Error('stop did not abort running work');
      let blocked = false;
      try { botTurnStop.begin(); } catch { blocked = true; }
      if (!blocked) throw new Error('stopped bot was admitted');
      await act(async () => { button('Start again').props.onClick(); await new Promise(resolve => setTimeout(resolve, 20)); });
      const resumed = botTurnStop.begin(); resumed.finish();
      if (!tree.root.findAllByType('button').some((b: any) => b.props.children === 'Stop all bots')) throw new Error('person restart missing');
      ctx.recorder.event('pwa.bots-home.stopped', { activeAborted: true, blocked: true, personRestarted: true });
      await act(async () => tree.unmount()); tree = null;

      const { BotDetail } = await import('../../../../apps/pwa/src/app/bots/detail/BotDetail.js');
      const { personaPromptForChat } = await import('../../../boot/daemon-runtime.js');
      const { memoryRoot } = await import('../../../seat-memory/memory-files.js');
      const { dispatchBotMemory } = await import('../../../nexus/api/bot-memory.js');
      let confirmation = '';
      (globalThis as Record<string, unknown>).window = { confirm: (message: string) => { confirmation = message; return true; } };
      try {
        const bot = getGlobalPersonaRegistry().get(botId);
        if (!bot?.bot) throw new Error('created bot not in registry');
        await saveBotNote(memoryRoot(), botId, { id: 'note', text: 'Remember this', source: 'chat' });
        if (!(await personaPromptForChat(botId))?.includes('Remember this')) throw new Error('bot turn did not recall note');
        const api = async (method: string, suffix = '', body?: unknown) => {
          const path = `/v1/bots/${botId}/memory${suffix}`;
          const response = await dispatchBotMemory(new Request(`http://local${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), path);
          if (!response?.ok) throw new Error(`memory API: ${response?.status}`);
          return response.json();
        };
        let failMemoryRead = false;
        const detailClient = {
          getPersonas: async () => personaApi('GET', '/v1/personas'),
          deleteBot: async (id: string) => personaApi('DELETE', `/v1/personas/${id}`),
          getBotMemory: async () => { if (failMemoryRead) throw new Error('offline'); return api('GET'); },
          editBotMemory: async (_bot: string, note: string, edit: { roomOk?: boolean }) => api('PATCH', `/${note}`, edit),
          removeBotMemory: async (_bot: string, note: string) => api('DELETE', `/${note}`),
        };
        await act(async () => { tree = create(createElement(NexusProvider, { client: detailClient }, createElement(BotDetail, { id: botId }))); });
        if (!JSON.stringify(tree.toJSON()).includes('Remember this')) throw new Error('memory note not shown');
        const toggle = tree.root.findByType('input');
        await act(async () => { toggle.props.onChange({ target: { checked: true } }); });
        if (!(await recallBotNotes(memoryRoot(), botId, { kind: 'chat' })).notes[0]?.roomOk) throw new Error('room permission was not saved');
        const remove = tree.root.findAllByType('button').find((b: any) => b.props.children === 'Remove');
        await act(async () => { remove.props.onClick(); });
        if (!JSON.stringify(tree.toJSON()).includes('Nothing remembered yet.')) throw new Error('removed note still shown');
        if ((await personaPromptForChat(botId))?.includes('Remember this')) throw new Error('removed note returned on next turn');
        ctx.recorder.event('pwa.bots-home.memory-removed', { nextTurnClear: true, roomPermissionSaved: true });
        failMemoryRead = true;
        await act(async () => { tree.unmount(); tree = create(createElement(NexusProvider, { client: detailClient }, createElement(BotDetail, { id: botId }))); });
        const text = JSON.stringify(tree.toJSON());
        if (!text.includes('Could not read memory.') || text.includes('Nothing remembered yet.')) throw new Error('memory read error was not distinguished from empty');
        failMemoryRead = false;
        await act(async () => { tree.root.findAllByType('button').find((b: any) => b.props.children === 'Try again').props.onClick(); });
        if (!JSON.stringify(tree.toJSON()).includes('Nothing remembered yet.')) throw new Error('memory retry did not show empty state');
        ctx.recorder.event('pwa.bots-home.memory-error', { distinct: true, retry: true });
        await saveBotNote(memoryRoot(), botId, { id: 'another', text: 'Delete with bot', source: 'chat' });
        const conversation = join(root, 'sessions', 'conversation.json');
        mkdirSync(join(root, 'sessions'), { recursive: true });
        writeFileSync(conversation, 'conversation stays');
        await act(async () => { tree.root.findAllByType('button').find((b: any) => b.props.children === 'Settings').props.onClick(); });
        await act(async () => { tree.root.findAllByType('button').find((b: any) => b.props.children === 'Remove bot').props.onClick(); await new Promise(resolve => setTimeout(resolve, 50)); });
        if (!confirmation.includes('memory, connections and automations') || !confirmation.includes('Conversations will stay')) throw new Error('bot deletion confirmation incomplete');
        if (!JSON.stringify(tree.toJSON()).includes('Bot removed. Conversations remain.')) throw new Error('bot removal not acknowledged');
        if (getGlobalPersonaRegistry().get(botId) || (await recallBotNotes(memoryRoot(), botId, { kind: 'chat' })).notes.length || readFileSync(conversation, 'utf8') !== 'conversation stays') throw new Error('bot deletion did not remove memory or keep conversation');
        ctx.recorder.event('pwa.bots-home.deleted', { botRemoved: true, memoryRemoved: true, conversationKept: true });
        await act(async () => tree.unmount()); tree = null;
      } finally {
        botTurnStop.start();
        resetElanousConfigDir();
        _resetGlobalPersonaRegistryForTest();
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Bots home scene incomplete', diff: String(error) };
    } finally {
      resetGate?.();
      resetConfig?.();
      resetRegistry?.();
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousPersonas === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = previousPersonas;
      if (tree) { const { act } = requirePwa('react-test-renderer'); await act(async () => tree.unmount()); }
      (globalThis as Record<string, unknown>).window = oldWindow;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = globalAct;
    }
  },
}];
