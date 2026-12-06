// Done when: the chat creative job card, driven through the real widget route and executor against a scripted provider,
//            shows queued → running → done, and holds sane state on five edges: the job fails · the person cancels it ·
//            progress is reported lower on a later poll (the bar does not move back) · a large multi-image result
//            (duplicates and untrusted hosts dropped) · the connection drops and returns (the card resumes on its own).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { CREATIVE_WIDGET_ROUTE, type CreativeWidget } from '../../../creative/widget-contract.js';
import { CreativeWidgetExecutor } from '../../../creative/widget-executor.js';
import { loadCreativePolicy } from '../../../creative/widget-policy.js';
import { handleCreativeWidget } from '../../../nexus/api/creative-widget-route.js';
import { createFakeCreativeJobProvider, type FakeCreativeJobState } from '../../fake-creative-job-provider.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const HOST = 'cdn.creative.sim';
const image = (id: string, host = HOST, type = 'image/png') => ({ id, url: `https://${host}/${id}.png`, type });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CREATIVE-WIDGET-JOBS',
  title: 'The chat creative job card shows queued/running/done/failed and stays sane on cancel, progress jitter, many images and a dropped connection',
  async run(ctx) {
    const fake = createFakeCreativeJobProvider({ mediaHost: HOST });
    const policy = loadCreativePolicy();
    policy.pollMs = 20;
    policy.providers = { ...policy.providers, sim: fake.provider };
    const executor = new CreativeWidgetExecutor(policy, join(ctx.universeRoot, policy.jobDirectory), Date.now,
      fake.dispatch as never, async () => null);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's React lives in apps/pwa/node_modules (no root types)
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const cardModule = '../../../../apps/pwa/src/components/chat/blocks/CreativeWidgetCard.tsx';
    const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const { CreativeWidgetCard } = await import(cardModule);
    const { DaemonContext } = await import(providerModule);
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://device/app/chat/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });

    let offline = false;
    const requests: Array<{ operation: string; ok: boolean }> = [];
    const client = {
      fetchJson: async (path: string, init?: RequestInit) => {
        const operation = String(JSON.parse(String(init?.body ?? '{}')).operation);
        if (path !== CREATIVE_WIDGET_ROUTE) throw new Error(`unexpected fake request ${path}`);
        if (offline) { requests.push({ operation, ok: false }); throw new TypeError('Failed to fetch'); }
        const res = await handleCreativeWidget(new Request(`http://device${path}`, init), () => true, () => executor);
        requests.push({ operation, ok: res.ok });
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      },
      fetchResponse: async () => new Response(null, { status: 404 }),
    };
    const value = { client, config: { baseUrl: 'http://device', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
    const tick = () => act(async () => { await new Promise<void>((r) => setTimeout(r, 25)); });
    const roots: Array<{ unmount(): void }> = [];

    async function mount() {
      const started = await executor.begin('sim', { prompt: 'Lecture cover' });
      const jobId = fake.lastJob()!;
      const host = dom.window.document.createElement('div');
      dom.window.document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: value as never }, createElement(CreativeWidgetCard, { id: started.id }))); });
      const card = () => host.querySelector('[data-elanous-creative-widget]');
      const state = () => card()?.getAttribute('data-elanous-creative-widget') ?? (host.textContent?.trim() || 'empty');
      const text = () => host.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const progress = () => {
        const raw = host.querySelector('progress')?.getAttribute('value');
        return raw == null ? undefined : Number(raw);
      };
      const until = async (ok: () => boolean) => { for (let i = 0; i < 120 && !ok(); i += 1) await tick(); return ok(); };
      const set = (s: FakeCreativeJobState) => fake.set(jobId, s);
      const click = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
        if (!button) throw new Error(`no ${label} button`);
        await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      };
      return { started: started as CreativeWidget, jobId, host, state, text, progress, until, set, click };
    }

    const checks: Array<{ edge: string; expected: string; observed: unknown; ok: boolean }> = [];
    const check = (edge: string, expected: string, ok: boolean, observed: unknown) => { checks.push({ edge, expected, observed, ok }); };
    try {
      // Main path: queued (with position) → running (progress) → done (one image).
      const main = await mount();
      await main.until(() => main.state() === 'queued');
      const queuedText = main.text();
      main.set({ status: 'running', progress: 0.4 });
      await main.until(() => main.state() === 'running' && main.progress() === 0.4);
      const runningProgress = main.progress();
      main.set({ status: 'done', progress: 1, results: [image('cover')] });
      await main.until(() => main.state() === 'done');
      check('main path', 'queued · Position 3 → running 0.4 → done with 1 image',
        queuedText.includes('In queue · Position 3') && runningProgress === 0.4 && main.state() === 'done'
          && main.host.querySelectorAll('img').length === 1 && main.host.querySelector('progress') === null,
        { queuedText, runningProgress, final: main.state(), images: main.host.querySelectorAll('img').length });

      // Edge 1: the provider reports failure mid-run.
      const failing = await mount();
      failing.set({ status: 'running', progress: 0.5 });
      await failing.until(() => failing.state() === 'running');
      failing.set({ status: 'failed' });
      await failing.until(() => failing.state() === 'failed');
      check('job fails', 'failed label · no progress bar · no gallery',
        failing.state() === 'failed' && failing.text().includes('Generation failed')
          && !failing.host.querySelector('progress') && !failing.host.querySelector('img'),
        { state: failing.state(), text: failing.text() });

      // Edge 2: the person cancels a running job; the provider's cancel tool is called once.
      const cancelled = await mount();
      cancelled.set({ status: 'running', progress: 0.2 });
      await cancelled.until(() => cancelled.state() === 'running');
      await cancelled.click('Cancel');
      await cancelled.until(() => cancelled.state() === 'cancelled');
      const cancelCalls = fake.calls.filter((c) => c.tool.endsWith('.cancel') && c.args.id === cancelled.jobId).length;
      check('job cancelled', 'cancelled label · provider cancel called once · no Cancel button left',
        cancelled.state() === 'cancelled' && cancelCalls === 1
          && ![...cancelled.host.querySelectorAll('button')].some((b) => b.textContent === 'Cancel'),
        { state: cancelled.state(), cancelCalls, text: cancelled.text() });

      // Edge 3: progress goes backwards on a later poll — the bar holds its highest value, then completes.
      const jitter = await mount();
      jitter.set({ status: 'running', progress: 0.6 });
      await jitter.until(() => jitter.progress() === 0.6);
      jitter.set({ status: 'running', progress: 0.3 });
      const before = requests.length;
      await jitter.until(() => requests.length >= before + 3);
      const heldAt = jitter.progress();
      jitter.set({ status: 'running', progress: 0.8 });
      await jitter.until(() => jitter.progress() === 0.8);
      const advancedTo = jitter.progress();
      jitter.set({ status: 'done', results: [image('jitter')] });
      await jitter.until(() => jitter.state() === 'done');
      check('progress goes backwards', 'bar holds 0.6 after a 0.3 report · then 0.8 · then done',
        heldAt === 0.6 && advancedTo === 0.8 && jitter.state() === 'done',
        { heldAt, advancedTo, final: jitter.state() });

      // Edge 4: a large result — six images, plus a duplicate id, an untrusted host and a non-media type that are dropped.
      const large = await mount();
      const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => image(id));
      large.set({ status: 'done', results: [...six, image('a'), image('evil', 'attacker.example'), image('doc', HOST, 'text/html')] });
      await large.until(() => large.state() === 'done');
      const images = [...large.host.querySelectorAll('img')].map((img) => img.getAttribute('src'));
      const candidates = (large.text().match(/Candidate \d/g) ?? []).length;
      check('large result', '6 images · 6 candidates · duplicate/untrusted/non-media dropped',
        images.length === 6 && candidates === 6 && images.every((src) => src?.startsWith(`https://${HOST}/`)),
        { images: images.length, candidates });

      // Edge 5: the connection drops while running; the job finishes meanwhile; the card resumes without a click.
      const dropped = await mount();
      dropped.set({ status: 'running', progress: 0.4 });
      await dropped.until(() => dropped.state() === 'running');
      offline = true;
      await dropped.until(() => dropped.host.querySelector('[role="alert"]') !== null);
      const alertShown = dropped.host.querySelector('[role="alert"]') !== null;
      dropped.set({ status: 'done', results: [image('after-drop')] });
      const failedBefore = requests.filter((r) => !r.ok).length;
      await dropped.until(() => requests.filter((r) => !r.ok).length >= failedBefore + 2);
      const offlineState = dropped.state();
      offline = false;
      const resumed = await dropped.until(() => dropped.state() === 'done');
      check('network drop then reconnect', 'alert while offline · last state kept (running) · resumes to done with no click · alert cleared',
        alertShown && offlineState === 'running' && resumed && dropped.host.querySelector('[role="alert"]') === null
          && dropped.host.querySelectorAll('img').length === 1,
        { alertShown, offlineState, resumed, final: dropped.state() });

      ctx.recorder.event('desktop.creative.requests', { total: requests.length, failed: requests.filter((r) => !r.ok).length });
      for (const entry of checks) ctx.recorder.event('desktop.creative.check', entry);
      const failed = checks.find((entry) => !entry.ok);
      if (failed) return { ok: false, reason: failed.edge, diff: `${failed.edge}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      for (const root of roots) await act(async () => root.unmount());
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, IS_REACT_ACT_ENVIRONMENT: false });
      dom.window.close();
    }
  },
}];
