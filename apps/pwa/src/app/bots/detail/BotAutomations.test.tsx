import { afterAll, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { BotAutomations } from './BotAutomations';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });

test('bot automation list shows only owned jobs and stops the chosen job', async () => {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  let on = true;
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (path === '/v1/schedules/action') { on = false; return {}; }
    return { schedules: [{ id: 'owned', name: 'My reminder', state: on ? 'on' : 'off', registryEnabled: on, automation: { title: 'My reminder', rule: '0 9 * * *', timeZone: 'UTC' } }, { id: 'other', name: 'Other job', state: 'on' }] };
  } };
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><BotAutomations ids={['owned']} /></DaemonContext.Provider>); });
  expect(JSON.stringify(tree.toJSON())).toContain('My reminder');
  expect(JSON.stringify(tree.toJSON())).not.toContain('Other job');
  await act(async () => { tree.root.findAllByType('button').find(b => b.props.children === 'Stop')!.props.onClick(); });
  expect(JSON.parse(String(calls.find(c => c.path === '/v1/schedules/action')!.init!.body))).toEqual({ action: 'disable', id: 'owned' });
  expect(JSON.stringify(tree.toJSON())).toContain('Stopped');
  await act(async () => tree.unmount());
});

test('empty and read-error states are distinct', async () => {
  let fail = false;
  const client = { fetchJson: async () => { if (fail) throw new Error('offline'); return { schedules: [] }; } };
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><BotAutomations ids={[]} /></DaemonContext.Provider>); });
  expect(JSON.stringify(tree.toJSON())).toContain('This bot has no scheduled work.');
  await act(async () => tree.unmount());
  fail = true;
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><BotAutomations ids={[]} /></DaemonContext.Provider>); });
  expect(JSON.stringify(tree.toJSON())).toContain('Automations could not be read or changed.');
  expect(JSON.stringify(tree.toJSON())).not.toContain('This bot has no scheduled work.');
  await act(async () => tree.unmount());
});
