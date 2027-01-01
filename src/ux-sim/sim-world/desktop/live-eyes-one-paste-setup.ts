// The shipped live offer and daemon, with a made-up service and no paid calls.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { world } from './LIVE-EYES-TALK.js';
import { handleLiveEyes } from '../../../nexus/api/live-eyes.js';
import { checkLiveKey } from '../../../live-eyes/check-key.js';
import type { SimWorldScenario } from '../types.js';
import '../../../../apps/pwa/src/lib/testing/button-library-first';

const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
const until = async (name: string, check: () => boolean) => {
  const deadline = Date.now() + 8000; // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
  while (!check()) {
    assert.ok(Date.now() < deadline, `expected ${name}; observed timeout`);
    await Bun.sleep(10); // Wait for the fake service and React to settle.
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-ONE-PASTE-SETUP', title: 'The live offer keeps the price visible at the daily limit',
  async run(ctx) {
    const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'en-US' });
    dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key] });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { act, createElement, simCreateRoot } = await import('../../../../apps/pwa/src/lib/live-eyes/sim-react');
    const { LiveTalkOffer } = await import('../../../../apps/pwa/src/lib/live-eyes/can-talk');
    const { LiveTalkCard } = await import('../../../../apps/pwa/src/components/settings/LiveTalkCard');
    const { SettingsPanel } = await import('../../../../apps/pwa/src/components/settings/SettingsPanel');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const root = await simCreateRoot(dom.window.document.getElementById('r')!);
    const a = world(join(ctx.universeRoot, `offer-${ctx.seed}`));
    let starts = 0;
    const daemon = { client: a.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'made-up', setSessionId() {} };
    const render = async () => { await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(LiveTalkOffer, { start: () => { starts++; } }))); }); };
    try {
      await render();
      const text = () => dom.window.document.getElementById('r')?.textContent ?? '';
      assert.match(text(), /\$0\.07 a minute, at most \$2\.00 a day/, `expected price and daily limit before starting; observed ${text()}`);
      assert.equal(a.posted.length, 0, `expected no paid call for the offer; observed ${a.posted.length}`);
      const talk = await a.press();
      try {
        await until('fake session opened', () => talk.view().money !== null);
        a.service({ type: 'session.started' });
        // source: graphs/policies/live-eyes.yaml — simulate reported usage above its daily cap.
        a.watch({ type: 'session.usage.updated', usage: { seconds: 2400, active_seconds: 2400 } });
        a.pass(1);
      } finally { talk.end(); }
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('online')); });
      assert.match(text(), /\$0\.07 a minute, at most \$2\.00 a day/, `expected price and daily limit even after the limit is reached; observed ${text()}`);
      assert.match(text(), /limit of today is reached/, `expected limit reached notice; observed ${text()}`);
      assert.equal((dom.window.document.querySelector('[data-el="live.start"]') as HTMLButtonElement | null)?.disabled, true, 'expected start disabled at the limit; observed enabled or missing');
      assert.equal(starts, 0, `expected no UI start; observed ${starts}`);
      const requests: string[] = [];
      let allowed = false, savedKey = '';
      const setupClient = { fetchJson: async (path: string, init?: RequestInit) => {
        if (!init) return { can: false, perMinute: 0.07, limit: 2, today: 0 }; // source: graphs/policies/live-eyes.yaml
        if (path === '/v1/config/secrets') {
          const body = JSON.parse(String(init.body));
          assert.equal(body.id, 'OPENAI_API_KEY');
          savedKey = body.value;
          return { stored: true };
        }
        const response = await handleLiveEyes(new Request('http://localhost/v1/live-eyes', init), undefined, undefined, undefined, undefined,
          (key, model) => checkLiveKey(key, model, async (url, options) => {
            requests.push(`${options?.method} ${url}`);
            return Response.json({ data: allowed ? [{ id: model }] : [{ id: 'other-model' }] });
          }), async () => 'made-up-existing-key');
        return response.json();
      } };
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: { ...daemon, client: setupClient } as never }, createElement(LiveTalkOffer, { start: () => { starts++; } }))); });
      assert.match(text(), /\$0\.07 a minute, at most \$2\.00 a day/, `expected price before a key is configured; observed ${text()}`);
      assert.equal(dom.window.document.querySelector('[data-el="live.start"]'), null, 'expected no paid start without a key');
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: { ...daemon, client: setupClient } as never }, createElement(LiveTalkCard))); });
      const input = dom.window.document.querySelector('[data-el="live.key"]')!;
      const paste = async () => { await act(async () => {
        const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'made-up-pasted-key' } });
        input.dispatchEvent(event);
      }); };
      await paste();
      assert.match(text(), /cannot use the live model.*OpenAI account/, `expected model access guidance; observed ${text()}`);
      assert.equal(savedKey, '', 'expected no save for an unavailable model');
      allowed = true;
      await paste();
      assert.match(text(), /This key is saved for live talk/, `expected confirmation for an allowed key; observed ${text()}`);
      assert.equal(savedKey, 'made-up-pasted-key', 'expected the pasted key saved for live talk');
      await act(async () => { (dom.window.document.querySelector('button') as HTMLButtonElement).click(); });
      assert.match(text(), /This key can use live talk/, `expected existing key to be checked; observed ${text()}`);
      assert.deepEqual(requests, ['GET https://api.openai.com/v1/models', 'GET https://api.openai.com/v1/models', 'GET https://api.openai.com/v1/models'], `expected only model list requests; observed ${JSON.stringify(requests)}`);
      assert.ok(!text().includes('made-up-pasted-key'), 'expected pasted key to stay out of the card text');
      // A separate person and service: this service recognizes exactly the pasted key,
      // but its model list omits the live model. All daemon requests pass the real door.
      const deniedKey = 'made-up-denied-key';
      const serviceCalls: Array<{ method: string; url: string; authorization: string }> = [];
      const doorCalls: string[] = [];
      const deniedClient = { fetchJson: async (path: string, init?: RequestInit) => {
        if (path === '/v1/config/secrets') { doorCalls.push('save'); return { stored: true }; }
        const request = new Request('http://localhost' + path, init);
        if (init?.body) doorCalls.push(String(JSON.parse(String(init.body)).do));
        const response = await handleLiveEyes(request, undefined, undefined, undefined, undefined,
          (key, model) => checkLiveKey(key, model, async (url, options) => {
            const authorization = new Headers(options?.headers).get('authorization') ?? '';
            serviceCalls.push({ method: options?.method ?? 'GET', url: String(url), authorization });
            return authorization === `Bearer ${deniedKey}`
              ? Response.json({ data: [{ id: 'ordinary-model' }] })
              : new Response('', { status: 401 });
          }), async () => deniedKey);
        return response.json();
      } };
      const { AppRouterContext } = await import('../../../../apps/pwa/node_modules/next/dist/shared/lib/app-router-context.shared-runtime');
      const { ThemeProvider } = await import('../../../../apps/pwa/src/components/providers/ThemeProvider');
      const panelClient = { ...deniedClient, fetchResponse: async (path: string, init?: RequestInit) => path === '/v1/live-eyes' ? Response.json(await deniedClient.fetchJson(path, init)) : Response.json({}) };
      await act(async () => { root.render(createElement(AppRouterContext.Provider, { value: { push() {}, replace() {}, prefetch() {} } as never }, createElement(DaemonContext.Provider, { value: { ...daemon, setConfig() {}, client: panelClient } as never }, createElement(ThemeProvider, null, createElement(SettingsPanel))))); });
      await until('settings price', () => /\$0\.07 a minute, at most \$2\.00 a day/.test(text()));
      assert.match(text(), /\$0\.07 a minute, at most \$2\.00 a day/, `C2 expected price and daily limit in settings before talk; observed ${text()}`);
      const deniedInput = dom.window.document.querySelector('[data-el="live.key"]') as HTMLInputElement;
      assert.equal(deniedInput.disabled, false, `U1 expected paste enabled after price; observed disabled=${deniedInput.disabled}`);
      const existing = Array.from(dom.window.document.querySelectorAll('button')).find(button => /Check the key already saved/.test(button.textContent ?? ''));
      assert.ok(existing, `E2 expected an offer to check the saved key; observed ${text()}`);
      await act(async () => {
        const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => deniedKey } });
        deniedInput.dispatchEvent(event);
      });
      assert.match(text(), /This key cannot use the live model\. Check model access in your OpenAI account\./, `C1/E1 expected denied access and where to get it; observed ${text()}`);
      assert.deepEqual(serviceCalls, [{ method: 'GET', url: 'https://api.openai.com/v1/models', authorization: `Bearer ${deniedKey}` }], `U1 expected one recognized key model-list check; observed ${JSON.stringify(serviceCalls)}`);
      assert.deepEqual(doorCalls, ['check-key'], `C1 expected no save or paid session from one paste; observed ${JSON.stringify(doorCalls)}`);
      await act(async () => { existing.click(); });
      assert.match(text(), /This key cannot use the live model\. Check model access in your OpenAI account\./, `E2 expected the saved key checked without a paste; observed ${text()}`);
      assert.deepEqual(doorCalls, ['check-key', 'check-key'], `E2 expected only two key checks and no paid session; observed ${JSON.stringify(doorCalls)}`);
      assert.equal(serviceCalls.length, 2, `E2 expected the saved key to reach the model list; observed ${serviceCalls.length} calls`);
      assert.equal(serviceCalls[1]?.authorization, `Bearer ${deniedKey}`, `E2 expected the stored key; observed ${serviceCalls[1]?.authorization}`);
      assert.equal(a.posted.length, 1, `C1 expected no additional paid session during setup; observed ${a.posted.length}`);
      ctx.recorder.event('desktop.live-eyes-one-paste-setup', { seed: ctx.seed });
      return { ok: true };
    } finally {
      await act(async () => root.unmount()); dom.window.close();
      for (const key of keys) { const old = saved[key]; if (old) Object.defineProperty(globalThis, key, old); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
