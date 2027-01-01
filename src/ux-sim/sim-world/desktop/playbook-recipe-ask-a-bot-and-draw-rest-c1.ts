// The composer chooses the bot; the real turn runtime and message renderer carry its identity.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-RECIPE-ASK-A-BOT-AND-DRAW-REST-C1',
  title: 'The chosen bot names its answer',
  async run(ctx) {
    const old = await previous[0]!.run(ctx);
    if (!old.ok) return old;
    const React = requirePwa('react') as { createElement: (...args: any[]) => any };
    type Node = { type: unknown; props: Record<string, any>; find: (fn: (n: Node) => boolean) => Node; findAllByType: (type: string) => Node[]; findByType: (type: string) => Node };
    const { act, create } = requirePwa('react-test-renderer') as { act: (fn: () => void | Promise<void>) => Promise<void>; create: (node: unknown) => { root: Node; unmount: () => void } };
    const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (node: unknown) => string };
    const { ChatInput } = await import('../../../../apps/pwa/src/components/chat/ChatInput.js');
    const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage.js');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { NexusProvider } = await import('../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js');
    const { runChatTurnStreaming } = await import('../../../../apps/pwa/src/lib/chat-runtime.js');
    const bots = [{ personaId: 'atlas', displayName: 'Atlas', bot: { enabled: true } }, { personaId: 'mira', displayName: 'Mira', bot: { enabled: true } }];
    const nexus = { getPersonas: async () => ({ personas: bots }), getBotControl: async () => ({ stopped: false }) };
    const requests: unknown[] = [];
    const client = {
      listSeatRequests: async () => ({ items: [], seats: [] }),
      fetchJson: async (path: string) => ({ persona: bots.find(b => path === `/v1/personas/${b.personaId}`) }),
      promptStream: async (body: unknown) => { requests.push(body); return { text: 'I can help.', sessionId: 'one', stopReason: 'end_turn' }; },
    };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'one', setSessionId: () => {}, setConfig: () => {} };
    let turn: Promise<Awaited<ReturnType<typeof runChatTurnStreaming>>> | undefined;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let tree!: ReturnType<typeof create>;
    try {
      await act(async () => { tree = create(React.createElement(NexusProvider, { client: nexus as never }, React.createElement(DaemonContext.Provider, { value: daemon as never }, React.createElement(ChatInput, { canSubmitBot: () => true, onSubmit: (text: string, personaId?: string) => { turn = runChatTurnStreaming(text, { client: client as never, sessionId: 'one', provider: '', setSessionId: () => {}, personaId }); } })))); });
      await act(async () => { tree.root.find(n => n.type === 'button' && n.props['aria-label'] === 'Call a bot').props.onClick(); });
      await act(async () => { tree.root.findAllByType('button').find(b => b.findAllByType('span').some(s => s.props.children === 'Mira'))!.props.onClick(); });
      await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: 'What can you do?' } }); });
      await act(async () => { tree.root.find(n => n.type === 'button' && n.props['aria-label'] === 'Send').props.onClick(); });
      if (!turn) return simWorldFailure('composer did not send the chosen bot turn');
      const result = await turn;
      const html = renderToStaticMarkup(React.createElement(ChatMessageView, { message: result.message }));
      const named = html.indexOf('data-elanous-persona="mira"');
      const name = html.indexOf('Mira', named);
      const answer = html.indexOf('I can help.');
      const sent = requests[0] as { personaId?: string; userText?: string } | undefined;
      ctx.recorder.event('chosen.bot.answer', { sent, named, name, answer });
      if (requests.length !== 1 || sent?.personaId !== 'mira' || sent.userText !== 'What can you do?' || named < 0 || name < named || answer < name) return simWorldFailure(`chosen bot attribution: expected Mira above I can help., observed ${html}; request ${JSON.stringify(sent)}`);
      return { ok: true };
    } finally { if (tree) await act(async () => tree.unmount()); }
  },
}];
