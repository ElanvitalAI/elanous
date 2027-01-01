// CHAT-PICKS-A-BOT — a button beside the box offers the bots, by the same list as a typed «@»; an empty list says why.
import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { PhoneLook } from '@/lib/phone-look';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import { ChatInput } from './ChatInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const daemon = { client: { listSeatRequests: async () => ({ items: [], seats: [] }) } as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'one', setSessionId: () => {}, setConfig: () => {} };
const mira = { personaId: 'mira', displayName: 'Mira', description: 'Sails', bot: { enabled: true } };

async function box(phone: boolean, nexus: object): Promise<{ tree: ReactTestRenderer; sent: unknown[][]; call: () => Promise<void>; text: () => string }> {
  const sent: unknown[][] = [];
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={nexus as never}><DaemonContext.Provider value={daemon}><PhoneLook value={phone}>
    <ChatInput onSubmit={(...args) => { sent.push(args); }} canSubmitBot={() => true} /></PhoneLook></DaemonContext.Provider></NexusProvider>); });
  return { tree, sent, call: async () => { await act(async () => { tree.root.find(n => n.type === 'button' && n.props['aria-label'] === 'Call a bot').props.onClick(); }); }, text: () => JSON.stringify(tree.toJSON()) };
}

for (const phone of [false, true]) test(`the button offers the bots and the message goes to the one chosen (${phone ? 'phone' : 'wide'})`, async () => {
  const { tree, sent, call, text } = await box(phone, { getPersonas: async () => ({ personas: [mira] }), getBotControl: async () => ({ stopped: false }) });
  try {
    expect(text()).not.toContain('Mira');
    await call();
    await act(async () => { tree.root.findAllByType('button').find(b => b.findAllByType('span').some(s => s.props.children === 'Mira'))!.props.onClick(); });
    await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: 'Hello' } }); });
    await act(async () => { tree.root.find(n => n.type === 'button' && n.props['aria-label'] === 'Send').props.onClick(); });
    expect(sent).toEqual([['Hello', 'mira']]);
  } finally { await act(async () => tree.unmount()); }
});

test('a bot called by name in one go gets the words after its name; a name nobody has is said', async () => {
  const dana = { ...mira, personaId: 'dana', displayName: 'Mira Two' };
  const asleep = { ...mira, personaId: 'asleep', displayName: 'Nemo', bot: { enabled: false } };
  const { tree, sent, text } = await box(false, { getPersonas: async () => ({ personas: [mira, dana, asleep] }), getBotControl: async () => ({ stopped: false }) });
  const say = async (value: string) => {
    await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value } }); });
    await act(async () => { tree.root.find(n => n.type === 'button' && n.props['aria-label'] === 'Send').props.onClick(); });
    await act(async () => { await Bun.sleep(5); }); // the answers of the list, the files and the pages
  };
  const nobody = () => tree.root.findAllByProps({ 'data-elanous-no-such-bot': true }).length;
  try {
    await say('@mira make a table');
    await say('@Mira Two and you?');
    expect(sent.splice(0)).toEqual([['make a table', 'mira'], ['and you?', 'dana']]);
    // Off: the words stay, nobody else answers them.
    await say('@Nemo hello');
    expect(sent).toEqual([]);
    expect(tree.root.findByType('textarea').props.value).toBe('@Nemo hello');
    expect(text()).toContain('This bot is no longer available');
    // The name alone picks the bot.
    await say('@Mira');
    expect(sent).toEqual([]);
    expect(tree.root.findByType('textarea').props.value).toBe('');
    await say('Hello');
    expect(sent.splice(0)).toEqual([['Hello', 'mira']]);
    // Nobody of that name, and a path, which is not a name.
    await say('@Ahab hello');
    expect(sent.splice(0)).toEqual([['@Ahab hello']]);
    expect(nobody()).toBe(0); // while Elanous still answers
    await say('@src/index.ts what is this');
    expect(sent.splice(0)).toEqual([['@src/index.ts what is this']]);
    expect(nobody()).toBe(0);
  } finally { await act(async () => tree.unmount()); }
});

test('no bots, stopped bots and an unread list each say so; a typed «@» stays quiet', async () => {
  const none = async () => ({ personas: [] }), on = async () => ({ stopped: false });
  for (const [nexus, said, next] of [
    [{ getPersonas: none, getBotControl: on }, 'No bots yet.', 'Make a bot'],
    [{ getPersonas: async () => ({ personas: [mira] }), getBotControl: async () => ({ stopped: true }) }, 'All bots are stopped.', 'Your bots'],
    [{ getPersonas: async () => { throw new Error('offline'); }, getBotControl: on }, 'Could not read your bots.', 'Your bots'],
  ] as const) {
    const { tree, call, text } = await box(false, nexus);
    try {
      await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: '@' } }); });
      expect(text()).not.toContain(said);
      await call();
      const line = tree.root.findByProps({ 'data-elanous-no-bots': true });
      expect(JSON.stringify(line.findAllByType('span').map(s => s.props.children))).toContain(said);
      expect(line.findByType('a').children).toEqual([next]);
      await act(async () => { tree.root.findByType('textarea').props.onChange({ target: { value: 'Hello' } }); });
      expect(text()).not.toContain(said);
    } finally { await act(async () => tree.unmount()); }
  }
});
