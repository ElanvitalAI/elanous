// SAVED-THINGS — «Hand over as development work»: a goal card first, nothing runs before Start, and the idea notes the work even where nobody listens.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { IdeaWays, IdeaWent } from './IdeaWays';
import { SavedIdeas } from './SavedIdeas';
import { bare, ownWords } from './saved-looks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const realFetch = globalThis.fetch;
const text = (): string => { const said: string[] = []; const walk = (one: unknown): void => { if (typeof one === 'string') said.push(one); else if (Array.isArray(one)) one.forEach(walk); else if (one && typeof one === 'object') walk((one as { children?: unknown }).children); }; walk(tree!.toJSON()); return said.join(' '); };
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; globalThis.fetch = realFetch; });

test('the card opens, nothing runs before Start, and the started work is noted on the idea', async () => {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const body = (init?: RequestInit): Record<string, unknown> => (init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {});
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') asked.push({ path, body: body(init) });
    if (path === '/v1/copilot/draft') return { kind: 'goal', doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html' }], deliverable: 'index.html', questions: [] };
    if (path === '/v1/projects') return { projects: [{ id: 'p1', name: 'one', primaryFolder: '/w/one' }] };
    if (path.startsWith('/v1/copilot/runs/run-1/events')) return { events: [], active: true, error: null };
    return { run: 'run-1' };
  } };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const path = new URL(String(url)).pathname; if (init?.method === 'POST') asked.push({ path, body: body(init) });
    return Response.json(path.endsWith('/went') ? { went: [{ way: 'build', ref: 'run-1', title: '그릇 표', at: new Date().toISOString() }] } : { thing: { id: 'i1', title: '그릇 표', body: '표를 봐요.', from: [], went: [] } });
  }) as typeof fetch;
  const wait = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: lets the page's own requests and state settle before the test looks
  await act(async () => { tree = create(<AppRouterContext.Provider value={{ push() {} } as never}><DaemonContext.Provider value={{ client, config: { baseUrl: 'http://here.test', token: 't' }, setSessionId() {} } as never}><IdeaWays keep={async () => 'i1'} /></DaemonContext.Provider></AppRouterContext.Provider>); });
  await act(async () => { tree!.root.find((n) => n.type === 'button' && n.props['data-way'] === 'build').props.onClick(); }); await wait();
  const form = tree!.root.find((n) => n.type === 'form' && n.props['data-elanous-goal-draft'] !== undefined);
  expect(asked.map((one) => one.path)).toEqual(['/v1/copilot/draft']);
  await act(async () => { form.props.onSubmit({ preventDefault() {} }); }); await wait();
  expect(asked.slice(1).map((one) => [one.path, one.body.goal ?? one.body.ref])).toEqual([['/v1/copilot/runs', '그릇 표\n\n표를 봐요.'], ['/v1/saved/went', 'run-1']]);
  // The idea says that the work goes on, and the way it went is no longer the button that asks to be pressed.
  expect(text()).toContain('At work on it'); expect(text()).toContain('See how it goes');
});

test('stopped work says why in plain words, and Again starts it once more with the same checks', async () => {
  const asked: { path: string; body: Record<string, unknown> }[] = [], check = { id: 'c1', kind: 'file', path: 'index.html' };
  const at = new Date().toISOString(), row = (ref: string) => ({ way: 'build' as const, ref, title: '그릇 표', at });
  const events = [{ v: 1, seq: 1, at, run: 'run-1', type: 'goal', goal: '표를 만든다', workdir: '/w/one', git: false, mode: 'solo', project: 'p1' }, { v: 1, seq: 2, at, run: 'run-1', type: 'clarified', deliverable: 'index.html', questions: [], doneWhen: [check] }, { v: 1, seq: 3, at, run: 'run-1', type: 'done', verdict: 'failed', rounds: 1, turns: 1, humanAsks: 0, artifacts: [], reason: 'stopped: 429 usage limit' }];
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') { asked.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> }); return { run: 'run-2' }; }
    return path.includes('/run-1/') ? { events, active: false, error: null } : { events: [], active: true, error: null };
  } };
  globalThis.fetch = (async () => Response.json({ went: [row('run-2'), row('run-1')] })) as unknown as typeof fetch;
  const settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: lets the page's own requests and state settle before the test looks
  await act(async () => { tree = create(<AppRouterContext.Provider value={{ push() {} } as never}><DaemonContext.Provider value={{ client, config: { baseUrl: 'http://here.test', token: 't' }, setSessionId() {} } as never}><IdeaWays keep={async () => 'i1'} went={[row('run-1')]} /></DaemonContext.Provider></AppRouterContext.Provider>); }); await settle();
  expect(text()).toContain('The AI usage you can use now is used up.'); expect(text()).not.toContain('429');
  await act(async () => { tree!.root.find((n) => n.type === 'button' && n.props['data-el'] === 'ideas.again').props.onClick(); }); await settle();
  expect(asked.map((one) => [one.path, one.body.goal, one.body.projectId, one.body.doneWhen])).toEqual([['/v1/copilot/runs', '표를 만든다', 'p1', [check]]]);
  expect(text()).toContain('At work on it');
  expect(tree!.root.findAll((n) => n.type === 'button' && n.props['data-el'] === 'ideas.again').length).toBe(0); // the try before it is history
});

test('two talks are told apart by name, and each opens its own', async () => {
  const opened: string[] = [], talk = (ref: string, title: string) => ({ way: 'chat' as const, ref, title, at: new Date().toISOString() });
  await act(async () => { tree = create(<AppRouterContext.Provider value={{ push() {} } as never}><DaemonContext.Provider value={{ client: {}, config: { baseUrl: 'http://here.test', token: 't' }, setSessionId: (id: string) => opened.push(id) } as never}><IdeaWent went={[talk('c2', '전시 순서'), talk('c1', '그릇 이름')]} /></DaemonContext.Provider></AppRouterContext.Provider>); });
  for (const name of ['그릇 이름', '전시 순서']) await act(async () => { tree!.root.find((n) => n.type === 'button' && n.findAll((one) => one.children.length === 1 && one.children[0] === name).length > 0).props.onClick(); });
  expect(opened).toEqual(['c1', 'c2']);
});

test('a folded card of ideas tries stopped work again with one press', async () => {
  const at = new Date().toISOString(), row = (ref: string) => ({ way: 'build' as const, ref, title: '둘째', at }), started: string[] = [], noted: string[] = [];
  const events = [{ v: 1, seq: 1, at, run: 'run-1', type: 'goal', goal: '둘째를 만든다', workdir: '/w/one', git: false, mode: 'solo', project: 'p1' }, { v: 1, seq: 2, at, run: 'run-1', type: 'clarified', deliverable: 'index.html', questions: [], doneWhen: [{ id: 'c1', kind: 'file', path: 'index.html' }] }, { v: 1, seq: 3, at, run: 'run-1', type: 'done', verdict: 'failed', rounds: 1, turns: 1, humanAsks: 0, artifacts: [], reason: 'stopped: 429 usage limit' }];
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') { started.push(String((JSON.parse(String(init.body)) as { goal?: unknown }).goal)); return { run: 'run-2' }; }
    return path.includes('/run-1/') ? { events, active: false, error: null } : { events: [], active: true, error: null };
  } };
  let went = [row('run-1')];
  const card = (n: number, title: string, more: object) => ({ n, title, body: '글', first: '', way: 'build', from: [], ...more });
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (new URL(String(url)).pathname.endsWith('/went')) { noted.push(String((JSON.parse(String(init!.body)) as { id?: unknown }).id)); went = [row('run-2'), row('run-1')]; return Response.json({ went }); }
    return Response.json({ making: false, problem: null, at, from: [], ideas: [card(0, '첫째', {}), card(1, '둘째', { kept: 'i2', went })] });
  }) as typeof fetch;
  const config = { baseUrl: 'http://here.test', token: 't' }, settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 20)); }); // wait-reason: lets the page's own requests and state settle before the test looks
  await act(async () => { tree = create(<AppRouterContext.Provider value={{ push() {} } as never}><DaemonContext.Provider value={{ client, config, setSessionId() {} } as never}><SavedIdeas config={config} chosen={[]} onClose={() => undefined} onOpen={() => undefined} /></DaemonContext.Provider></AppRouterContext.Provider>); }); await settle();
  const folded = () => tree!.root.find((n) => n.type === 'article' && n.props['data-n'] === 1), again = () => folded().findAll((n) => n.type === 'button' && n.props['data-el'] === 'ideas.again');
  expect(folded().findAll((n) => n.type === 'button' && n.props['data-way'] !== undefined).length).toBe(0); expect(again().length).toBe(1);
  await act(async () => { again()[0]!.props.onClick(); }); await settle();
  expect([started, noted]).toEqual([['둘째를 만든다'], ['i2']]); expect(again().length).toBe(0); expect(text()).toContain('At work on it');
});

test('a card shows what the person picked, and a memo of one line only once', () => {
  expect(ownWords({ kind: 'page', note: '> 산소가 모자란 불꽃' })).toBe('“산소가 모자란 불꽃”'); expect(ownWords({ kind: 'page', note: '\n다시 볼 것' })).toBe('다시 볼 것'); expect(ownWords({ kind: 'note', note: 'x' })).toBe('');
  expect([bare({ kind: 'note', title: '한 줄', start: '', picture: false } as never), bare({ kind: 'note', title: '한 줄', start: '더', picture: false } as never), bare({ kind: 'page', title: '글', start: '', picture: false } as never), bare({ kind: 'note', title: '긴 한 줄', start: '긴 한 줄의 나머지', picture: false } as never)]).toEqual([true, false, false, true]);
});
