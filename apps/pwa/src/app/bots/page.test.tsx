import { afterAll, expect, test } from 'bun:test';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import BotsPage from './page';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });
const content = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

test('bot home opens the existing persona editor on demand', async () => {
  let presetReads = 0;
  const client = {
    getBotControl: async () => ({ stopped: false }),
    getPersonas: async () => ({ personas: [{ personaId: 'worker', displayName: 'Worker', botPreparation: { status: 'in preparation', fields: ['workplace'] } }] }),
    getPersonaPresets: async () => { presetReads++; return { presets: [] }; },
  } as unknown as NexusClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={client}><BotsPage /></NexusProvider>); });
  expect(presetReads).toBe(0);
  await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === 'Manage all personas')!.props.onClick(); });
  expect(presetReads).toBe(1);
  expect(tree.root.findByProps({ 'data-testid': 'persona-row-worker' }).findAllByType('p').map(p => p.children.join(''))).toContain('In preparation: workplace');
  await act(async () => tree.unmount());
});

test('first state and two presses create a bot using the selected preset', async () => {
  const calls: unknown[] = [];
  const client = {
    getBotControl: async () => ({ stopped: false }),
    getPersonas: async () => ({ personas: [] }),
    createPersona: async (body: { preset: string; name: string }) => {
      calls.push(body);
      return { persona: { personaId: 'one', displayName: body.name, bot: { memory: true, connections: [], automations: [], callableBy: 'me' } } };
    },
  } as unknown as NexusClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={client}><BotsPage /></NexusProvider>); });
  expect(content(tree)).toContain('Make your first bot. It takes 30 seconds.');
  const card = tree.root.findAllByType('button').find(b => b.findAllByType('strong').some(n => n.children.join('') === 'Secretary'))!;
  await act(async () => { card.props.onClick(); });
  expect(tree.root.findByType('input').props.value).toBe('Secretary');
  const createButton = tree.root.findAllByType('button').find(b => b.props.children === 'Create')!;
  await act(async () => { createButton.props.onClick(); });
  expect(calls).toEqual([{ preset: 'secretary', name: 'Secretary' }]);
  expect(tree.root.findAllByType('strong').some(n => n.children.join('') === 'Secretary')).toBe(true);
  expect(content(tree)).not.toContain('Make your first bot. It takes 30 seconds.');
  await act(async () => tree.unmount());
});

test('loading and read error are distinct from the empty state and retry works', async () => {
  let resolve!: (value: unknown) => void;
  let count = 0;
  const client = { getBotControl: async () => ({ stopped: false }), getPersonas: () => { count++; return count === 1 ? new Promise((_, reject) => { resolve = reject; }) : Promise.resolve({ personas: [] }); } } as unknown as NexusClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={client}><BotsPage /></NexusProvider>); });
  expect(tree.root.findByProps({ role: 'status' }).props['aria-label']).toBe('Loading bots…');
  await act(async () => { resolve(new Error('offline')); });
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not read your bots.');
  expect(content(tree)).not.toContain('Make your first bot.');
  await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === 'Try again')!.props.onClick(); });
  expect(content(tree)).toContain('Make your first bot. It takes 30 seconds.');
  await act(async () => tree.unmount());
});

test('a person can stop and start bots, and control errors remain visible', async () => {
  let stopped = false;
  let fail = false;
  const actions: string[] = [];
  const client = { getPersonas: async () => ({ personas: [] }), getBotControl: async () => ({ stopped }), setBotControl: async (action: string) => { actions.push(action); if (fail) throw new Error('offline'); stopped = action === 'stop'; return { stopped }; } } as unknown as NexusClient;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<NexusProvider client={client}><BotsPage /></NexusProvider>); });
  const click = async (word: string) => { await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === word)!.props.onClick(); }); };
  await click('Stop all bots');
  expect(content(tree)).toContain('All bots are stopped.');
  fail = true;
  await click('Start again');
  expect(content(tree)).toContain('Could not update or read bot stop state.');
  expect(content(tree)).toContain('All bots are stopped.');
  fail = false;
  await click('Start again');
  expect(actions).toEqual(['stop', 'start', 'start']);
  expect(content(tree)).toContain('Stop all bots');
  await act(async () => tree.unmount());
});
