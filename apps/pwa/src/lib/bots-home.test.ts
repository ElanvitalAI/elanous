import { afterAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import BotsPage from '@/app/bots/page';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => {
  env.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

const content = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

function renderBotsPage(client: NexusClient) {
  return createElement(NexusProvider, { client, children: createElement(BotsPage) });
}

describe('bot home', () => {
  test('renders loading, error, empty, and ready states from the real BotsPage', async () => {
    let rejectLoad!: (error: Error) => void;
    let attempt = 0;
    const client = {
      getBotControl: async () => ({ stopped: false }),
      getPersonas: () => {
        attempt += 1;
        if (attempt === 1) {
          return new Promise((_, reject) => {
            rejectLoad = reject;
          });
        }
        return Promise.resolve({ personas: [] });
      },
    } as unknown as NexusClient;

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(renderBotsPage(client));
    });
    expect(tree.root.findByProps({ role: 'status' }).props['aria-label']).toBe('Loading bots…');

    await act(async () => {
      rejectLoad(new Error('offline'));
    });
    expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not read your bots.');

    await act(async () => {
      tree.root.findAllByType('button').find(b => b.props.children === 'Try again')!.props.onClick();
    });
    expect(content(tree)).toContain('Make your first bot. It takes 30 seconds.');
    await act(async () => tree.unmount());
  });

  test('two presses on a starter create a bot and add it to the list', async () => {
    const calls: Array<{ preset: string; name: string }> = [];
    const client = {
      getBotControl: async () => ({ stopped: false }),
      getPersonas: async () => ({ personas: [] }),
      createPersona: async (body: { preset: string; name: string }) => {
        calls.push(body);
        return {
          persona: {
            personaId: 'assistant-1',
            displayName: body.name,
            description: 'Organizes schedules and mail.',
            bot: { memory: true, connections: [], automations: [], callableBy: 'me' },
          },
        };
      },
    } as unknown as NexusClient;

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(renderBotsPage(client));
    });
    const secretaryCard = tree.root
      .findAllByType('button')
      .find(b => b.findAllByType('strong').some(n => n.children.join('') === 'Secretary'))!;
    await act(async () => {
      secretaryCard.props.onClick();
    });
    expect(tree.root.findByType('input').props.value).toBe('Secretary');

    const createButton = tree.root.findAllByType('button').find(b => b.props.children === 'Create')!;
    await act(async () => {
      createButton.props.onClick();
    });
    expect(calls).toEqual([{ preset: 'secretary', name: 'Secretary' }]);
    expect(content(tree)).toContain('assistant-1');
    await act(async () => tree.unmount());
  });

  test('stop all and start again update bot control state', async () => {
    let stopped = false;
    const actions: string[] = [];
    const client = {
      getPersonas: async () => ({ personas: [] }),
      getBotControl: async () => ({ stopped }),
      setBotControl: async (action: 'stop' | 'start') => {
        actions.push(action);
        stopped = action === 'stop';
        return { stopped };
      },
    } as unknown as NexusClient;

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(renderBotsPage(client));
    });
    await act(async () => {
      tree.root.findAllByType('button').find(b => b.props.children === 'Stop all bots')!.props.onClick();
    });
    expect(content(tree)).toContain('All bots are stopped.');
    await act(async () => {
      tree.root.findAllByType('button').find(b => b.props.children === 'Start again')!.props.onClick();
    });
    expect(actions).toEqual(['stop', 'start']);
    expect(content(tree)).toContain('Stop all bots');
    await act(async () => tree.unmount());
  });
});
