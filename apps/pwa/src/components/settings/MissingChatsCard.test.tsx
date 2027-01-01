import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { SETTINGS_KO } from '@/lib/words/settings';
import { SESSIONS_MISSING_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import { MissingChatsCard } from './MissingChatsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

async function mount(responses: object[]) {
  const calls: string[] = [];
  const client = {
    fetchJson: async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      return responses.shift() ?? { ok: true, count: 0 };
    },
  };
  await act(async () => {
    tree = create(<DaemonContext.Provider value={{ client } as never}><MissingChatsCard /></DaemonContext.Provider>);
  });
  const text = () => JSON.stringify(tree!.toJSON());
  const press = async () => act(async () => {
    tree!.root.findAllByType('button').find((b) => JSON.stringify(b.props.children) === JSON.stringify('Show again'))!.props.onClick();
  });
  return { calls, text, press };
}

test('shows 1 chat singular, N chats plural, Korean words exist, and mounts in SettingsPanel', async () => {
  const single = await mount([{ ok: true, count: 1 }, { ok: true, restored: 1, count: 0 }]);
  expect(single.text()).toContain('1 chat missing from the list');
  expect(single.text()).toContain('Show again');
  await single.press();
  expect(single.calls).toEqual([`GET ${SESSIONS_MISSING_PATH}`, `POST ${SESSIONS_MISSING_PATH}`]);
  expect(single.text()).toBe('null');

  expect(SETTINGS_KO['1 chat missing from the list']).toBe('목록에서 빠진 채팅 1개');
  expect(SETTINGS_KO['{count} chats missing from the list']).toBe('목록에서 빠진 채팅 {count}개');
  expect(SETTINGS_KO['Show again']).toBe('다시 보이기');

  const panel = readFileSync(join(import.meta.dir, 'SettingsPanel.tsx'), 'utf8');
  expect(panel).toContain('<MissingChatsCard />');
});

test('shows error instead of 0 when chat list is unreadable', async () => {
  const card = await mount([{ ok: false, error: 'unreadable' }]);
  expect(card.text()).toContain('Could not read the chat list.');
});
