import { createRequire } from 'node:module';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECT-BOTS-HOME',
  title: 'A person makes and stops a writer bot',
  async run(ctx) {
    const root = join(ctx.universeRoot, `connect-bots-${ctx.seed}`);
    const env = globalThis as Record<string, unknown>;
    const oldAct = env.IS_REACT_ACT_ENVIRONMENT;
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousPersonas = process.env.ELANOUS_PERSONAS_DIR;
    let tree: any;
    let cleanup: (() => void) | undefined;
    let restoreBrain: (() => void) | undefined;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      ctx.recorder.event('product', { file: 'apps/pwa/src/app/bots/page.tsx', bytes: ctx.readProduct('apps/pwa/src/app/bots/page.tsx').length });
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { NexusProvider } = await import('../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js');
      const { default: BotsPage } = await import('../../../../apps/pwa/src/app/bots/page.js');
      const { dispatchPersonaRoute } = await import('../../../nexus/api/personas.js');
      const { dispatchBotControl } = await import('../../../nexus/api/bot-control.js');
      const { botTurnStop } = await import('../../../bots/turn-stop.js');
      const { spyOn } = await import('bun:test');
      const coreTurn = await import('../../../core-turn/run-core-turn.js');
      const { runDaemonPromptTurn } = await import('../../../boot/daemon-prompt-turn.js');
      const { DaemonSessionHistory } = await import('../../../boot/daemon-runtime.js');
      const { setElanousConfigDir, resetElanousConfigDir } = await import('../../../elanous-config-dir.js');
      const { reloadGlobalPersonaRegistry, _resetGlobalPersonaRegistryForTest } = await import('../../../persona/global-registry.js');
      setElanousConfigDir(root);
      cleanup = () => { botTurnStop.start(); resetElanousConfigDir(); _resetGlobalPersonaRegistryForTest(); };
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
      await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
      const personaApi = async (method: string, body?: unknown) => {
        const path = '/v1/personas';
        const response = await dispatchPersonaRoute(new Request(`http://local${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), path);
        if (!response?.ok) throw new Error(`persona API: ${response?.status}`);
        return response.json();
      };
      const controlApi = async (action?: 'stop' | 'start') => {
        const path = '/v1/bots/control';
        const response = await dispatchBotControl(new Request(`http://local${path}`, action ? { method: 'POST', body: JSON.stringify({ action }) } : {}), path);
        if (!response?.ok) throw new Error(`control API: ${response?.status}`);
        return response.json();
      };
      const calls: unknown[] = [];
      let creation: Promise<{ persona: { personaId: string } }> | undefined;
      const client = {
        getPersonas: () => personaApi('GET'),
        createPersona: (body: unknown) => { calls.push(body); creation = personaApi('POST', body); return creation; },
        getBotControl: () => controlApi(),
        setBotControl: (action: 'stop' | 'start') => controlApi(action),
      };
      await act(async () => { tree = create(createElement(NexusProvider, { client }, createElement(BotsPage))); });
      if (!JSON.stringify(tree.toJSON()).includes('Make your first bot. It takes 30 seconds.')) throw new Error('E1 empty state missing');
      const card = tree.root.findAllByType('button').find((b: any) => b.findAllByType('strong').some((n: any) => n.children.join('') === 'Writer'));
      await act(async () => { card.props.onClick(); });
      if (tree.root.findByType('input').props.value !== 'Writer') throw new Error('U1 writer not prefilled');
      const button = (word: string) => tree.root.findAllByType('button').find((b: any) => b.props.children === word);
      await act(async () => { button('Create').props.onClick(); await creation; });
      if (JSON.stringify(calls) !== JSON.stringify([{ preset: 'writer', name: 'Writer' }])) throw new Error('C1 writer creation request mismatch');
      if (!tree.root.findAllByType('a').some((a: any) => String(a.props.href).startsWith('/bots/detail?id=') && a.findAllByType('strong').some((n: any) => n.children.join('') === 'Writer'))) throw new Error('C1 writer absent from list');
      ctx.recorder.event('pwa.writer.created', { presses: 2, listed: true });
      const made = await creation;
      if (!made?.persona.personaId) throw new Error('C1 writer id missing');
      await act(async () => { tree.unmount(); tree = create(createElement(NexusProvider, { client }, createElement(BotsPage))); });
      const persistedWriter = tree.root.findAllByType('a').find((a: any) => a.props.href === `/bots/detail?id=${encodeURIComponent(made.persona.personaId)}` && a.findAllByType('strong').some((n: any) => n.children.join('') === 'Writer'));
      if (!persistedWriter || calls.length !== 1) throw new Error('C1 writer did not survive page reload');
      ctx.recorder.event('pwa.writer.reloaded', { listed: true, createdOnce: true });
      let callsToBrain = 0;
      let started!: () => void;
      let release!: () => void;
      const entered = new Promise<void>(resolve => { started = resolve; });
      const brain = spyOn(coreTurn, 'runCoreTurn');
      restoreBrain = () => brain.mockRestore();
      brain.mockImplementation(async turn => {
        callsToBrain++; started();
        if (callsToBrain > 1) return { stopReason: 'end_turn', finalText: 'Unexpected answer.' };
        await new Promise<void>(resolve => { release = resolve; turn.signal!.addEventListener('abort', () => resolve(), { once: true }); });
        return turn.signal!.aborted ? { stopReason: 'aborted', finalText: '' } : { stopReason: 'end_turn', finalText: 'Unexpected answer.' };
      });
      const options = {
        history: new DaemonSessionHistory(),
        request: { sessionId: 'writer-session', userText: 'hello', effectiveSystemPrompt: 'Base', personaId: made.persona.personaId },
        dispatchToolErrorMessage: 'unavailable', fastPathEnabled: false,
      } as unknown as Parameters<typeof runDaemonPromptTurn>[0];
      const pending = runDaemonPromptTurn(options);
      await entered;
      await act(async () => { button('Stop all bots').props.onClick(); });
      release();
      const interrupted = await pending;
      if (interrupted.text !== '' || interrupted.stopReason !== 'aborted' || !JSON.stringify(tree.toJSON()).includes('All bots are stopped.')) throw new Error('C2 active bot answered after stop');
      let blocked = false;
      try { await runDaemonPromptTurn(options); } catch (error) { blocked = error instanceof Error && error.message === 'All bots are stopped'; }
      if (!blocked || callsToBrain !== 1) throw new Error('C2 stopped bot answered or reached brain');
      brain.mockImplementation(async () => { callsToBrain++; return { stopReason: 'end_turn', finalText: 'Writer is back.' }; });
      await act(async () => { button('Start again').props.onClick(); });
      const resumed = await runDaemonPromptTurn(options);
      if (resumed.text !== 'Writer is back.' || Number(callsToBrain) !== 2 || !button('Stop all bots')) throw new Error('C2 restarted bot did not answer');
      ctx.recorder.event('pwa.bots.stopped', { activeAborted: true, blocked: true, restarted: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Bots home connection incomplete');
    } finally {
      if (tree) { const { act } = requirePwa('react-test-renderer'); await act(async () => tree.unmount()); }
      restoreBrain?.();
      cleanup?.();
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousPersonas === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = previousPersonas;
      env.IS_REACT_ACT_ENVIRONMENT = oldAct;
    }
  },
}];
