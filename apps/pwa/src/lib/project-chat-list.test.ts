import { expect, test } from 'bun:test';
import {
  chatGroupKey,
  chatGroupOpen,
  chatSwitchFor,
  currentProjectFirst,
  currentProjectFromSearch,
  readCollapsedGroups,
  toggleCollapsedGroup,
  writeCollapsedGroups,
} from './project-chat-list';

function memory(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, map };
}

test('the page project comes from ?project=, and an explicit ?session= means no project', () => {
  expect(currentProjectFromSearch('?project=alpha')).toBe('alpha');
  expect(currentProjectFromSearch('?project=%20beta%20')).toBe('beta');
  expect(currentProjectFromSearch('')).toBeNull();
  expect(currentProjectFromSearch('?project=')).toBeNull();
  expect(currentProjectFromSearch('?project=alpha&session=s1')).toBeNull();
});

test('group keys: a project is its id, «No project» is no-project', () => {
  expect(chatGroupKey('alpha')).toBe('alpha');
  expect(chatGroupKey(null)).toBe('no-project');
  expect(chatGroupKey(undefined)).toBe('no-project');
});

test('folded groups round-trip through storage sorted; bad stored values read as nothing folded', () => {
  const store = memory();
  writeCollapsedGroups(store, toggleCollapsedGroup(toggleCollapsedGroup(new Set(), 'zeta'), 'alpha'));
  expect(store.map.get('elanous.desktop.chats.collapsed')).toBe('["alpha","zeta"]');
  expect([...readCollapsedGroups(store)]).toEqual(['alpha', 'zeta']);
  expect([...toggleCollapsedGroup(readCollapsedGroups(store), 'alpha')]).toEqual(['zeta']);
  expect([...readCollapsedGroups(memory({ 'elanous.desktop.chats.collapsed': '{not json' }))]).toEqual([]);
  expect([...readCollapsedGroups(memory({ 'elanous.desktop.chats.collapsed': '{"a":1}' }))]).toEqual([]);
  expect([...readCollapsedGroups(memory({ 'elanous.desktop.chats.collapsed': '["a",3,""]' }))]).toEqual(['a']);
  expect([...readCollapsedGroups(null)]).toEqual([]);
});

test('the current project is always open, a search opens every group, otherwise the fold decides', () => {
  const folded = new Set(['alpha', 'beta']);
  expect(chatGroupOpen(folded, 'alpha', 'alpha', '')).toBe(true);
  expect(chatGroupOpen(folded, 'beta', 'alpha', '')).toBe(false);
  expect(chatGroupOpen(folded, 'beta', 'alpha', 'deploy')).toBe(true);
  expect(chatGroupOpen(folded, 'beta', 'alpha', '   ')).toBe(false);
  expect(chatGroupOpen(folded, 'gamma', 'alpha', '')).toBe(true);
});

test('the current project leads; the other groups keep their order', () => {
  const groups = [{ project: { id: 'a' } }, { project: { id: 'b' } }, { project: { id: 'c' } }, { project: null }];
  expect(currentProjectFirst(groups, 'c').map((g) => g.project?.id ?? 'none')).toEqual(['c', 'a', 'b', 'none']);
  expect(currentProjectFirst(groups, null).map((g) => g.project?.id ?? 'none')).toEqual(['a', 'b', 'c', 'none']);
  expect(currentProjectFirst(groups, 'missing').map((g) => g.project?.id ?? 'none')).toEqual(['a', 'b', 'c', 'none']);
});

test('a chat of the same project switches in place; another project loads its page with the chat in its slot', () => {
  expect(chatSwitchFor('alpha', 'alpha', 's1')).toEqual({ kind: 'switch', sessionId: 's1' });
  expect(chatSwitchFor(null, null, 's2')).toEqual({ kind: 'switch', sessionId: 's2' });
  expect(chatSwitchFor('alpha', 'beta', 's3')).toEqual({
    kind: 'load', url: '/app/chat/?project=beta', slotKey: 'elanous.daemon.projectSession.beta', sessionId: 's3',
  });
  expect(chatSwitchFor(null, 'my app', 's4')).toEqual({
    kind: 'load', url: '/app/chat/?project=my%20app', slotKey: 'elanous.daemon.projectSession.my app', sessionId: 's4',
  });
  expect(chatSwitchFor('alpha', null, 's5')).toEqual({
    kind: 'load', url: '/app/chat/', slotKey: 'elanous.daemon.sessionId', sessionId: 's5',
  });
});
