// PWA-HOME-LOADING-NOT-OFFLINE (0.4.24 · P1): «홈이 첫 응답 전에 «Can't reach Elanous» red 라인을 보인다».
// 실제 진입점: DesktopHome(apps/pwa) — healthStrip(apps/pwa/src/lib/desktop-home.ts)은 body 가 null 이면
// 즉시 red 라인("Can't reach Elanous")을 내보낸다. 수리는 load 미해결 동안 로딩 라인("Looking at what is going on…")을
// 보이는 것 — 판정을 렌더 여부가 아니라 요청 상태에서 한다.
// REAL: DesktopHome 렌더 ⊕ healthStrip — 실제 라벨 문자열 그대로 관측. FAKE: client(fetchJson 제어)·
//   window(가짜 타이머·location)·daemon 문맥 — 장면이 주입하는 동적 값. No shadow mode.
// GREEN(수리 켬): 15초 미해결 첫 홈 요청 동안 로딩 라인 유지·red 라인 부재; 첫 응답 후 로딩 종료·
//   "Elanous is running"; 거부된 연결은 정확히 "Can't reach Elanous".
// RED(수리 끔): DesktopHome 의 로딩 분기(!body && loadError === null && doctorState === 'healthy')를
//   지우면 healthStrip(null, …) 이 첫 렌더부터 red 라인을 내보낸다 — 아래 첫 단언들이 실패한다.
import { strictEqual } from 'node:assert';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { DesktopHome } from '../../../../apps/pwa/src/components/home/DesktopHome.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import { runHomeLoadingScene } from '../../../../apps/pwa/src/lib/home-loading-scene.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const g = globalThis as unknown as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: unknown };

// react ⊕ react-test-renderer 는 apps/pwa 안에서 해석한다(루트엔 react 가 없다) — pwa 의 실제 테스트 파일에 닻을 내린다.
const requireFromPwa = createRequire(fileURLToPath(new URL('../../../../apps/pwa/src/components/home/DesktopHome.loading.test.tsx', import.meta.url)));
const react = requireFromPwa('react') as { createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown };
const reactTestRenderer = requireFromPwa('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (element: unknown) => {
    toJSON: () => unknown;
    unmount: () => void;
    root: { findByProps: (props: Record<string, unknown>) => { props: { value?: string; onChange?: (e: { target: { value: string } }) => void } } };
  };
};

const homeResponse = {
  ok: true, at: '2026-12-03T14:00:00Z',
  needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
  working: {
    workers: { source: 'worker-registry', ok: true, items: [], total: 0 },
    elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
  },
  noticed: { source: null, ok: true, items: [], total: 0 },
};

interface PendingRequest { path: string; resolve: (value: unknown) => void; reject: (reason: Error) => void }
interface Harness {
  paths: string[];
  pending: PendingRequest[];
  selectDestination: (value: string) => Promise<void>;
  destinationValue: () => string | undefined;
  advance: (ms: number) => Promise<void>;
  text: () => string;
  unmount: () => Promise<void>;
}

let firstOriginal: { window: unknown; actEnv: unknown } | undefined;

async function mountHome(options?: {
  projects?: { id: string; name: string }[];
  activeProjectId?: string | null;
}): Promise<Harness> {
  let clock = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextTimer = 0;
  const originalWindow = g.window;
  const originalActEnv = g.IS_REACT_ACT_ENVIRONMENT;
  if (!firstOriginal) firstOriginal = { window: originalWindow, actEnv: originalActEnv };
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.window = {
    location: { hash: '' },
    addEventListener() {}, removeEventListener() {},
    setTimeout(run: () => void, delay: number) { const id = ++nextTimer; timers.set(id, { at: clock + delay, run }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  const pending: PendingRequest[] = [];
  const paths: string[] = [];
  const projects = options?.projects ?? [];
  const activeProjectId = options?.activeProjectId ?? null;
  const client = {
    fetchJson(path: string) {
      paths.push(path);
      if (path.startsWith('/v1/desktop/home')) return new Promise((resolve, reject) => pending.push({ path, resolve, reject }));
      if (path === '/v1/usage') return Promise.resolve({ ok: true, rows: [] });
      if (path === '/v1/projects') return Promise.resolve({ projects });
      if (path === '/v1/sessions/store') return Promise.resolve({ sessions: [] });
      if (path === '/v1/desktop/active-project') return Promise.resolve({ projectId: activeProjectId, at: activeProjectId ? new Date().toISOString() : null });
      throw new Error(`Unexpected request ${path}`);
    },
  };
  const context = { client, config: { baseUrl: 'http://localhost', token: '', provider: '' }, daemonAvailable: false, sessionId: '', setSessionId() {}, setConfig() {} };
  let tree: ReturnType<typeof reactTestRenderer.create> | undefined;
  await reactTestRenderer.act(async () => {
    tree = reactTestRenderer.create(react.createElement(DaemonContext.Provider, { value: context }, react.createElement(DesktopHome)));
  });
  return {
    paths, pending,
    async selectDestination(value: string) {
      const select = tree!.root.findByProps({ 'aria-label': 'Destination' });
      await reactTestRenderer.act(async () => { select.props.onChange?.({ target: { value } }); });
    },
    destinationValue: () => tree!.root.findByProps({ 'aria-label': 'Destination' }).props.value,
    async advance(ms: number) {
      const target = clock + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > target) break;
        clock = next[1].at;
        timers.delete(next[0]);
        await reactTestRenderer.act(async () => { next[1].run(); });
      }
      clock = target;
    },
    text: () => JSON.stringify(tree!.toJSON()),
    async unmount() {
      if (tree) await reactTestRenderer.act(() => { tree!.unmount(); });
      g.window = originalWindow;
      g.IS_REACT_ACT_ENVIRONMENT = originalActEnv;
    },
  };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  setDebugEnabled(false);
  try {
    // (1) 첫 홈 요청이 15초 미해결인 동안 — 로딩 라인, red 라인 부재(핵심 결함 단언 · 수리 끄면 RED).
    const home = await mountHome();
    strictEqual(home.paths.includes('/v1/desktop/home'), true, '첫 홈 요청이 발생해야 한다');
    strictEqual(home.text().includes('Looking at what is going on…'), true, '요청 미해결 동안 로딩 라인이 보여야 한다');
    strictEqual(home.text().includes("Can't reach Elanous"), false, '미해결 동안 red 라인이 뜨면 안 된다 — 셀 결함의 직접 단언');
    strictEqual(home.text().includes('Elanous is not answering right now.'), false, '미해결 동안 실패 문구도 부재');
    await home.advance(15_000);
    strictEqual(home.text().includes('Looking at what is going on…'), true, '15초 미해결 후에도 로딩 유지');
    strictEqual(home.text().includes("Can't reach Elanous"), false, '15초 미해결 후에도 red 라인 부재');
    // (2) 첫 응답 — 로딩 종료·running 표시.
    await reactTestRenderer.act(async () => { home.pending[0]!.resolve(homeResponse); });
    strictEqual(home.text().includes('Looking at what is going on…'), false, '첫 응답 후 로딩 종료');
    strictEqual(home.text().includes('Elanous is running'), true, '첫 응답 후 running 표시');
    strictEqual(home.text().includes("Can't reach Elanous"), false, '응답 후 red 라인 부재');
    await home.unmount();
    // (3) 거부된 연결 — 정확히 failure 표시.
    const refused = await mountHome();
    strictEqual(refused.pending.length, 1, '거부 시나리오의 첫 요청');
    await reactTestRenderer.act(async () => { refused.pending[0]!.reject(new Error('ECONNREFUSED')); });
    strictEqual(refused.text().includes('Looking at what is going on…'), false, '거부 후에는 로딩이 아니다');
    strictEqual(refused.text().includes("Can't reach Elanous"), true, '거부된 연결은 Can\'t reach Elanous 표시');
    await refused.unmount();
    // (4) 프로젝트 A 요청 대기 중 B 로 전환하면 A 의 지연 응답은 무시하고, 동일 목적지 B 의 느린 첫 응답은 허용한다.
    const switched = await mountHome({
      projects: [
        { id: 'proj-a', name: 'Project A' },
        { id: 'proj-b', name: 'Project B' },
      ],
      activeProjectId: 'proj-a',
    });
    strictEqual(switched.pending[0]?.path, '/v1/desktop/home?project=proj-a', '초기 목적지는 프로젝트 A 여야 한다');
    await switched.selectDestination('proj-b');
    strictEqual(switched.destinationValue(), 'proj-b', '목적지가 B 로 전환되어야 한다');
    strictEqual(switched.pending[1]?.path, '/v1/desktop/home?project=proj-b', 'B 목적지 요청이 시작되어야 한다');
    await reactTestRenderer.act(async () => {
      switched.pending[0]!.resolve({
        ...homeResponse,
        noticed: {
          source: 'noticed', ok: true, total: 1,
          items: [{ id: 'n-a', title: 'Suggestion for Project A', proposal: 'Noticed from A', category: 'decision', matchedTerms: ['auth'], sourceProject: { name: 'Other' }, targetProject: { name: 'Project A', id: 'proj-a' }, evidence: { source: 'decisions', excerpt: 'excerpt' } }],
        },
      });
    });
    strictEqual(switched.text().includes('Noticed from A'), false, 'B 대기 중 도착한 A 지연 응답은 화면에 적용되면 안 된다');
    await switched.advance(4_000);
    strictEqual(switched.pending.length, 3, '4초 갱신으로 B 의 두 번째 요청이 대기 중이어야 한다');
    await reactTestRenderer.act(async () => {
      switched.pending[1]!.resolve({
        ...homeResponse,
        noticed: {
          source: 'noticed', ok: true, total: 1,
          items: [{ id: 'n-b', title: 'Suggestion for Project B', proposal: 'Noticed from B', category: 'decision', matchedTerms: ['auth'], sourceProject: { name: 'Other' }, targetProject: { name: 'Project B', id: 'proj-b' }, evidence: { source: 'decisions', excerpt: 'excerpt' } }],
        },
      });
    });
    strictEqual(switched.text().includes('Noticed from B'), true, '동일 목적지 B 의 느린 첫 응답은 허용되어야 한다');
    await switched.unmount();
    ctx.recorder.event('pwa.home.loading.proved', { heldWhileUnresolved: true, refusalShown: true, destinationSwitchGuarded: true });
    return { ok: true };
  } catch (error) {
    return fail('pwa-home-loading scene failed', error instanceof Error ? error.message : String(error));
  } finally {
    if (firstOriginal) { g.window = firstOriginal.window; g.IS_REACT_ACT_ENVIRONMENT = firstOriginal.actEnv; }
    setDebugEnabled(true);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-HOME-LOADING-NOT-OFFLINE',
  title: 'Home shows loading, not offline, until the first answer or a real failure',
  async run(ctx) {
    const mainOutcome = await scene(ctx);
    if (!mainOutcome.ok) return mainOutcome;
    const failures = await runHomeLoadingScene();
    ctx.recorder.event('home-loading', { failures, universe: ctx.universeRoot });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
