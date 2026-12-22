// Evidence-only: main already provides the card, retry route and AR permission recovery.
// Fake OS/helper devices and saved state live in this universe; no hardware or network receipt.
// Requires the locked apps/pwa dependencies for the real React card.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { desktopPermissions, handlePermissionUrl, type PermissionView } from '../../../../apps/desktop/src/health-doctor.js';
import { requestPermission, type PermissionState } from '../../../../apps/desktop/src/os-permissions.js';
import { macGuide } from '../../../../apps/desktop/src/screen-ar/screen-ar-mac.js';
import { launchNativeHand } from '../../../../apps/desktop/src/computer-use-engine.js';
import { runGuide } from '../../../../apps/desktop/src/screen-ar/guide-engine.js';
import { fakeClock, fakeExecutor, loadPermissionsGuide } from '../desktop/rtcu-screen-ar-guide-schema.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactLike = { createElement(type: unknown): unknown; act(fn: () => Promise<void>): Promise<void> };
type Renderer = { createRoot(el: Element): { render(node: unknown): void; unmount(): void } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SCREEN-AR-PERMISSION-ONBOARDING-NEXT',
  title: 'One permission card retries into a usable AR screen action',
  async run(ctx) {
    const deviceFile = join(ctx.universeRoot, 'permission-device.json');
    const stateFile = join(ctx.universeRoot, 'screen-command.json');
    const captureFile = join(ctx.universeRoot, 'screen-capture.json');
    writeFileSync(deviceFile, JSON.stringify({ screen: false, accessibility: false }));
    const device = (): { screen: boolean; accessibility: boolean } => JSON.parse(readFileSync(deviceFile, 'utf8'));
    const saved = (): PermissionState | undefined => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : undefined;
    let allowOnShow = false, currentStep = '', captures = 0;
    const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
    const views: PermissionView[] = [];
    const os = {
      getMediaAccessStatus: (key: string) => key === 'screen' && !device().screen ? 'denied' : 'granted',
      isTrustedAccessibilityClient: () => device().accessibility,
      askForMediaAccess: async () => true,
    };
    const capturer = { async getSources(options: unknown) {
      assert.deepEqual(options, { types: ['screen'] });
      assert.deepEqual(device(), { screen: true, accessibility: true });
      captures++;
      const sources = [{ id: 'synthetic-screen', name: 'AR screen' }];
      writeFileSync(captureFile, JSON.stringify(sources));
      return sources;
    } };
    const guide = macGuide({ os, clock: fakeClock(), targets: () => [], open: async () => {},
      record(kind, data) { events.push({ kind, data }); ctx.recorder.event('ar.' + kind, data); },
      async ask(action, fields = {}) {
        if (action === 'version') return { version: '27.2' };
        if (action === 'probe') {
          const state = device();
          const granted = fields.key === 'tcc.screen-capture' ? state.screen
            : fields.key === 'tcc.accessibility' ? state.accessibility : true;
          return { granted, verified: granted };
        }
        if (action === 'locate') {
          currentStep = String(fields.step);
          return { rect: [12, 34, 56, 78], hint: 'allow' };
        }
        if (action === 'show' && allowOnShow) {
          const state = device();
          if (currentStep === 'screen-capture') state.screen = true;
          if (currentStep === 'accessibility') state.accessibility = true;
          writeFileSync(deviceFile, JSON.stringify(state));
        }
        return {};
      },
    });
    const doctor = desktopPermissions({ guide, os, desktopCapturer: capturer, version: 'fixture-version',
      load: saved, save: state => writeFileSync(stateFile, JSON.stringify(state)),
      adHoc: () => false, open() {}, log() {},
    });
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://device.test/app/settings' });
    Object.defineProperties(dom.window.navigator, {
      userAgent: { value: 'Electron/1.0' }, platform: { value: 'MacIntel' }, language: { value: 'en-US' },
    });
    const globals = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const previous = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
      navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true }))
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const pending: Promise<void>[] = [];
    dom.window.open = (url) => {
      const result = handlePermissionUrl(String(url), dom.window.location.href, 'https://device.test', doctor, view => {
        views.push(view);
        dom.window.dispatchEvent(new dom.window.CustomEvent('elanous-screen-command', { detail: view }));
      });
      assert.notEqual(result, false);
      if (result) pending.push(result);
      return null;
    };
    const { createElement, act } = requirePwa('react') as ReactLike;
    const { createRoot } = requirePwa('react-dom/client') as Renderer;
    const componentPath = '../../../../apps/pwa/src/components/settings/ScreenCommandCard.tsx';
    const root = createRoot(dom.window.document.getElementById('root')!);
    try {
      const { ScreenCommandCard } = await import(componentPath);
      const drain = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
      await act(async () => { root.render(createElement(ScreenCommandCard)); });
      await act(drain);
      const doc = dom.window.document;
      const checkbox = doc.querySelector<HTMLInputElement>('input[type="checkbox"]');
      assert.ok(checkbox, 'the real desktop card mounted');
      await act(async () => { checkbox.click(); await drain(); });
      assert.equal(doc.querySelectorAll('section').length, 1);
      assert.equal(doc.querySelectorAll('[aria-live="polite"]').length, 1);
      assert.deepEqual(views.at(-1)?.rows, { screen: 'denied', accessibility: 'unknown', input: 'unknown', microphone: 'granted' });
      assert.equal(saved()?.guidedVersion, undefined);
      assert.equal(captures, 0);
      assert.equal(existsSync(captureFile), false);
      assert.ok(events.some(event => event.kind === 'needs-human'));
      const retry = () => [...doc.querySelectorAll('button')].filter(button => button.textContent === 'Retry setup');
      assert.equal(retry().length, 1);
      ctx.recorder.event('ar.card', { cards: 1, retryButtons: 1, screen: 'denied', accessibility: 'unknown' });
      allowOnShow = true;
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); await drain(); });
      assert.deepEqual(device(), { screen: false, accessibility: false });
      await act(async () => { retry()[0]!.click(); await drain(); });
      assert.deepEqual(device(), { screen: true, accessibility: true });
      assert.deepEqual(views.at(-1)?.rows, { screen: 'granted', accessibility: 'granted', input: 'granted', microphone: 'granted' });
      assert.equal(saved()?.guidedVersion, 'fixture-version');
      assert.equal(retry().length, 0);
      assert.equal(doc.querySelectorAll('section').length, 1);
      assert.ok(events.some(event => event.kind === 'guide.done'));
      await requestPermission('screen', os, capturer);
      assert.equal(captures, 1);
      assert.deepEqual(JSON.parse(readFileSync(captureFile, 'utf8')), [{ id: 'synthetic-screen', name: 'AR screen' }]);
      ctx.recorder.event('ar.recovered', { screen: 'granted', accessibility: 'granted', captures });
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }

    // E1: installed helper signature mismatch refuses before any helper process starts.
    let spawned = false;
    const signatureRows: unknown[] = [];
    const launched = await launchNativeHand('darwin', 'TEAMAAAAAA', 'TEAMBBBBBB', {
      macHand: { packaged: true, env: { NODE_ENV: 'test' }, resourcesPath: join(ctx.universeRoot, 'Fixture.app/Contents/Resources'), exists: () => true },
      async verifyMacCode(file) { if (file.endsWith('elanous-hand')) throw Error('signature mismatch'); },
      spawnMac() { spawned = true; throw Error('must not spawn'); },
      record(kind, data) { signatureRows.push({ kind, ...data }); },
    });
    try {
      assert.equal(spawned, false);
      assert.deepEqual(signatureRows, [{ kind: 'hand.signature.checked', verified: false, reason: 'signature-unverified' }]);
      assert.deepEqual(await launched.helper.bind('fixture'), { error: 'helper_missing' });
      ctx.recorder.event('ar.signature-refused', { spawned, reason: 'signature-unverified' });
    } finally { await launched.helper.dispose(); }

    // E1: the actual Windows guide falls back to a screen bubble with a reason when UIA has no element.
    const offset = Math.floor(ctx.random() * 100);
    const fake = fakeExecutor([offset, offset, 800, 600], { missing: ['microphone-windows'] });
    const fallbackRows: Array<{ kind: string; data: Record<string, unknown> }> = [];
    const result = await runGuide({ guide: loadPermissionsGuide(), host: { platform: 'windows', version: '10.0.26100' },
      executor: fake.executor, clock: fakeClock(), record: (kind, data) => { fallbackRows.push({ kind, data }); },
    });
    assert.deepEqual(result, { status: 'done', steps: ['microphone-windows'] });
    assert.equal(fake.overlays.length, 1);
    assert.equal(fake.overlays[0]?.kind, 'bubble');
    const row = fallbackRows.find(event => event.kind === 'overlay.bubble');
    assert.equal(row?.data.error, 'element-not-found');
    assert.equal(row?.data.anchor, 'window-center');
    ctx.recorder.event('ar.uia-fallback', { kind: 'bubble', reason: 'element-not-found', status: result.status });
    return { ok: true };
  },
}];
