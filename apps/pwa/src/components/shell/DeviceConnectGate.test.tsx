import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DeviceConnectGate, passesGate } from './DeviceConnectGate';
import { PROBE_TIMEOUT_MS, probeDeviceAuth, type DeviceAuth } from '@/lib/device-auth';
import { phoneLinkCode } from '@/lib/device-connect';
import { authRequiredNow, connectAsked, onAuthRequired, reportAuthRequired, resetAuthRequiredForTests } from '@/lib/auth-required';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReactTestRenderer | undefined;
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let hash = '';
beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  // `location` stays a live getter (Object.assign would copy today's value): a test sets `hash` before mounting.
  const fakeWindow = Object.assign(new EventTarget(), { localStorage, history: { replaceState: () => { hash = ''; } } });
  Object.defineProperty(fakeWindow, 'location', { get: () => ({ hash, search: '', pathname: '/app/', hostname: 'nexus.test', origin: 'http://nexus.test' }) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  hash = '';
  resetAuthRequiredForTests();
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete (globalThis as { window?: unknown }).window;
  if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage); else delete (globalThis as { localStorage?: unknown }).localStorage;
});

/** Mount the gate over a child that records whether it ever mounted (a mounted screen sends its own requests). */
async function mount(answers: DeviceAuth[], pathname = '/chat', reprobeGapMs = 0) {
  const mounted: string[] = [];
  const probes: string[] = [];
  const tokens: string[] = [];
  const probe = (async (config?: { token: string }) => { probes.push(config?.token ?? ''); return answers.shift() ?? 'unconnected'; }) as typeof probeDeviceAuth;
  function Screen() { mounted.push('screen'); return createElement('p', { 'data-screen': '' }, 'chat'); }
  function Host() {
    const [token, setToken] = useState('');
    const daemon = { client: {} as never, config: { baseUrl: '', token, provider: '' }, sessionId: '',
      setSessionId: () => {}, setConfig: (next: { token?: string }) => {
        if (next.token !== undefined) { tokens.push(next.token); localStorage.setItem('elanous.daemon.token', next.token); setToken(next.token); }
      } };
    return createElement(DaemonContext.Provider, { value: daemon as never },
      createElement(DeviceConnectGate, { probe, reprobeGapMs, children: createElement(Screen) }));
  }
  await act(async () => { tree = create(createElement(PathnameContext.Provider, { value: pathname }, createElement(Host))); });
  await act(async () => {});
  return { mounted, probes, tokens, root: () => tree!.root };
}

describe('WEB-FIRST-CONNECT-ONBOARDING · probe', () => {
  const answer = (status: number | Error) => ({ fetchResponse: async () => {
    if (status instanceof Error) throw status;
    return new Response('{}', { status });
  } });
  test('no answer within the limit = unreachable (the app mounts instead of a blank screen)', async () => {
    const hanging = { fetchResponse: () => new Promise<Response>(() => {}) };
    const started = Date.now();
    expect(await probeDeviceAuth({ baseUrl: '', token: '', provider: '' }, hanging, 30)).toBe('unreachable');
    expect(Date.now() - started).toBeLessThan(PROBE_TIMEOUT_MS);
  });

  test('401 = unconnected · 2xx = connected · 5xx or network failure = unreachable (not an auth answer)', async () => {
    const config = { baseUrl: '', token: '', provider: '' };
    expect(await probeDeviceAuth(config, answer(401))).toBe('unconnected');
    expect(await probeDeviceAuth(config, answer(200))).toBe('connected');
    expect(await probeDeviceAuth(config, answer(503))).toBe('unreachable');
    expect(await probeDeviceAuth(config, answer(new TypeError('offline')))).toBe('unreachable');
  });
  test('the connect link (#t=els_…) and /setup pass the gate; other routes do not', () => {
    expect(passesGate('/live-run', '#t=els_abc')).toBe(true);
    expect(passesGate('/setup/done', '')).toBe(true);
    expect(passesGate('/chat', '')).toBe(false);
    expect(passesGate('/chat', '#t=not-a-setup-token')).toBe(false);
  });
});

describe('WEB-FIRST-CONNECT-ONBOARDING · gate', () => {
  test('no token: one connect screen and the screens never mount (no other request)', async () => {
    const ui = await mount(['unconnected']);
    expect(ui.mounted).toEqual([]);
    const screen = ui.root().findByProps({ 'data-elanous-connect-gate': 'unconnected' });
    expect(JSON.stringify(screen.findAllByType('h1').map((node) => node.children))).toContain('This device is not connected yet.');
    expect(JSON.stringify(tree!.toJSON())).not.toMatch(/token|nexus|session|eln /i);
  });

  test('connected: the screens mount once the answer arrives', async () => {
    const ui = await mount(['connected']);
    expect(ui.mounted).toContain('screen');
    expect(ui.root().findAllByProps({ 'data-elanous-connect-gate': 'unconnected' })).toHaveLength(0);
  });

  test('a pasted key is saved and probed again; a refused one says so; an accepted one opens the app', async () => {
    const ui = await mount(['unconnected', 'unconnected', 'connected']);
    const paste = async (value: string) => {
      await act(async () => ui.root().findByType('input').props.onChange({ target: { value } }));
      await act(async () => ui.root().findByType('form').props.onSubmit({ preventDefault() {} }));
      await act(async () => {});
    };
    await paste('wrong');
    expect(ui.tokens).toEqual(['wrong']);
    expect(JSON.stringify(tree!.toJSON())).toContain('That link did not work');
    expect(ui.mounted).toEqual([]);
    await paste('right');
    expect(ui.tokens).toEqual(['wrong', 'right']);
    expect(ui.mounted).toContain('screen');
  });

  test('token expired mid-session: a later 401 asks again, and the device refusal brings the connect screen', async () => {
    const ui = await mount(['connected', 'unconnected']);
    expect(ui.mounted).toContain('screen');
    expect(authRequiredNow()).toBe(false);
    await act(async () => { reportAuthRequired('/v1/sessions/store'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(ui.probes).toHaveLength(2);
    expect(ui.root().findAllByProps({ 'data-elanous-connect-gate': 'unconnected' })).toHaveLength(1);
    expect(ui.root().findAllByProps({ 'data-screen': '' })).toHaveLength(0);
    expect(ui.root().findByType('h1').children).toEqual(['This device was disconnected.']);
  });

  test('another API\'s 401 while the device is still connected keeps the app (that screen shows its own error)', async () => {
    const ui = await mount(['connected', 'connected']);
    const before = ui.mounted.length;
    let told = 0; const off = onAuthRequired(() => { told += 1; });
    await act(async () => { reportAuthRequired('/v1/members/home'); });
    // A connected person is not told to go to the computer and connect.
    expect([told, connectAsked()]).toEqual([0, false]); off();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(ui.probes).toHaveLength(2);
    expect(ui.root().findAllByProps({ 'data-elanous-connect-gate': 'unconnected' })).toHaveLength(0);
    expect(ui.root().findAllByProps({ 'data-screen': '' })).toHaveLength(1);
    // Still the same mounted screen: it was never taken down while the device question was asked again.
    expect(ui.mounted).toHaveLength(before);
    // A fresh «connected» answer re-arms the notice, so a real expiry later is caught again.
    expect(authRequiredNow()).toBe(false);
  });

  test('#38209 REVIEW-1 ①: a 401 whose re-check is «unreachable» re-arms the notice, so the next 401 asks again and a refusal still shows the connect screen', async () => {
    const ui = await mount(['connected', 'unreachable', 'unconnected']);
    await act(async () => { reportAuthRequired('/v1/sessions/store'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(ui.probes).toHaveLength(2);
    // Re-armed: the one-shot notice is open again (it used to stay set and swallow every later 401).
    expect(authRequiredNow()).toBe(false);
    expect(ui.root().findAllByProps({ 'data-screen': '' })).toHaveLength(1);
    await act(async () => { reportAuthRequired('/v1/sessions/store'); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(ui.probes).toHaveLength(3);
    expect(ui.root().findAllByProps({ 'data-elanous-connect-gate': 'unconnected' })).toHaveLength(1);
  });

  test('unreachable Nexus is not an auth answer: the screens mount and keep their own retry', async () => {
    const ui = await mount(['unreachable']);
    expect(ui.mounted).toContain('screen');
  });

  // PAGE-NEVER-STAYS-WHITE: the frame came up, the first screen's own file was lost, and the page stayed empty (12-25, 2 of ~430 cut entries).
  test('the page counts as started only when a screen is really shown, not while its file is still missing', async () => {
    const root = { dataset: {} as Record<string, string> }, before = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } });
    try {
      let arrive = () => {}; let here = false; const file = new Promise<void>((done) => { arrive = () => { here = true; done(); }; });
      const Late = () => { if (!here) throw file; return createElement('p', { 'data-screen': '' }, 'chat'); };
      let answer = (_: DeviceAuth) => {}; const probe = (() => new Promise<DeviceAuth>((done) => { answer = done; })) as typeof probeDeviceAuth;
      const daemon = { client: {}, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId: () => {}, setConfig: () => {} };
      await act(async () => { tree = create(createElement(PathnameContext.Provider, { value: '/' }, createElement(DaemonContext.Provider, { value: daemon as never },
        createElement(DeviceConnectGate, { probe, children: createElement(Late) })))); });
      expect(root.dataset.elanousStarted).toBeUndefined();
      await act(async () => { answer('unreachable'); });
      expect(root.dataset.elanousStarted).toBeUndefined();
      await act(async () => { arrive(); });
      expect(tree!.root.findAllByProps({ 'data-screen': '' })).not.toHaveLength(0);
      expect(root.dataset.elanousStarted).toBe('1');
    } finally { if (before) Object.defineProperty(globalThis, 'document', before); else delete (globalThis as { document?: unknown }).document; }
  });

  test('the one-time connect link passes even before the answer', async () => {
    hash = '#t=els_link';
    const ui = await mount(['unconnected'], '/live-run');
    expect(ui.mounted).toContain('screen');
  });

  const claimed = (key: string | null, error = 'code-over', status = 410) => {
    const asked: Array<{ url: string; body: { code: string; device: string } }> = [], real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => { asked.push({ url, body: JSON.parse(String(init.body)) }); return key ? Response.json({ token: key }) : Response.json({ error }, { status }); }) as never;
    return { asked, end: () => { globalThis.fetch = real; } };
  };
  const said = 'host=nexus.test&port=1&code=elc_a-b_c';

  test('a phone link opened in this browser is changed for its own key once, and leaves the address', async () => {
    hash = `#connect=${said}`;
    const server = claimed('elp_new');
    try {
      const ui = await mount(['unconnected', 'connected'], '/');
      await act(async () => {});
      expect(server.asked.map((ask) => [ask.url, ask.body.code])).toEqual([['http://nexus.test/v1/phone/claim', 'elc_a-b_c']]);
      expect(ui.tokens).toEqual(['elp_new']);
      expect(ui.mounted).toContain('screen');
      expect(hash).toBe('');
    } finally { server.end(); }
  });
  test('a connected device keeps its key and leaves the code unused; a code that is over says so', async () => {
    hash = `#connect=${said}`;
    const server = claimed(null);
    try {
      await mount(['connected'], '/');
      expect(server.asked).toEqual([]);
      await act(async () => tree!.unmount());
      hash = `#connect=${said}`;
      const ui = await mount(['unconnected'], '/');
      await act(async () => {});
      expect(ui.tokens).toEqual([]);
      expect(JSON.stringify(tree!.toJSON())).toContain('That link did not work');
    } finally { server.end(); }
  });
  test('a computer that was busy says so, and the same link works at the next press', async () => {
    hash = `#connect=${said}`;
    let server = claimed(null, 'busy', 503);
    try {
      const ui = await mount(['unconnected', 'unconnected', 'connected'], '/');
      await act(async () => {});
      const shown = JSON.stringify(tree!.toJSON());
      expect(shown).toContain('The computer was busy for a moment'); expect(shown).not.toContain('That link did not work');
      server.end(); server = claimed('elp_new');
      await act(async () => { ui.root().findAllByType('button').find((one) => one.children.includes('Look again'))!.props.onClick(); });
      await act(async () => {});
      expect(server.asked.map((ask) => ask.body.code)).toEqual(['elc_a-b_c']);
      expect(ui.tokens).toEqual(['elp_new']);
    } finally { server.end(); }
  });
  test('a device that is not on the list of a headquarters: that is said with what to do, not that the link was bad', async () => {
    hash = `#connect=${said}`;
    const server = claimed(null, 'device-not-approved', 403);
    try {
      const ui = await mount(['unconnected', 'unconnected'], '/');
      await act(async () => {});
      expect(ui.root().findByType('h1').children).toEqual(['This device is not registered with this headquarters yet.']);
      const shown = JSON.stringify(tree!.toJSON());
      expect(shown).toContain('Ask the person who looks after the headquarters');
      expect(shown).not.toContain('That link did not work');
      expect(shown).not.toContain('is not connected yet');
    } finally { server.end(); }
  });
  test('a kept key that is refused at the start = disconnected, not «never connected»', async () => {
    localStorage.setItem('elanous.daemon.token', 'elp_old');
    const ui = await mount(['unconnected']);
    expect(ui.root().findByType('h1').children).toEqual(['This device was disconnected.']);
  });
  test('only a link of this very computer counts', () => {
    expect(phoneLinkCode(`elanous://connect?${said}`, 'nexus.test')).toBe('elc_a-b_c');
    expect(phoneLinkCode(`https://nexus.test/phone/open#${said}`, 'nexus.test')).toBe('elc_a-b_c');
    for (const other of [`elanous://connect?${said}`.replace('nexus', 'other'), `https://nexus.test/else#${said}`, 'elc_a-b_c', '#connect=host=nexus.test&code=els_x']) expect(phoneLinkCode(other, 'nexus.test')).toBeNull();
  });
});
