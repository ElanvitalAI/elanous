import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import Page from '@/app/waiting/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete (globalThis as { document?: Document }).document;
  if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete (globalThis as { window?: Window }).window;
});
const decision = { id: 'd', title: 'Choose a plan', situation: 'Two options', options: [{ id: 'one', label: 'One', consequence: 'Costs $12' }, { id: 'two', label: 'Two', consequence: 'Costs $0' }], recommendation: { skipped: true, reason: '' }, dueAt: '2030-01-03T00:00:00Z', cost: '$12', irreversible: false };
const approval = { graphId: 'approval', runId: 'a', nodeId: 'n', since: 's', message: 'Publish', dueAt: '2030-01-02T00:00:00Z', cost: '$8', irreversible: false, path: [], recent: [] };
const rule = { graphId: 'event-rule-run', runId: 'r', nodeId: 'q', since: 's', message: 'Sort photos?', dueAt: '2030-01-01T00:00:00Z', cost: '$2', irreversible: false, path: [], recent: [] };
async function mount(fail = false) {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { history: { length: 2, back() {} } }) });
  const posts: Array<[string, unknown]> = [];
  const client = {
    fetchResponse: async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') { posts.push([path, JSON.parse(String(init.body))]); return Response.json({}); }
      if (fail) throw new Error('offline');
      if (path.startsWith('/v1/decisions')) return Response.json({ headquarters: true, decisions: [decision] });
      return Response.json({ items: [approval, rule] });
    },
    fetchJson: async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') { posts.push([path, JSON.parse(String(init.body))]); return {}; }
      if (path === '/v1/event-rules') return { records: [{ state: 'asking', run: 'r' }] };
      return { items: [rule] };
    },
  };
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><Page /></DaemonContext.Provider>); });
  return { root: tree!.root, posts };
}

test('the waiting route joins the three kinds by deadline and answers through each existing door', async () => {
  const { root, posts } = await mount();
  const cards = () => root.findAll(node => !!node.props['data-waiting-kind']);
  expect(cards().map(card => card.props['data-waiting-kind'])).toEqual(['rule', 'approval', 'decision']);
  const text = (card: typeof root) => card.findAllByType('p').map(p => p.children.join('')).join(' ');
  expect(cards().map(text).join(' ')).not.toContain('Cost'); // nobody knows it: nothing is said
  expect(cards().every(card => text(card).includes('Deadline:'))).toBe(true);
  expect(cards()[2]!.findAllByType('button').map(button => button.findAllByType('span').map(span => span.children.join('')).join(' '))).toEqual([expect.stringContaining('Costs $12'), expect.stringContaining('Costs $0')]);
  await act(async () => { cards()[0]!.findAllByType('button')[0]!.props.onClick(); });
  await act(async () => { cards()[0]!.findAllByType('button')[0]!.props.onClick(); });
  await act(async () => { cards()[0]!.findAllByType('button')[0]!.props.onClick(); });
  expect(posts).toEqual([
    ['/v1/graph-approvals/event-rule-run/r', { decision: 'rejected', nodeId: 'q', since: 's' }],
    ['/v1/graph-approvals/approval/a', { decision: 'rejected', nodeId: 'n', since: 's' }],
    ['/v1/decisions/d/decide', { choice: 'one' }],
  ]);
});

test('a malformed deadline is unknown and the decision consequences remain visible', async () => {
  const oldDue = decision.dueAt;
  decision.dueAt = 'not-a-date';
  try {
    const { root } = await mount();
    const card = root.findAll(node => node.props['data-waiting-kind'] === 'decision')[0]!;
    expect(card.findAllByType('p').map(p => p.children.join('')).join(' ')).toContain('Deadline: unknown');
    expect(card.findAllByType('span').map(span => span.children.join('')).join(' ')).toContain('Costs $12');
  } finally { decision.dueAt = oldDue; }
});

test('a missing deadline is not invented', async () => {
  const oldDue = decision.dueAt;
  try {
    (decision as { dueAt?: string }).dueAt = undefined;
    const { root } = await mount();
    const card = root.findAll(node => node.props['data-waiting-kind'] === 'decision')[0]!;
    expect(card.findAllByType('p').map(p => p.children.join('')).join(' ')).not.toContain('Deadline:');
  } finally { decision.dueAt = oldDue; }
});

test('a failed read does not become an empty waiting list', async () => {
  const { root } = await mount(true);
  expect(root.findAllByProps({ role: 'alert' })).toHaveLength(1);
  expect(JSON.stringify(tree!.toJSON())).not.toContain('Nothing is waiting');
});

test('what cannot be undone is blocked in browsers; reversible program choices remain answers', async () => {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), oldItems = [approval.irreversible, rule.irreversible];
  approval.irreversible = true; Object.assign(rule, { graphId: 'program-asks', choices: [{ key: 'Blue' }, { key: 'Red' }] });
  const buttons = (root: ReactTestRenderer['root'], kind: string) => root.findAll(node => node.props['data-waiting-kind'] === kind)[0]!.findAllByType('button');
  const words = (button: ReactTestRenderer['root']) => button.children.join('');
  try {
    const computer = await mount();
    expect(buttons(computer.root, 'approval').map(words)).toEqual(['No']);
    expect(JSON.stringify(tree!.toJSON())).toContain('Allow in the phone app');
    expect(buttons(computer.root, 'rule').map(words)).toEqual(['Blue', 'Red']);
    await act(async () => { buttons(computer.root, 'rule')[1]!.props.onClick(); });
    expect(computer.posts).toEqual([['/v1/graph-approvals/program-asks/r', { decision: 'approved', choice: 'Red', nodeId: 'q', since: 's' }]]);
    await act(async () => tree!.unmount());
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'iPhone', language: 'en' } });
    expect(buttons((await mount()).root, 'approval').map(words)).toEqual(['No']);
  } finally { [approval.irreversible, rule.irreversible] = oldItems as [boolean, boolean]; rule.graphId = 'event-rule-run'; delete (rule as { choices?: unknown }).choices; if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); }
});

/** The page over a computer that answers as written; `asked` holds every address it asked for. */
async function over(answers: { decisions?: unknown; approvals?: unknown; rules?: unknown; notices?: unknown }) {
  const asked: string[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { history: { length: 2, back() {} } }) });
  const say = (path: string): unknown => { asked.push(path); const body = path.startsWith('/v1/decisions') ? answers.decisions : path.startsWith('/v1/graph-approvals') ? answers.approvals : path === '/v1/event-rules' ? answers.rules : answers.notices; if (!body) throw new Error('500'); return body; };
  const client = { fetchResponse: async (path: string) => { try { return Response.json(say(path)); } catch { return Response.json({ error: 'broken' }, { status: 500 }); } }, fetchJson: async (path: string) => say(path) };
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><Page /></DaemonContext.Provider>); });
  return { asked, titles: () => tree!.root.findAll(node => !!node.props['data-waiting-kind']).flatMap(card => card.findAllByType('h2')).map(h => h.children.join('')), all: () => JSON.stringify(tree!.toJSON()) };
}
const none = { decisions: { headquarters: true, decisions: [] }, approvals: { items: [] }, rules: { records: [] }, notices: { items: [] } };

test('a question a button made a moment ago is asked for by name, in one request; ended notices are not asked for', async () => {
  const ended = Array.from({ length: 10 }, (_, n) => ({ key: `action-old-${n}`, kind: n % 2 ? 'event_rule_asks' : 'event_rule_result', over: n % 2 === 1, at: n }));
  const fresh = { ...approval, graphId: 'action-run', runId: 'new-1', message: 'Send the letter?' };
  const { asked, titles } = await over({ ...none, approvals: { items: [fresh] }, notices: { items: [...ended, { key: 'action-new-1', kind: 'event_rule_asks', over: false, at: 99 }, { key: 'exec-2', kind: 'task_done', over: false, at: 98 }] } });
  expect(titles()).toEqual(['Send the letter?']);
  expect(asked.filter(path => path.startsWith('/v1/graph-approvals'))).toEqual(['/v1/graph-approvals?names=action-run/new-1']); expect(asked).toHaveLength(4);
});

test('a source that cannot be read hides nothing else, and is said', async () => {
  for (const [missing, seen] of [['decisions', ['Publish']], ['approvals', ['Choose a plan']], ['rules', ['Publish', 'Choose a plan']], ['notices', ['Publish', 'Choose a plan']]] as const) {
    const page = await over({ ...none, decisions: { headquarters: true, decisions: [decision] }, approvals: { items: [approval] }, [missing]: undefined });
    expect([missing, page.titles()]).toEqual([missing, [...seen]]); expect(page.all()).toContain('A part of this list'); expect(tree!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    await act(async () => tree!.unmount());
  }
  const empty = await over({ ...none, decisions: undefined }); expect(empty.all()).not.toContain('Nothing is waiting');
});
