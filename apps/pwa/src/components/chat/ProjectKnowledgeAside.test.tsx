// DESKTOP-KNOWLEDGE-PANEL-COLLAPSE — the «What Elanous knows here» panel starts folded (no aside, zero width),
// opens on demand, folds again, and lays out with zero knowledge items.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ProjectKnowledgeAside } from './ProjectKnowledgeAside';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

// 출처: #44147 — limits are a fixture shape (any positive value), not a bound under test
const emptyView = { instructions: '', entries: [], contextFiles: [], totals: { files: 0, chunks: 0, bytes: 0 }, limits: { maxFileBytes: 1, maxFileLabel: '1 B', maxInstructionsChars: 1, topK: 1 } };

async function mount(view: unknown) {
  const calls: string[] = [];
  const client = { fetchResponse: async (path: string) => { calls.push(path); return new Response(JSON.stringify(view), { status: 200, headers: { 'content-type': 'application/json' } }); } };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId="p1" /></DaemonContext.Provider>); });
  return calls;
}
const byEl = (el: string): ReactTestInstance[] => tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === el);
const asides = () => tree!.root.findAll((n) => n.type === 'aside');

test('starts folded: no panel width, only a toggle, nothing fetched', async () => {
  const calls = await mount(emptyView);
  expect(asides()).toHaveLength(0);
  const [toggle] = byEl('knowledge-panel-toggle');
  expect(toggle?.props['aria-expanded']).toBe(false);
  expect(String(toggle?.props.className)).toContain('absolute');
  expect(calls).toHaveLength(0);
});

test('opens, shows the empty state, and folds again', async () => {
  await mount(emptyView);
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  expect(asides()).toHaveLength(1);
  expect(asides()[0]!.props['data-el']).toBe('knowledge-panel');
  expect(JSON.stringify(tree!.toJSON())).toContain('Nothing added yet.');
  expect(byEl('knowledge-panel-toggle')).toHaveLength(0);
  await act(async () => { byEl('knowledge-panel-collapse')[0]!.props.onClick(); });
  expect(asides()).toHaveLength(0);
  expect(byEl('knowledge-panel-toggle')[0]?.props['aria-expanded']).toBe(false);
});

test('cannot fold while a save is in flight (a re-open would race the save with a stale read)', async () => {
  const view = { ...emptyView, instructions: 'likes tea' };
  const client = { fetchResponse: (_path: string, init?: RequestInit) => init?.method && init.method !== 'GET'
    ? new Promise<Response>(() => {})
    : Promise.resolve(new Response(JSON.stringify(view), { status: 200, headers: { 'content-type': 'application/json' } })) };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId="p1" /></DaemonContext.Provider>); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  expect(byEl('knowledge-panel-collapse')[0]!.props.disabled).toBe(false);
  const forget = tree!.root.findAll((n) => n.type === 'button' && n.children.includes('Forget'))[0]!;
  await act(async () => { forget.props.onClick(); });
  expect(byEl('knowledge-panel-collapse')[0]!.props.disabled).toBe(true);
});

test('save → hide → re-open keeps the saved knowledge even when the reads answer late and out of order', async () => {
  type Pending = { method: string; resolve: (body: unknown) => void };
  const pending: Pending[] = [];
  const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const client = { fetchResponse: (_path: string, init?: RequestInit) => new Promise<Response>((resolve) => {
    pending.push({ method: init?.method ?? 'GET', resolve: (body) => resolve(respond(body)) });
  }) };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  const text = () => JSON.stringify(tree!.toJSON());
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId="p1" /></DaemonContext.Provider>); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  await act(async () => { pending.shift()!.resolve({ ...emptyView, instructions: 'likes tea\nold fact' }); });
  const forget = tree!.root.findAll((n) => n.type === 'button' && n.children.includes('Forget'))[1]!;
  await act(async () => { forget.props.onClick(); });
  expect(byEl('knowledge-panel-collapse')[0]!.props.disabled).toBe(true);
  const save = pending.shift()!;
  expect(save.method).not.toBe('GET');
  await act(async () => { save.resolve({ ...emptyView, instructions: 'likes tea' }); });
  expect(text()).not.toContain('old fact');
  // Hide, re-open twice: the first re-open's read answers last with stale data and must not win.
  await act(async () => { byEl('knowledge-panel-collapse')[0]!.props.onClick(); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  await act(async () => { byEl('knowledge-panel-collapse')[0]!.props.onClick(); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  const [stale, fresh] = [pending.shift()!, pending.shift()!];
  await act(async () => { fresh.resolve({ ...emptyView, instructions: 'likes tea' }); });
  await act(async () => { stale.resolve({ ...emptyView, instructions: 'likes tea\nold fact' }); });
  expect(text()).toContain('likes tea');
  expect(text()).not.toContain('old fact');
});

test('hide + re-open while the save is in flight: the save lands first, the stale read lands last, the save wins', async () => {
  type Pending = { method: string; resolve: (body: unknown) => void };
  const pending: Pending[] = [];
  const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const client = { fetchResponse: (_path: string, init?: RequestInit) => new Promise<Response>((resolve) => {
    pending.push({ method: init?.method ?? 'GET', resolve: (body) => resolve(respond(body)) });
  }) };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  const text = () => JSON.stringify(tree!.toJSON());
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId="p1" /></DaemonContext.Provider>); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  await act(async () => { pending.shift()!.resolve({ ...emptyView, instructions: 'likes tea\nold fact' }); });
  const forget = tree!.root.findAll((n) => n.type === 'button' && n.children.includes('Forget'))[1]!;
  await act(async () => { forget.props.onClick(); });
  const save = pending.shift()!;
  expect(save.method).not.toBe('GET');
  // The button is disabled; force the handler anyway to prove the ordering guard, not just the button.
  expect(byEl('knowledge-panel-collapse')[0]!.props.disabled).toBe(true);
  await act(async () => { byEl('knowledge-panel-collapse')[0]!.props.onClick(); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  const read = pending.shift()!;
  expect(read.method).toBe('GET');
  await act(async () => { save.resolve({ ...emptyView, instructions: 'likes tea' }); });
  await act(async () => { read.resolve({ ...emptyView, instructions: 'likes tea\nold fact' }); });
  expect(text()).toContain('likes tea');
  expect(text()).not.toContain('old fact');
});

test('project changes while a save is in flight: the old project\'s save never lands on the new project', async () => {
  type Pending = { path: string; method: string; resolve: (body: unknown) => void };
  const pending: Pending[] = [];
  const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const client = { fetchResponse: (path: string, init?: RequestInit) => new Promise<Response>((resolve) => {
    pending.push({ path, method: init?.method ?? 'GET', resolve: (body) => resolve(respond(body)) });
  }) };
  const daemon = { client } as unknown as Parameters<typeof DaemonContext.Provider>[0]['value'];
  const text = () => JSON.stringify(tree!.toJSON());
  const at = (projectId: string) => <DaemonContext.Provider value={daemon}><ProjectKnowledgeAside projectId={projectId} /></DaemonContext.Provider>;
  await act(async () => { tree = create(at('p1')); });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  await act(async () => { pending.shift()!.resolve({ ...emptyView, instructions: 'p1 fact\np1 other' }); });
  const forget = tree!.root.findAll((n) => n.type === 'button' && n.children.includes('Forget'))[1]!;
  await act(async () => { forget.props.onClick(); });
  const save = pending.shift()!;
  await act(async () => { tree!.update(at('p2')); });
  const read = pending.shift()!;
  expect(read.path).toContain('p2');
  await act(async () => { save.resolve({ ...emptyView, instructions: 'p1 fact' }); });
  await act(async () => { read.resolve({ ...emptyView, instructions: 'p2 fact' }); });
  expect(text()).toContain('p2 fact');
  expect(text()).not.toContain('p1 fact');
});

test('shows folder instructions and context files before any knowledge has been pinned', async () => {
  await mount({
    ...emptyView,
    contextFiles: [
      { file: 'AGENTS.md', kind: 'instructions', bytes: 12 },
      { file: 'context/brief.md', kind: 'context', bytes: 24 },
    ],
  });
  await act(async () => { byEl('knowledge-panel-toggle')[0]!.props.onClick(); });
  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('AGENTS.md');
  expect(text).toContain('context/brief.md');
  expect(text).not.toContain('Nothing added yet.');
});
