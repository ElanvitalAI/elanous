import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import { saveBotNote } from '../../../bot-memory/recall.js';
import { memoryStoreBaseRoot } from '../../../seat-memory/memory-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { DaemonSessionHistory, createDaemonRunTurn } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { OTHER_BOT_ANSWERED } from '../../../boot/bot-turn-history.js';
import { runDaemonPromptTurn } from '../../../boot/daemon-prompt-turn.js';
import { createSession, updateSessionMeta } from '../../../session/index.js';
import { SessionStore } from '../../../session/session-store.js';
import { makeSessionStoreReadThrough, wireDaemonHistoryToStore } from '../../../nexus/api/session-history-mirror.js';
import * as core from '../../../core-turn/run-core-turn.js';
import { reloadGlobalPersonaRegistry, _resetGlobalPersonaRegistryForTest } from '../../../persona/global-registry.js';
import { simWorldScenarios as original } from './bot-memory-stays-with-its-bot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-C1',
  title: 'Bot turns load only the active bot notes',
  async run(ctx) {
    const root = join(ctx.universeRoot, `turn-${ctx.seed}`);
    const personas = join(root, 'personas');
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousTestRoot = getTestStateRoot();
    const previousConfig = getElanousConfigDirOverride(), previousConfigSource = getElanousConfigDirOverrideSource();
    const observed: string[] = [];
    const brain = spyOn(core, 'runCoreTurn').mockImplementation(async (turn) => {
      const input = JSON.stringify(turn.messages);
      observed.push(input);
      const answer = input.includes('alpha private marker') ? 'alpha private marker' : input.includes('beta private marker') ? 'beta private marker' : 'plain answer';
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: answer }]);
      return { stopReason: 'end_turn', finalText: answer };
    });
    try {
      mkdirSync(personas, { recursive: true });
      for (const id of ['alpha', 'beta']) {
        writeFileSync(join(personas, `${id}.yaml`), `personaId: ${id}\ndisplayName: ${id}\nsystemPrompt: ${id} personality\nbot: {memory: true, connections: [], automations: [], callableBy: me}\n`);
      }
      process.env.ELANOUS_STATE_DIR = root;
      setTestStateRoot(root);
      setElanousConfigDir(root);
      await reloadGlobalPersonaRegistry(personas);
      const memory = memoryStoreBaseRoot();
      if (!memory.startsWith(root + '/')) throw new Error('memory root escaped test universe: ' + memory + ' vs ' + root);
      await saveBotNote(memory, 'alpha', { id: 'first', text: 'alpha private marker', source: 'chat' });
      await saveBotNote(memory, 'beta', { id: 'second', text: 'beta private marker', source: 'chat' });
      const diskDir = join(root, 'history');
      const store = new SessionStore(join(root, 'sessions'));
      let history = new DaemonSessionHistory({ diskDir });
      let unmirror = wireDaemonHistoryToStore(history, store);
      history.append('shared-chat', [{ role: 'assistant', content: 'unowned legacy content' }]);
      const http = async (personaId?: string) => runDaemonPromptTurn({ nobodyToAsk: false, history, fastPathEnabled: false, request: { sessionId: 'shared-chat', userText: 'Hello', userContent: null, source: null, effectiveSystemPrompt: 'base prompt', tools: null, personaId }, dispatchToolErrorMessage: 'No tools' });
      await http('alpha');
      await http('beta');
      unmirror();
      history = new DaemonSessionHistory({ readThrough: makeSessionStoreReadThrough(store) });
      unmirror = wireDaemonHistoryToStore(history, store);
      await http('alpha');
      await http();
      const noop = async () => {};
      const acp = createDaemonRunTurn(history, { tools: 'none', systemPrompt: 'base prompt' });
      const turn = (id: string): AcpTurnContext => ({ sessionId: 'shared-chat', cwd: root, codexArgs: [], userText: 'Hello', promptBlocks: [{ type: 'text', text: 'Hello' }], promptMeta: { elanous: { pwaPersonaId: id } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' });
      await acp(turn('beta'));
      await acp(turn('alpha'));
      unmirror();
      const [a1, b1, a2, plain, b2, a3] = observed;
      if (observed.length !== 6 || !a1?.includes('alpha private marker') || a1.includes('beta private marker') || !a1.includes('unowned legacy content') || !b1?.includes('beta private marker') || b1.includes('alpha private marker') || !a2?.includes('alpha private marker') || a2.includes('beta private marker') || !a2.includes('assistant') || !plain?.includes('unowned legacy content') || plain.includes('alpha private marker') || plain.includes('beta private marker') || !b2?.includes('beta private marker') || b2.includes('alpha private marker') || !a3?.includes('alpha private marker') || a3.includes('beta private marker')) throw new Error('C1: selected bot turn saw wrong notes or retained history: ' + JSON.stringify(observed));
      // A conversation with one bot from before its messages carried an owner goes on with that bot; another bot does not see it.
      const old = createSession();
      updateSessionMeta(old.id, meta => { meta.chatPersonaId = 'alpha'; });
      history.append(old.id, [{ role: 'user', content: 'the trip is on Friday' }, { role: 'assistant', content: 'noted, Friday' }]);
      const later = async (personaId?: string) => {
        await runDaemonPromptTurn({ nobodyToAsk: false, history, fastPathEnabled: false, request: { sessionId: old.id, userText: 'And the hotel?', userContent: null, source: null, effectiveSystemPrompt: 'base prompt', tools: null, personaId }, dispatchToolErrorMessage: 'No tools' });
        return observed.at(-1)!.includes('noted, Friday');
      };
      const seen = [await later('alpha'), await later('beta'), await later('alpha')];
      if (JSON.stringify(seen) !== '[true,false,true]') throw new Error('an old conversation must go on with its own bot only: ' + JSON.stringify(seen));
      // One conversation, through both roads a message takes: plain Elanous, then bots, then plain Elanous again.
      const http2 = (sessionId: string) => async (userText: string, personaId?: string) => {
        await runDaemonPromptTurn({ nobodyToAsk: false, history, fastPathEnabled: false, request: { sessionId, userText, userContent: null, source: null, effectiveSystemPrompt: 'base prompt', tools: null, personaId }, dispatchToolErrorMessage: 'No tools' });
        return observed.at(-1)!;
      };
      const app = (sessionId: string) => async (userText: string, personaId?: string) => {
        await acp({ ...turn(personaId ?? ''), sessionId, userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta: personaId ? { elanous: { pwaPersonaId: personaId } } : {} });
        return observed.at(-1)!;
      };
      const wrong: string[] = [];
      for (const [road, open] of [['http', http2], ['app', app]] as const) {
        const say = open(createSession().id);
        const expect = (step: string, input: string, has: readonly string[], lacks: readonly string[]) => {
          for (const text of has) if (!input.includes(text)) wrong.push(`${road} · ${step}: lacks «${text}» in ${input}`);
          for (const text of lacks) if (input.includes(text)) wrong.push(`${road} · ${step}: shows «${text}» in ${input}`);
        };
        await say('We fly to Busan on Friday');
        expect('plain, then a bot', await say('make a table of this', 'alpha'), ['We fly to Busan on Friday', 'plain answer', 'alpha personality', 'alpha private marker'], ['beta', OTHER_BOT_ANSWERED]);
        expect('bot A, then bot B', await say('and you?', 'beta'), ['We fly to Busan on Friday', 'plain answer', 'make a table of this', 'beta personality', OTHER_BOT_ANSWERED], ['alpha private marker', 'alpha personality']);
        expect('bots, then plain', await say('what is left to do?'), ['We fly to Busan on Friday', 'plain answer', 'and you?', OTHER_BOT_ANSWERED], ['alpha private marker', 'beta private marker']);
        expect('bot A again', await say('go on', 'alpha'), ['plain answer', 'alpha private marker', 'what is left to do?'], ['beta private marker']);
        expect('the person quotes A to B', await say('A told me: «alpha private marker»', 'beta'), ['A told me: «alpha private marker»'], []);
      }
      if (wrong.length) throw new Error(wrong.join('\n'));
      const prior = await original[0]!.run(ctx);
      if (!prior.ok) throw new Error(`E1: original bot memory scene failed: ${JSON.stringify(prior)}`);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'bot turn isolation', diff: String(error) };
    } finally {
      brain.mockRestore();
      setTestStateRoot(previousTestRoot ?? null);
      if (previousConfig) setElanousConfigDir(previousConfig, previousConfigSource); else resetElanousConfigDir();
      _resetGlobalPersonaRegistryForTest();
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousState;
    }
  },
}];
