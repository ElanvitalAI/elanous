// DESKTOP-PROJECT-CHATS — the desktop window's Chats list: grouped by project, the page's project first and open, other
// groups fold (remembered), a chat of another project loads that project's page with the chat in its slot.
import { LauncherIcon } from '@/components/terminal/LauncherIcon';
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { _resetSessionsServiceSingletonForTest, getSessionsService } from '@/lib/sessions-service';
import { LeftMenuContext } from '@/lib/left-menu';
import { ChatConversationList } from './ChatConversationList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const saved = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
};
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  _resetSessionsServiceSingletonForTest();
  for (const [key, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

const now = Date.now();
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const cards = [
  { id: 'a1', title: 'Alpha landing page', preview: '', projectId: 'alpha', updatedAt: at(30), messageCount: 2, source: 'pwa', active: false, createdAt: '' },
  { id: 'a2', title: 'Alpha pricing', preview: '', projectId: 'alpha', updatedAt: at(5), messageCount: 4, source: 'pwa', active: false, createdAt: '' },
  { id: 'b1', title: 'Beta bug triage', preview: '', projectId: 'beta', updatedAt: at(120), messageCount: 3, source: 'pwa', active: true, createdAt: '' },
  { id: 'n1', title: 'Loose question', preview: '', updatedAt: at(60), messageCount: 1, source: 'pwa', active: false, createdAt: '' },
];
const projects = [{ id: 'alpha', name: 'alpha-site' }, { id: 'beta', name: 'beta-api' }];

async function mount(search: string, stored: Record<string, string> = {}, menu = false, facts = { projects, cards }) {
  const store = new Map(Object.entries(stored));
  const assigned: string[] = [];
  const patched: string[] = [];
  const events: Array<{ type: string; detail: unknown }> = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key: string, value: string) => store.set(key, value),
    getItem: (key: string) => store.get(key) ?? null,
    removeItem: (key: string) => store.delete(key),
  } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 Elanous Electron/39.2.0', platform: 'MacIntel' } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
    // href/origin: the list builds `new URL(path, window.location.href)` when it loads another project's page —
    // since DESKTOP-NEW-CHAT the assign target is a full URL object with the new-chat flag; the mock records
    // the browser-visible absolute string so expectations compare like a real location.assign.
    localStorage, location: { search, href: 'http://localhost/app/chat/', origin: 'http://localhost', assign: (url: string | URL) => assigned.push(String(url)) },
  }) });
  window.addEventListener('elanous:terminal-panes', (event) => events.push({ type: event.type, detail: (event as CustomEvent).detail }));
  const client = { fetchJson: async (path: string) => {
    if (path === '/v1/projects') return { projects: facts.projects };
    if (path === '/v1/usage') return { ok: true, rows: [] };
    if (path === '/v1/desktop/terminal-status') return { terminals: [
      { terminalId: 'split-c', alive: true, lastOutputAt: Date.now() },
      { terminalId: 'split-x', alive: true, lastOutputAt: Date.now() - 60_000 },
      { terminalId: 'split-a', alive: true, lastOutputAt: Date.now() - 60_000 },
      { terminalId: 'split-e', alive: false, lastOutputAt: 0 },
    ] };
    return { sessions: facts.cards };
  }, fetchResponse: async (path: string, init?: RequestInit) => {
    if (path.startsWith('/v1/events')) return new Response(new ReadableStream()); // the live line stays open and says nothing
    patched.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`);
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  }, sessionStoreEventsUrl: () => '' };
  const selected: string[] = [];
  const daemon = { client: client as never, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'b1', setSessionId: (id: string) => selected.push(id), setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><LeftMenuContext.Provider value={menu ? { open: true, listPlace: null, footPlace: null } : null}><ChatConversationList {...(menu ? { desktopMode: 'chat' as const } : {})} /></LeftMenuContext.Provider></DaemonContext.Provider>); });
  await act(async () => { await getSessionsService(client as never).forceRefresh(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { store, assigned, selected, events, patched, refresh: async () => { await act(async () => { await getSessionsService(client as never).forceRefresh(); }); } };
}

const groupSections = () => tree!.root.findAll((node) => node.type === 'section' && node.props['data-elanous-chat-group'] !== undefined);
const titlesIn = (section: ReturnType<typeof groupSections>[number]) =>
  section.findAll((node) => node.type === 'span' && node.props.className === 'block truncate text-sm font-medium').map((node) => node.children.join(''));
const button = (label: string) => tree!.root.find((node) => node.type === 'button' && node.props['aria-label'] === label);

test('project status follows live turns rather than recent messages', async () => {
  const liveCards: Array<(typeof cards)[number] & { turn?: 'running' | 'waiting-for-you' | null }> = cards.map((card) => ({ ...card, turn: null }));
  const { refresh } = await mount('?project=beta', {}, true, { projects, cards: liveCards });
  const status = (name: string) => groupSections().find((section) => section.props['aria-label'] === name)!
    .find((node) => node.props['data-elanous-project-status'] !== undefined).props['data-elanous-project-status'];
  expect(status('alpha-site')).toBe('idle');
  liveCards[0]!.turn = 'running';
  await refresh();
  expect(status('alpha-site')).toBe('working');
  liveCards[1]!.turn = 'running';
  liveCards[0]!.turn = null;
  await refresh();
  expect(status('alpha-site')).toBe('working');
  liveCards[1]!.turn = 'waiting-for-you';
  await refresh();
  expect(status('alpha-site')).toBe('Needs your answer');
  liveCards[1]!.turn = null;
  await refresh();
  expect(status('alpha-site')).toBe('idle');
});

test('on a project page the project leads and stays open; chats are newest first under each project', async () => {
  await mount('?project=beta');
  const sections = groupSections();
  expect(sections.map((s) => s.props['aria-label'])).toEqual(['beta-api', 'alpha-site', 'No project']);
  expect(sections.map((s) => s.props['data-elanous-chat-group-current'] ?? null)).toEqual(['true', null, null]);
  expect(sections.map(titlesIn)).toEqual([['Beta bug triage'], ['Alpha pricing', 'Alpha landing page'], ['Loose question']]);
  expect(button('Collapse beta-api').props.disabled).toBe(true);
});

test('another project folds and unfolds, and the fold is remembered on this device', async () => {
  const { store } = await mount('?project=beta');
  await act(async () => button('Collapse alpha-site').props.onClick());
  expect(groupSections().map(titlesIn)).toEqual([['Beta bug triage'], [], ['Loose question']]);
  expect(store.get('elanous.desktop.chats.collapsed')).toBe('["alpha"]');
  await act(async () => tree!.unmount());
  tree = undefined;
  _resetSessionsServiceSingletonForTest();
  await mount('?project=beta', { 'elanous.desktop.chats.collapsed': '["alpha"]' });
  expect(groupSections().map((s) => s.props['data-elanous-chat-group-open'])).toEqual(['true', 'false', 'true']);
  await act(async () => button('Expand alpha-site').props.onClick());
  expect(groupSections().map(titlesIn)[1]).toEqual(['Alpha pricing', 'Alpha landing page']);
});

test('a chat of the page project switches in place; a chat of another project loads that project with the chat in its slot', async () => {
  const { store, assigned, selected } = await mount('?project=beta');
  const chat = (title: string) => tree!.root.find((node) => node.type === 'button' && node.props['aria-current'] !== 'true'
    && node.findAll((n) => n.type === 'span' && n.children.join('') === title).length > 0 && node.props.onClick);
  await act(async () => chat('Beta bug triage').props.onClick());
  expect(selected).toEqual(['b1']);
  expect(assigned).toEqual([]);
  await act(async () => chat('Alpha pricing').props.onClick());
  expect(assigned).toEqual(['http://localhost/app/chat/?project=alpha']);
  expect(store.get('elanous.daemon.projectSession.alpha')).toBe('a2');
  await act(async () => chat('Loose question').props.onClick());
  expect(assigned).toEqual(['http://localhost/app/chat/?project=alpha', 'http://localhost/app/chat/']);
  expect(store.get('elanous.daemon.sessionId')).toBe('n1');
  expect(selected).toEqual(['b1']);
});

test('New chat in a project row starts a fresh chat there: in place for the page project, by loading another', async () => {
  const { store, assigned, selected } = await mount('?project=beta');
  await act(async () => button('New chat in beta-api').props.onClick());
  expect(selected).toHaveLength(1);
  expect(['a1', 'a2', 'b1', 'n1']).not.toContain(selected[0]);
  await act(async () => button('New chat in alpha-site').props.onClick());
  expect(assigned).toEqual(['http://localhost/app/chat/?project=alpha&new-chat=']);
  const fresh = store.get('elanous.daemon.projectSession.alpha');
  expect(typeof fresh).toBe('string');
  expect(['a1', 'a2', 'b1', 'n1', selected[0]]).not.toContain(fresh);
});

test('a plain chat page (no project) keeps «No project» open and lists projects by their newest chat', async () => {
  await mount('');
  expect(groupSections().map((s) => s.props['aria-label'])).toEqual(['alpha-site', 'beta-api', 'No project']);
  expect(groupSections().map((s) => s.props['data-elanous-chat-group-current'] ?? null)).toEqual([null, null, 'true']);
});

const panes = (leaves: Array<[string, string, string | null]>) => JSON.stringify({
  root: leaves.length === 1
    ? { kind: 'pane', id: leaves[0]![0], terminalId: leaves[0]![1], launcher: leaves[0]![2] }
    : { kind: 'split', dir: 'row', ratio: 0.5,
      a: { kind: 'pane', id: leaves[0]![0], terminalId: leaves[0]![1], launcher: leaves[0]![2] },
      b: { kind: 'split', dir: 'column', ratio: 0.5,
        a: { kind: 'pane', id: leaves[1]![0], terminalId: leaves[1]![1], launcher: leaves[1]![2] },
        b: { kind: 'pane', id: leaves[2]![0], terminalId: leaves[2]![1], launcher: leaves[2]![2] } } },
  focus: leaves[0]![0], view: 'tiles', full: false,
});

test('live terminal panes are listed under their project with body badge and status; ended ones fold into «n ended»', async () => {
  await mount('?project=beta', {
    'elanous.desktop.termPanes.beta': panes([['p1', 'split-c', 'claude'], ['p2', 'split-x', 'codex'], ['p3', 'split-e', 'eln']]),
    'elanous.desktop.termPanes.alpha': panes([['q1', 'split-a', 'agy']]),
  });
  const rowsOf = (label: string) => groupSections().find((s) => s.props['aria-label'] === label)!
    .findAll((n) => n.type === 'button' && n.props['data-elanous-terminal-session'] !== undefined)
    .map((b) => [
      b.find((n) => n.type === 'span' && n.props['data-elanous-body-badge'] !== undefined).props['data-elanous-body-badge'],
      b.find((n) => n.type === 'span' && n.props['data-elanous-status'] !== undefined).props['data-elanous-status'],
    ]);
  expect(rowsOf('beta-api')).toEqual([['claude', 'running'], ['codex', 'idle']]);
  expect(rowsOf('alpha-site')).toEqual([['agy', 'idle']]);
  const badges = groupSections().map((section) => section
    .findAll((node) => node.type === 'span' && node.props['data-elanous-body-badge'])
    .map((node) => node.props['data-elanous-body-badge']));
  expect(badges).toEqual([['claude', 'codex', 'eln'], ['agy', 'eln', 'eln'], ['eln']]);
  expect(tree!.root.find((n) => n.props['data-elanous-terminal-ended'] !== undefined).props['data-elanous-terminal-ended']).toBe(1);
});

test('a terminal row of the page project focuses that pane in place; of another project it opens that page with the pane shown', async () => {
  const { store, assigned, events } = await mount('?project=beta', {
    'elanous.desktop.termPanes.beta': panes([['p1', 'split-c', 'claude']]),
    'elanous.desktop.termPanes.alpha': panes([['q1', 'split-x', 'codex'], ['q2', 'split-c', 'claude'], ['q3', 'split-x2', null]]),
  });
  const row = (badge: string, group: string) => groupSections().find((s) => s.props['aria-label'] === group)!
    .find((n) => n.type === 'button' && n.props['data-elanous-terminal-session'] === badge);
  await act(async () => row('claude', 'beta-api').props.onClick());
  expect(events).toEqual([{ type: 'elanous:terminal-panes', detail: { action: 'focus', paneId: 'p1' } }]);
  expect(assigned).toEqual([]);
  await act(async () => row('claude', 'alpha-site').props.onClick());
  expect(assigned).toEqual(['http://localhost/app/chat/?project=alpha']);
  expect(JSON.parse(store.get('elanous.desktop.termPanes.alpha')!).focus).toBe('q2');
  // DESKTOP-CHAT-AS-CELL — the page is asked to show the chosen pane's PTY (its cell takes the focus on load).
  expect(store.get('elanous.desktop.cells.v1.alpha.open')).toBe('split-c');
});

test('DESKTOP-AGENT-DROPDOWN: New terminal shows the agent menu at once (icons, keys); a pick asks for a new pane with that agent', async () => {
  const { events } = await mount('?project=beta');
  // The first click shows the menu in the same render — no network answer needed (the policy's launchers).
  await act(async () => tree!.root.find((n) => n.type === 'button' && n.props['data-new-terminal-menu-button'] !== undefined).props.onClick());
  const items = tree!.root.findAll((n) => n.type === 'button' && n.props['data-agent-menu-item'] !== undefined);
  expect(items.map((b) => b.props['data-agent-menu-item'])).toEqual(['claude', 'codex', 'agy', 'eln', 'shell']);
  expect(items.map((b) => b.findAllByType(LauncherIcon).map((i) => i.props.name))).toEqual([['sparkles'], ['code'], ['rocket'], ['infinity'], ['terminal']]);
  expect(events).toEqual([]);
  await act(async () => items[1]!.props.onClick());
  expect(events).toEqual([{ type: 'elanous:terminal-panes', detail: { action: 'new', launcher: 'codex' } }]);
  expect(tree!.root.findAll((n) => n.props['data-agent-menu'] !== undefined).length).toBe(0);
});

test('DESKTOP-AGENT-DROPDOWN: the menu takes its number keys, Enter (the last pick) and Esc', async () => {
  const { events } = await mount('?project=beta');
  const open = async () => act(async () => tree!.root.find((n) => n.type === 'button' && n.props['data-new-terminal-menu-button'] !== undefined).props.onClick());
  const key = async (k: string) => act(async () => tree!.root.find((n) => n.props['data-agent-menu'] !== undefined).props.onKeyDown({ key: k, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} }));
  await open();
  const items = tree!.root.findAll((n) => n.type === 'button' && n.props['data-agent-menu-item'] !== undefined);
  expect(items.map((item) => [item.props['data-agent-menu-item'], item.props.disabled, item.findAllByType('kbd').map((kbd) => kbd.children.join(''))])).toEqual([
    ['claude', false, ['1']], ['codex', false, ['2']], ['agy', true, []], ['eln', false, ['3']], ['shell', false, ['4']],
  ]);
  await key('1');
  await open(); await key('2');
  await open(); await key('3');
  await open(); await key('4');
  await open(); await key('5'); // no fifth installed launcher: keep the menu open and dispatch nothing
  expect(events.map((e) => (e.detail as { launcher?: string }).launcher)).toEqual(['claude', 'codex', 'eln', 'shell']);
  expect(tree!.root.findAll((n) => n.props['data-agent-menu'] !== undefined).length).toBe(1);
  await key('Escape');
  expect(tree!.root.findAll((n) => n.props['data-agent-menu'] !== undefined).length).toBe(0);
  await open(); await key('Enter'); // nothing remembered in this test storage → the first installed one (Claude Code)
  expect(events.map((e) => (e.detail as { launcher?: string }).launcher)).toEqual(['claude', 'codex', 'eln', 'shell', 'claude']);
});

// DESKTOP-NEW-PROJECT (§5g) — «New project» sits under New terminal; a chat's ⋯ menu moves it to another project.
test('a chat moves to another project from its menu (PATCH projectId) and regroups at once', async () => {
  const { patched } = await mount('?project=beta');
  expect(tree!.root.findAll((node) => node.props['data-elanous-new-project'] !== undefined && node.type === 'div').length).toBe(1);
  const beta = groupSections()[0]!;
  await act(async () => beta.find((node) => node.type === 'button' && node.props['data-elanous-conversation-menu-toggle'] !== undefined).props.onClick());
  await act(async () => tree!.root.find((node) => node.type === 'button' && node.children.some((c) => typeof c === 'string' && c.trim() === 'Move to project')).props.onClick());
  const targets = tree!.root.findAll((node) => node.type === 'button' && node.props['data-elanous-move-target'] !== undefined).map((node) => node.props['data-elanous-move-target']);
  expect(targets).toEqual(['alpha', 'none']);
  await act(async () => { await tree!.root.find((node) => node.type === 'button' && node.props['data-elanous-move-target'] === 'alpha').props.onClick(); });
  expect(patched).toEqual(['PATCH /v1/sessions/store/b1 {"projectId":"alpha"}']);
  // The page's own project stays listed (now empty); the moved chat sits under alpha, newest first.
  expect(groupSections().map((s) => [s.props['aria-label'], titlesIn(s)])).toEqual([
    ['beta-api', []], ['alpha-site', ['Alpha pricing', 'Alpha landing page', 'Beta bug triage']], ['No project', ['Loose question']],
  ]);
});

test('in the left menu every conversation is one whole line, the head is one row, and the search opens from its icon', async () => {
  await mount('', {}, true, { projects: [], cards: cards.filter((card) => card.id === 'n1') });
  const all = (test: (props: Record<string, unknown>) => boolean) => tree!.root.findAll((node) => typeof node.type === 'string' && test(node.props));
  expect(all((props) => props['data-elanous-chat-scroll'] !== undefined)[0]!.props.style).toEqual({ height: 'round(down, 100%, 28px)' });
  const chat = all((props) => String(props.title ?? '').startsWith('Loose question · '))[0]!;
  expect(chat.props.className).toContain('h-7');
  expect(chat.props.title).toContain('1 messages');
  // «No project» alone has no line of its own; the group keeps its name for a screen reader.
  expect(groupSections().map((s) => s.props['aria-label'])).toEqual(['No project']);
  expect(all((props) => props['aria-label'] === 'Collapse No project')).toHaveLength(0);
  const field = () => all((props) => props.type === 'search');
  expect(field()).toHaveLength(0);
  await act(async () => button('Search chats').props.onClick());
  expect(field()).toHaveLength(1);
  await act(async () => field()[0]!.props.onChange({ target: { value: 'nothing like it' } }));
  expect(all((props) => String(props.title ?? '').startsWith('Loose question'))).toHaveLength(0);
  await act(async () => button('Search chats').props.onClick());
  expect(all((props) => String(props.title ?? '').startsWith('Loose question'))).toHaveLength(1);
});
