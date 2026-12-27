import { afterAll, expect, test } from 'bun:test';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import { BotDetail } from './BotDetail';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });

test('bot settings save only the edited fields and retain unsaved words on failure', async () => {
  const sent: unknown[] = [];
  let fail = true;
  const bot = { personaId: 'bot1', displayName: 'Bot One', description: 'Old', systemPrompt: 'Prompt', bot: { memory: true, connections: [], automations: [], callableBy: 'me' } };
  const client = {
    getPersonas: async () => ({ personas: [bot] }), getBotMemory: async () => ({ notes: [] }),
    patchPersona: async (_id: string, changes: object) => { sent.push(changes); if (fail) throw new Error('offline'); return { persona: { ...bot, ...changes } }; },
  } as unknown as NexusClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={client}><BotDetail id="bot1" /></NexusProvider>); });
  await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === 'Settings')!.props.onClick(); });
  const textarea = tree.root.findAllByType('textarea')[0]!;
  await act(async () => { textarea.props.onChange({ target: { value: 'New description' } }); });
  await act(async () => { tree.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  expect(sent).toEqual([{ description: 'New description' }]);
  expect(tree.root.findAllByType('textarea')[0]!.props.value).toBe('New description');
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not save bot settings.');
  fail = false;
  await act(async () => { tree.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  expect(sent).toEqual([{ description: 'New description' }, { description: 'New description' }]);
  expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  await act(async () => tree.unmount());
});
