import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DesktopHome } from './DesktopHome';

// Control the browser's timer without waiting 15 real seconds. The requests
// themselves remain pending until the test explicitly resolves or rejects them.
const originalWindow = globalThis.window;
const originalActEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
let tree: ReactTestRenderer | undefined;
afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
  (globalThis as any).window = originalWindow;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
});

async function mountHome(options?: {
  projects?: { id: string; name: string }[];
  activeProjectId?: string | null;
}) {
  let clock = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextTimer = 0;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).window = {
    location: { hash: '' },
    addEventListener() {}, removeEventListener() {},
    setTimeout(run: () => void, delay: number) { const id = ++nextTimer; timers.set(id, { at: clock + delay, run }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  const pending: { path: string; resolve: (value: unknown) => void; reject: (reason: Error) => void }[] = [];
  const paths: string[] = [];
  const projects = options?.projects ?? [];
  const activeProjectId = options?.activeProjectId ?? null;
  const client = { fetchJson(path: string) {
    paths.push(path);
    if (path.startsWith('/v1/desktop/home')) return new Promise((resolve, reject) => pending.push({ path, resolve, reject }));
    if (path === '/v1/usage') return Promise.resolve({ ok: true, rows: [] });
    if (path === '/v1/projects') return Promise.resolve({ projects });
    if (path === '/v1/sessions/store') return Promise.resolve({ sessions: [] });
    if (path === '/v1/desktop/active-project') return Promise.resolve({ projectId: activeProjectId, at: activeProjectId ? new Date().toISOString() : null });
    throw new Error(`Unexpected request ${path}`);
  } };
  const context = { client, config: { baseUrl: 'http://localhost', token: '', provider: '' }, daemonAvailable: false, sessionId: '', setSessionId() {}, setConfig() {} } as unknown as NonNullable<React.ContextType<typeof DaemonContext>>;
  await act(async () => { tree = create(<DaemonContext.Provider value={context}><DesktopHome /></DaemonContext.Provider>); });
  return {
    paths, pending,
    async selectDestination(value: string) {
      const select = tree!.root.findByProps({ 'aria-label': 'Destination' });
      await act(async () => { select.props.onChange({ target: { value } }); });
    },
    destinationValue: () => tree!.root.findByProps({ 'aria-label': 'Destination' }).props.value as string,
    async advance(ms: number) {
      const target = clock + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > target) break;
        clock = next[1].at;
        timers.delete(next[0]);
        await act(async () => { next[1].run(); });
      }
      clock = target;
    },
    text: () => JSON.stringify(tree!.toJSON()),
  };
}

test('pending home request remains loading after 15 seconds, not offline', async () => {
  const home = await mountHome();
  expect(home.paths).toContain('/v1/desktop/home');
  expect(home.text()).toContain('Looking at what is going on…');
  await home.advance(15_000);
  expect(home.pending.length).toBe(2); // initial request and four-second refresh
  expect(home.text()).toContain('Looking at what is going on…');
  expect(home.text()).not.toContain('Elanous is not answering right now.');
  expect(home.text()).not.toContain("Can't reach Elanous");
});

const homeResponse = {
  ok: true, at: '2026-12-03T14:00:00Z',
  needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
  working: {
    workers: { source: 'worker-registry', ok: true, items: [], total: 0 },
    elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
  },
  noticed: { source: null, ok: true, items: [], total: 0 },
};

test('first response after 15 seconds ends loading while refresh is pending', async () => {
  const home = await mountHome();
  await home.advance(15_000);
  await act(async () => { home.pending[0].resolve(homeResponse); });
  expect(home.text()).not.toContain('Looking at what is going on…');
  expect(home.text()).toContain('Elanous is running');
  expect(home.text()).not.toContain("Can't reach Elanous");
});

test('nothing to decide and nothing at work: one sentence, no empty heading', async () => {
  const home = await mountHome();
  await act(async () => { home.pending[0].resolve(homeResponse); });
  expect(home.text()).toContain('Nothing is running. Tell Elanous what to do.');
  for (const heading of ['Needs you', 'Working now', 'Noticed across your projects']) expect(home.text()).not.toContain(heading);
});

test('an older response cannot overwrite a completed newer response', async () => {
  const home = await mountHome();
  await home.advance(4_000);
  await act(async () => { home.pending[1].resolve(homeResponse); });
  await act(async () => { home.pending[0].reject(new Error('late failure')); });
  expect(home.text()).toContain('Elanous is running');
  expect(home.text()).not.toContain("Can't reach Elanous");
});

test('a refused home connection leaves loading and shows the failure', async () => {
  const home = await mountHome();
  expect(home.pending.length).toBe(1);
  await act(async () => { home.pending[0].reject(new Error('ECONNREFUSED')); });
  expect(home.text()).not.toContain('Looking at what is going on…');
  expect(home.text()).toContain('Elanous is not answering right now.');
  expect(home.text()).toContain("Can't reach Elanous");
});

const noticedItem = (id: string, proposal: string, projectId: string, projectName: string) => ({
  id,
  title: `Suggestion for ${projectName}`,
  proposal,
  category: 'decision' as const,
  matchedTerms: ['auth'],
  sourceProject: { name: 'Other Project' },
  targetProject: { name: projectName, id: projectId },
  evidence: { source: 'decisions', excerpt: 'excerpt' },
});

test('switching destination A to B drops A late response while allowing slow first response for B', async () => {
  const home = await mountHome({
    projects: [
      { id: 'proj-a', name: 'Project A' },
      { id: 'proj-b', name: 'Project B' },
    ],
    activeProjectId: 'proj-a',
  });
  expect(home.pending.map((p) => p.path)).toEqual(['/v1/desktop/home?project=proj-a']);

  // User switches from A to B while A is still pending.
  await home.selectDestination('proj-b');
  expect(home.destinationValue()).toBe('proj-b');
  expect(home.pending.map((p) => p.path)).toEqual([
    '/v1/desktop/home?project=proj-a',
    '/v1/desktop/home?project=proj-b',
  ]);

  // A's late response arrives while B's request is still pending: must NOT apply A's Noticed items.
  await act(async () => {
    home.pending[0].resolve({
      ...homeResponse,
      noticed: { source: 'noticed', ok: true, items: [noticedItem('n-a', 'Noticed from A', 'proj-a', 'Project A')], total: 1 },
    });
  });
  expect(home.destinationValue()).toBe('proj-b');
  expect(home.text()).not.toContain('Noticed from A');
  expect(home.text()).toContain('Looking at what is going on…');

  // Four-second refresh fires for the same destination B while B's first request is still pending.
  await home.advance(4_000);
  expect(home.pending.map((p) => p.path)).toEqual([
    '/v1/desktop/home?project=proj-a',
    '/v1/desktop/home?project=proj-b',
    '/v1/desktop/home?project=proj-b',
  ]);

  // B's slow first response arrives before B's refresh completes: must be allowed.
  await act(async () => {
    home.pending[1].resolve({
      ...homeResponse,
      noticed: { source: 'noticed', ok: true, items: [noticedItem('n-b', 'Noticed from B', 'proj-b', 'Project B')], total: 1 },
    });
  });
  expect(home.destinationValue()).toBe('proj-b');
  expect(home.text()).toContain('Noticed from B');
  expect(home.text()).not.toContain('Noticed from A');
  expect(home.text()).not.toContain('Looking at what is going on…');
});
