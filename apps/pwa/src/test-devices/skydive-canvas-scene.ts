import { createElement, Fragment, type ComponentProps } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { ReactFlow } from '@xyflow/react';
import { createNexusClient } from '../nexus/client';
import { NexusProvider } from '../nexus/hooks/use-nexus-context';
import { QueryClient } from '@tanstack/react-query';
import { GraphEditor } from '../components/editor/GraphEditor';
import { GraphCanvasEditor, type GraphCanvasContext } from '../components/editor/GraphCanvasEditor';
import { GraphWizardChat } from '../components/editor/GraphWizardChat';
import { useWizardCanvas } from '../components/editor/use-wizard-canvas';
import { exerciseMainChat } from './skydive-main-chat-scene';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../../../../src/ux-sim/sim-world/types';

const initial = `graph_id: scene
entry_node: fetch
terminal_nodes: [send]
nodes:
  - node_id: fetch
    kind: agent
    recipe: cmd:fetch
  - node_id: send
    kind: agent
    recipe: cmd:send
edges:
  - from: fetch
    to: send
`;
const noop = () => {};
const text = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join('');
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
const globalKeys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement', 'SpeechRecognition', 'document'];
function sameDescriptor(actual: PropertyDescriptor | undefined, expected: PropertyDescriptor | undefined): boolean {
  return actual === undefined || expected === undefined ? actual === expected : actual.configurable === expected.configurable && actual.enumerable === expected.enumerable && actual.writable === expected.writable && actual.value === expected.value && actual.get === expected.get && actual.set === expected.set;
}

async function runCanvasScene(ctx: SimWorldScenarioContext, injectFailure = false): Promise<SimWorldScenarioOutcome> {
    const g = globalThis as Record<string, any>;
    const keys = globalKeys;
    const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(g, key)]));
    let root: ReturnType<typeof create> | undefined;
    try {
      g.IS_REACT_ACT_ENVIRONMENT = true;
      g.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
      g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
      g.SVGElement ??= class {};
      g.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
      let recognizer: any;
      g.SpeechRecognition = class {
        processLocally = false; onresult: any = null; onend: any = null; onerror: any = null;
        constructor() { recognizer = this; }
        start() {} stop() { this.onend?.(); } abort() { this.onend?.(); }
        hear(value: string) { this.onresult?.({ results: [{ 0: { transcript: value }, isFinal: true, length: 1 }] }); this.onend?.(); }
      };
      const calls: any[] = [];
      let reply = initial;
      let labels: Record<string, string> = { fetch: 'Collect news', send: 'Send' };
      const fetchImpl = (async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method, body: init?.body });
        if (String(url).endsWith('/v1/graphs/wizard')) return Response.json({ ok: true, yaml: reply, issues: [], labels });
        if (String(url).endsWith('/v1/graphs')) return Response.json({ graphs: [] });
        throw new Error(`Unexpected request: ${url}`);
      }) as typeof fetch;
      const nexus = createNexusClient({ baseUrl: '/', fetchImpl });
      const client = { graphWizard: (body: any, opts: any) => nexus.graphWizard!(body, opts) };
      const speechBeforeShippedEntry = Object.getOwnPropertyDescriptor(g, 'SpeechRecognition');
      const fetchBeforeShippedEntry = g.fetch;
      const windowBeforeShippedEntry = g.window;
      const timeoutBeforeShippedEntry = g.setTimeout;
      const intervalBeforeShippedEntry = g.setInterval;
      let caughtExpectedFailure = false;
      try { await exerciseShippedEntry(() => { throw new Error('intentional shipped-entry check failure'); }); }
      catch (error) { if (!(error instanceof Error) || error.message !== 'intentional shipped-entry check failure') throw error; caughtExpectedFailure = true; }
      check(caughtExpectedFailure && g.fetch === fetchBeforeShippedEntry && g.window === windowBeforeShippedEntry && g.setTimeout === timeoutBeforeShippedEntry && g.setInterval === intervalBeforeShippedEntry && g.SpeechRecognition === speechBeforeShippedEntry?.value, 'Shipped entry did not restore resources after a failed check');
      await exerciseShippedEntry();
      let context = null as GraphCanvasContext | null;
      const palette = ['agent'].map(kind => ({ graph: 'harness', kind, plugin: null, description: '', schema: {}, core: true }));
      function Editor() {
        const wizard = useWizardCanvas(50);
        return createElement(Fragment, null,
          createElement(GraphCanvasEditor, { palette: palette as ComponentProps<typeof GraphCanvasEditor>['palette'], client: nexus, ...(wizard.replace ? { replace: wizard.replace } : {}), ...(wizard.highlight ? { highlight: wizard.highlight } : {}), nodeLabels: wizard.labels, ...(wizard.steps ? { wizardSteps: wizard.steps } : {}), onChange: (value: GraphCanvasContext) => { wizard.onChange(value); context = value; } }),
          createElement(GraphWizardChat, { client, current: wizard.current, laid: wizard.laid, onApply: wizard.apply, onRestore: wizard.restore }));
      }
      const nodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {}, ownerDocument: g.document });
      await act(async () => { root = create(createElement(Editor), { createNodeMock: nodeMock }); });
      if (injectFailure) check(false, 'Injected failure after canvas mount');
      // The made-up answer arrives and the canvas draws it before the scene looks.
      const settle = () => Bun.sleep(30);
      const say = async (sentence: string) => {
        const chat = root!.root.findByProps({ 'data-testid': 'graph-wizard-chat' });
        await act(async () => { chat.findByProps({ 'aria-label': '만들고 싶은 일' }).props.onChange({ target: { value: sentence } }); });
        await act(async () => { chat.findByType('form').props.onSubmit({ preventDefault() {} }); await settle(); });
      };
      const hear = async (sentence: string) => { await act(async () => { root!.root.findByProps({ 'aria-label': 'Edit card by voice' }).props.onClick(); recognizer.hear(sentence); await settle(); }); };
      const cardCount = () => context?.graph.nodes.length;
      const node = (id: string) => context!.graph.nodes.find(item => item.id === id)!;
      const name = (id: string) => root!.root.findByType(ReactFlow).props.nodes.find((item: any) => item.id === id)?.data.label;
      await say('create');
      check(cardCount() === 2, 'Initial canvas did not mount');
      await act(async () => { root!.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
      const beforePointedEdit = structuredClone(context!.graph);
      reply = context!.yaml.replace('cmd:fetch', 'cmd:updated');
      labels = { fetch: 'Wait ten minutes' };
      await hear('Make this wait ten minutes');
      check(JSON.stringify(calls.at(-1)?.body).includes('선택 범위 노드: fetch'), 'Pointed card was not included in the voice request');
      const expectedPointedGraph = structuredClone(beforePointedEdit);
      expectedPointedGraph.nodes.find(item => item.id === 'fetch')!.recipe = 'cmd:updated';
      check(JSON.stringify(context!.graph.nodes) === JSON.stringify(expectedPointedGraph.nodes), `Pointed voice edit: expected cards ${JSON.stringify(expectedPointedGraph.nodes)}, observed ${JSON.stringify(context!.graph.nodes)}`);
      check(node('fetch').recipe === 'cmd:updated' && node('send').recipe === 'cmd:send', 'Pointed voice edit did not change only the chosen card');
      check(name('fetch') === 'Wait ten minutes' && name('send') === 'Send', 'Pointed voice edit did not rename only the chosen card');
      await act(async () => { root!.root.findByType(ReactFlow).props.onNodesChange([{ type: 'position', id: 'send', position: { x: 713, y: 519 }, dragging: true }]); });
      const beforeUndo = calls.length;
      await hear('undo');
      check(node('fetch').recipe === 'cmd:fetch' && node('send').x === 713 && node('send').y === 519 && calls.length === beforeUndo, 'Spoken undo did not preserve the later hand edit');
      check(name('fetch') === 'Collect news' && name('send') === 'Send', 'Spoken undo left the new name on the card');

      // Resting the pointer (not clicking) on a card and then speaking is a pointing input; misrecognition is corrected with one word.
      await act(async () => { root!.root.findByType(ReactFlow).props.onPaneClick(); });
      await act(async () => { root!.root.findByType(ReactFlow).props.onNodeMouseEnter({}, { id: 'fetch' }); });
      // Let the pointer exceed the editor's 400 ms rest threshold before leaving the card.
      await Bun.sleep(425);
      await act(async () => { root!.root.findByType(ReactFlow).props.onNodeMouseLeave({}, { id: 'fetch' }); });
      reply = context!.yaml.replace('cmd:fetch', 'cmd:misheard');
      labels = { fetch: 'Wait two minutes' };
      await hear('Make this wait two minutes');
      check(JSON.stringify(calls.at(-1)?.body).includes('선택 범위 노드: fetch'), 'Pointing then speaking did not scope the request to the rested card');
      check(node('fetch').recipe === 'cmd:misheard' && node('send').recipe === 'cmd:send', 'Misheard speech changed a card other than the pointed card');
      check(name('fetch') === 'Wait two minutes' && name('send') === 'Send', 'Misheard speech did not update only the pointed card label');
      const beforeCorrection = calls.length;
      await hear('undo');
      check(node('fetch').recipe === 'cmd:fetch' && node('send').recipe === 'cmd:send' && calls.length === beforeCorrection, 'One-word undo did not revert the misheard change locally');
      check(name('fetch') === 'Collect news' && name('send') === 'Send', 'One-word undo did not restore the misheard card label');

      await act(async () => { root!.root.findByType(ReactFlow).props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
      reply = context!.yaml.replace('cmd:fetch', 'cmd:updated').replace('cmd:send', 'cmd:intruder');
      await hear('Make this wait ten minutes');
      check(node('fetch').recipe === 'cmd:fetch' && node('send').recipe === 'cmd:send', 'Out-of-scope answer was applied');
      check(text(root!.root.findByProps({ 'data-testid': 'graph-wizard-chat' })).includes('«Send»'), 'Refusal did not name the outside card');
      await hear('undo');
      check(cardCount() === 2 && node('fetch').recipe === 'cmd:fetch', 'Undo after a refused answer took the canvas away');
      const undoButton = root!.root.findAllByType('button').filter((button) => text(button) === '되돌리기').at(-1);
      check(undoButton, 'The answer that made the canvas has no undo');
      await act(async () => { undoButton.props.onClick(); await settle(); });
      check(cardCount() === 0, 'Undo of the first answer did not empty the canvas');
      const putBack = root!.root.findAllByType('button').find((button) => text(button) === 'Put it back');
      check(putBack, 'An emptied canvas has no way back');
      await act(async () => { putBack.props.onClick(); await settle(); });
      check(cardCount() === 2 && name('send') === 'Send', 'The emptied canvas did not come back');
      check(calls.every(call => call.url.endsWith('/v1/graphs/wizard') || (call.url.endsWith('/v1/graphs') && (!call.method || call.method === 'GET'))), 'Unexpected run or input request');
      await act(async () => { root!.unmount(); }); root = undefined;
      await exerciseMainChat(ctx.universeRoot);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'Canvas interaction failed');
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      // The canvas and React still hold short timers; they must run out while the made-up window is there.
      await Bun.sleep(850);
      for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(g, key, descriptor); else delete g[key]; }
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SKYDIVE-BUILDS-ON-THE-CANVAS',
  title: 'Edit a canvas card and undo an incorrect edit',
  async run(ctx) {
    const g = globalThis as Record<string, any>;
    const previous = new Map(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(g, key)]));
    const injected = await runCanvasScene(ctx, true);
    check(!injected.ok && injected.diff === 'Injected failure after canvas mount', 'Injected check did not fail inside the scene');
    check(globalKeys.every(key => sameDescriptor(Object.getOwnPropertyDescriptor(g, key), previous.get(key))), 'Scene did not restore global resources after a failed check');
    return runCanvasScene(ctx);
  },
}];

/** Drive the shipped editor, rather than re-creating its canvas/chat wiring. */
async function exerciseShippedEntry(afterPointedCheck: () => void = noop): Promise<void> {
  const g = globalThis as Record<string, any>;
  const savedSpeech = Object.getOwnPropertyDescriptor(g, 'SpeechRecognition');
  const savedFetch = g.fetch;
  const savedWindow = g.window;
  let root: ReturnType<typeof create> | undefined;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let recognizer: any;
  let answer = initial;
  let labels: Record<string, string> = { fetch: 'Collect news', send: 'Send' };
  const requests: Array<{ path: string; body: any }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://sim.invalid');
    const path = url.pathname;
    requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === '/v1/graphs/wizard') return Response.json({ ok: true, yaml: answer, issues: [], labels });
    if (path === '/v1/graph/kinds') return Response.json({ kinds: [] });
    if (path === '/v1/graphs/wizard/packs') return Response.json({ packs: [] });
    if (path === '/v1/me') return Response.json({ operator: false });
    if (path === '/v1/graphs') return Response.json({ graphs: [] });
    if (path === '/v1/workflows') return Response.json({ workflows: [] });
    if (path === '/v1/workflows/runs') return Response.json({ runs: [] });
    if (path === '/v1/workflows/runs/pending') return Response.json({ pending: [] });
    throw new Error(`Unexpected shipped-entry request: ${path}`);
  }) as typeof fetch;
  const nexus = createNexusClient({ baseUrl: 'http://sim.invalid', fetchImpl });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const realTimeout = globalThis.setTimeout;
  const realInterval = globalThis.setInterval;
  try {
    g.fetch = fetchImpl;
    g.window = { ...savedWindow, history: { replaceState: noop }, location: { search: '', hostname: '' },
      localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
      sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop } };
    g.SpeechRecognition = class {
      processLocally = false; onresult: any = null; onend: any = null; onerror: any = null;
      constructor() { recognizer = this; }
      start() {} stop() { this.onend?.(); } abort() { this.onend?.(); }
      hear(value: string) { this.onresult?.({ results: [{ 0: { transcript: value }, isFinal: true, length: 1 }] }); this.onend?.(); }
    };
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => { const timer = realTimeout(...args); timers.add(timer); return timer; }) as typeof setTimeout;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const timer = realInterval(...args); timers.add(timer); return timer; }) as typeof setInterval;
    g.window.setTimeout = globalThis.setTimeout;
    const nodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {}, ownerDocument: g.document });
    const settle = () => Bun.sleep(60); // the drawing library measures its cards after a frame; a click before that finds no card
    await act(async () => { root = create(createElement(NexusProvider, { client: nexus, queryClient, children: createElement(GraphEditor) }), { createNodeMock: nodeMock }); await settle(); });
    await act(async () => { root!.root.findAllByType('button').find(button => ['Run graphs', '실행 그래프 목록'].includes(text(button)))!.props.onClick(); await settle(); });
    const entry = root!.root.findByProps({ 'data-testid': 'graph-wizard-entry' });
    await act(async () => { entry.findByType('textarea').props.onChange({ target: { value: 'create' } }); });
    await act(async () => { entry.findByType('form').props.onSubmit({ preventDefault: noop }); await settle(); });
    const flow = () => root!.root.findAllByType(ReactFlow).find(item => item.props.nodes.some((node: any) => node.id === 'fetch'))!;
    const card = (id: string) => flow().props.nodes.find((node: any) => node.id === id);
    check(card('fetch')?.data.label === 'Collect news' && card('send')?.data.label === 'Send', 'Shipped entry did not create both cards');
    await act(async () => { flow().props.onNodeClick({}, { id: 'fetch', type: 'canvas' }); });
    answer = initial.replace('cmd:fetch', 'cmd:updated');
    labels = { fetch: 'Wait ten minutes' };
    await act(async () => { root!.root.findByProps({ 'aria-label': 'Edit card by voice' }).props.onClick(); recognizer.hear('Make this wait ten minutes'); await settle(); });
    check(card('fetch')?.data.label === 'Wait ten minutes' && card('fetch')?.data.recipe === 'cmd:updated' && card('send')?.data.label === 'Send' && card('send')?.data.recipe === 'cmd:send', 'Shipped entry: pointing and speaking changed the wrong cards');
    afterPointedCheck();
    check(JSON.stringify(requests.filter(call => call.path === '/v1/graphs/wizard').at(-1)?.body).includes('선택 범위 노드: fetch'), 'Shipped entry: selected card missing from spoken request');
    const beforeUndo = requests.length;
    await act(async () => { root!.root.findByProps({ 'aria-label': 'Edit card by voice' }).props.onClick(); recognizer.hear('undo'); await settle(); });
    check(card('fetch')?.data.label === 'Collect news' && card('send')?.data.label === 'Send' && requests.length === beforeUndo, 'Shipped entry: one spoken word did not undo the misheard change locally');
  } finally {
    try {
      if (root) await act(async () => { root!.unmount(); });
    } finally {
      queryClient.clear();
      for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
      globalThis.setTimeout = realTimeout;
      globalThis.setInterval = realInterval;
      g.fetch = savedFetch;
      g.window = savedWindow;
      if (savedSpeech) Object.defineProperty(g, 'SpeechRecognition', savedSpeech); else delete g.SpeechRecognition;
    }
  }
}
