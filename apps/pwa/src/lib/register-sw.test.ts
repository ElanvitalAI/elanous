// PWA service worker registration helper — unit tests.
//
// We can't drive the real `navigator.serviceWorker` API from bun
// (no jsdom · no real browser). Instead we stub the global navigator
// + window enough to verify the helper's branching:
//   - SSR safety (no window/navigator)
//   - missing serviceWorker API
//   - insecure context
//   - register success (registered)
//   - register success with waiting (updateAvailable)
//   - register failure (error)
//
// The actual SW lifecycle (install/activate/fetch) is browser-only;
// dogfood verification is captured in the PR description.

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import {
  registerServiceWorker,
  postSkipWaiting,
  _resetRegisterSwCache,
} from './register-sw';

const realWindow = (globalThis as { window?: unknown }).window;
const realNavigator = (globalThis as { navigator?: unknown }).navigator;

interface FakeSWRegistration {
  scope: string;
  waiting: { postMessage: (msg: unknown) => void } | null;
  installing: unknown;
  addEventListener: (event: string, cb: () => void) => void;
}

function setWindow(value: unknown): void {
  Object.defineProperty(globalThis, 'window', {
    value,
    configurable: true,
    writable: true,
  });
}

function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, 'navigator', {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  _resetRegisterSwCache();
});

afterEach(() => {
  setWindow(realWindow);
  setNavigator(realNavigator);
});

describe('registerServiceWorker — guards', () => {
  test('SSR — returns unsupported when window absent', async () => {
    setWindow(undefined);
    const r = await registerServiceWorker();
    expect(r.status).toBe('unsupported');
    if (r.status !== 'unsupported') throw new Error('unreachable');
    expect(r.reason).toContain('SSR');
  });

  test('returns unsupported when navigator.serviceWorker absent', async () => {
    setWindow({ isSecureContext: true });
    setNavigator({}); // no serviceWorker
    const r = await registerServiceWorker();
    expect(r.status).toBe('unsupported');
    if (r.status !== 'unsupported') throw new Error('unreachable');
    expect(r.reason).toContain('serviceWorker');
  });

  test('returns unsupported when context is insecure', async () => {
    setWindow({ isSecureContext: false });
    setNavigator({ serviceWorker: { register: async () => {} } });
    const r = await registerServiceWorker();
    expect(r.status).toBe('unsupported');
    if (r.status !== 'unsupported') throw new Error('unreachable');
    expect(r.reason).toContain('secure');
  });
});

describe('registerServiceWorker — bare webchat origin', () => {
  test('never registers the service worker the bare host does not serve', async () => {
    setWindow({ isSecureContext: true });
    const registered: string[] = [];
    setNavigator({ serviceWorker: { register: async (path: string) => { registered.push(path); } } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ getAttribute: () => '1' }) } });
    try {
      const r = await registerServiceWorker();
      expect(r.status).toBe('unsupported');
      expect(registered).toEqual([]);
    } finally { delete (globalThis as { document?: unknown }).document; }
  });
});

describe('registerServiceWorker — success paths', () => {
  test('registered with no waiting → updateAvailable=false', async () => {
    setWindow({ isSecureContext: true });
    const fakeReg: FakeSWRegistration = {
      scope: 'https://example.com/app/',
      waiting: null,
      installing: null,
      addEventListener: () => { /* no-op */ },
    };
    setNavigator({
      serviceWorker: {
        register: async (path: string, opts: { scope: string }) => {
          expect(path).toBe('/app/sw.js');
          expect(opts.scope).toBe('/app/');
          return fakeReg;
        },
      },
    });
    const r = await registerServiceWorker();
    expect(r.status).toBe('registered');
    if (r.status !== 'registered') throw new Error('unreachable');
    expect(r.scope).toBe('https://example.com/app/');
    expect(r.updateAvailable).toBe(false);
  });

  test('registered with waiting SW → updateAvailable=true', async () => {
    setWindow({ isSecureContext: true });
    const fakeReg: FakeSWRegistration = {
      scope: '/app/',
      waiting: { postMessage: () => { /* no-op */ } },
      installing: null,
      addEventListener: () => { /* no-op */ },
    };
    setNavigator({
      serviceWorker: { register: async () => fakeReg },
    });
    const r = await registerServiceWorker();
    expect(r.status).toBe('registered');
    if (r.status !== 'registered') throw new Error('unreachable');
    expect(r.updateAvailable).toBe(true);
  });

  test('register throws → status=error with reason', async () => {
    setWindow({ isSecureContext: true });
    setNavigator({
      serviceWorker: {
        register: async () => { throw new Error('boom — invalid scope'); },
      },
    });
    const r = await registerServiceWorker();
    expect(r.status).toBe('error');
    if (r.status !== 'error') throw new Error('unreachable');
    expect(r.reason).toContain('boom');
  });
});

describe('postSkipWaiting', () => {
  test('no-op when no registration cached', () => {
    // Just verify it doesn't throw.
    expect(() => postSkipWaiting()).not.toThrow();
  });

  test('posts {type:SKIP_WAITING} to the waiting SW after register', async () => {
    setWindow({ isSecureContext: true });
    let posted: unknown = null;
    const fakeReg: FakeSWRegistration = {
      scope: '/app/',
      waiting: { postMessage: (msg: unknown) => { posted = msg; } },
      installing: null,
      addEventListener: () => { /* no-op */ },
    };
    setNavigator({
      serviceWorker: { register: async () => fakeReg },
    });
    await registerServiceWorker();
    postSkipWaiting();
    expect(posted).toEqual({ type: 'SKIP_WAITING' });
  });
});

describe('storage the browser refuses is one line in the log (PAGE-SHOWN-WITHOUT-STORAGE)', () => {
  const trouble = { reason: 'UnknownError: Unexpected internal error.', times: 2 };
  /** A page with a worker that answers `answer()` when asked; `push` = the worker speaks, `take` = it takes the page over. */
  async function page(controlled: boolean, answer: () => unknown) {
    const heard = new Map<string, (event: unknown) => void>();
    const worker = { postMessage: (_what: string, [port]: MessagePort[]) => { port!.postMessage(answer()); port!.close(); } };
    const container = {
      controller: controlled ? worker : null, addEventListener: (name: string, listener: (event: unknown) => void) => heard.set(name, listener),
      register: async () => ({ scope: '/app/', waiting: null, installing: null, addEventListener: () => { /* no-op */ } }),
    };
    setWindow({ isSecureContext: true }); setNavigator({ serviceWorker: container });
    const lines = spyOn(console, 'debug').mockImplementation(() => undefined);
    await registerServiceWorker();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();
    return {
      count: () => lines.mock.calls.filter((call) => String(call[0]).includes('pwa.sw.storage-refused')).length, end: () => lines.mockRestore(),
      push: async () => { heard.get('message')!({ data: { type: 'elanous-storage-trouble', trouble } }); await settle(); },
      take: async () => { container.controller = worker; heard.get('controllerchange')!({}); await settle(); },
    };
  }

  test('a refusal before the page asked · once, however often it is told', async () => {
    const seen = await page(true, () => trouble);
    try { expect(seen.count()).toBe(1); await seen.push(); expect(seen.count()).toBe(1); } finally { seen.end(); }
  });
  test('a worker that takes the page over later (first install)', async () => {
    const seen = await page(false, () => trouble);
    try { expect(seen.count()).toBe(0); await seen.take(); expect(seen.count()).toBe(1); } finally { seen.end(); }
  });
  test('a refusal after the page asked', async () => {
    const seen = await page(true, () => null);
    try { expect(seen.count()).toBe(0); await seen.push(); expect(seen.count()).toBe(1); } finally { seen.end(); }
  });
});
