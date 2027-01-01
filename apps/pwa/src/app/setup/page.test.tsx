import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { DaemonClient, type CodexLoginStatus } from '@/lib/daemon-client';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { LlmProvidersResponse, NexusClient } from '@/nexus/client';
import SetupPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const initialLoginGet = async (): Promise<CodexLoginStatus> => ({ state: 'idle' });
const originalLoginGet = DaemonClient.prototype.getCodexLogin;
const originalLoginStart = DaemonClient.prototype.startCodexLogin;
const originalLoginComplete = DaemonClient.prototype.completeCodexLogin;
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
  DaemonClient.prototype.getCodexLogin = initialLoginGet;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
});

afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount(); });
  tree = undefined;
  navigated.length = 0;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as { window?: Window }).window;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else delete (globalThis as { document?: Document }).document;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else delete (globalThis as { navigator?: Navigator }).navigator;
  DaemonClient.prototype.getCodexLogin = originalLoginGet;
  DaemonClient.prototype.startCodexLogin = originalLoginStart;
  DaemonClient.prototype.completeCodexLogin = originalLoginComplete;
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

const snapshot: LlmProvidersResponse = {
  activeProvider: 'auto',
  providers: [
    { provider: 'openai', label: 'OpenAI', description: 'API key', apiKeyLabel: 'key', flow: 'apiKey', recommended: true, hasSavedKey: false },
    { provider: 'openai-codex', label: 'OpenAI Codex', description: 'Subscription sign-in', apiKeyLabel: '', flow: 'codex', recommended: false, hasSavedKey: false },
  ],
};

const navigated: string[] = [];
function mount(getLlmProviders: () => Promise<LlmProvidersResponse>) {
  const client = {
    getLlmProviders,
    getChildLlmPreference: async () => ({ providers: [], resolved: { mode: 'pinned', chain: [], budgetGate: { minHeadroomPercent: 15, onShortfall: 'proceed' } } }),
  } as unknown as NexusClient;
  return create(
    <AppRouterContext.Provider value={{ push: (path: string) => { navigated.push(path); } } as never}>
      <NexusProvider client={client}><SetupPage /></NexusProvider>
    </AppRouterContext.Provider>,
  );
}

function setupBrowser(hostname: string, blockPopup = false, search = '') {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  const intervals = new Map<number, () => void>();
  const tabs: Array<{ location: { href: string }; close: () => void }> = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { hostname, protocol: 'http:', host: hostname, search }, addEventListener: () => {}, removeEventListener: () => {},
      setInterval: (callback: () => void, ms: number) => { if (ms === 2000) intervals.set(1, callback); return ms; },
      clearInterval: (id: number) => { if (id === 1) intervals.delete(1); },
      open: () => { if (blockPopup) return null; const tab = { location: { href: '' }, close: () => {} }; tabs.push(tab); return tab; },
      requestAnimationFrame: () => 0,
    },
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: () => null } });
  return { intervals, tabs };
}

async function selectCodex() {
  await act(async () => { tree = mount(async () => snapshot); });
  return tree!.root.findAllByType('button').find(node => node.props.children === 'Sign in with ChatGPT')!;
}

test('loopback opens the returned browser URL in a new tab, then polls ok to the next step', async () => {
  const { intervals, tabs } = setupBrowser('localhost');
  const modes: string[] = [];
  let state: CodexLoginStatus = { state: 'idle' };
  DaemonClient.prototype.getCodexLogin = async () => state;
  DaemonClient.prototype.startCodexLogin = async (mode) => {
    modes.push(mode);
    state = { state: 'pending', mode, authorizeUrl: 'https://auth.openai.com/oauth/authorize?state=public' };
    return state;
  };
  const login = await selectCodex();
  expect(JSON.stringify(tree!.toJSON())).not.toContain('터미널');
  await act(async () => { await login.props.onClick(); });
  expect(modes).toEqual(['browser']);
  expect(tabs[0]?.location.href).toContain('https://auth.openai.com/oauth/authorize');
  expect(JSON.stringify(tree!.toJSON())).toContain('This screen will advance when sign-in is complete');
  state = { state: 'ok', mode: 'browser' };
  await act(async () => { await intervals.get(1)!(); });
  expect(navigated).toContain('/setup/done');
});

test('remote setup marker uses device login through a localhost SSH tunnel', async () => {
  const { tabs } = setupBrowser('localhost', false, '?remote=1');
  const modes: string[] = [];
  DaemonClient.prototype.startCodexLogin = async mode => {
    modes.push(mode);
    return { state: 'pending', mode, userCode: 'REMOTE-1234', verificationUrl: 'https://auth.openai.com/codex/device' };
  };
  const login = await selectCodex();
  await act(async () => { await login.props.onClick(); });
  expect(modes).toEqual(['device']);
  expect(tabs).toHaveLength(0);
  expect(tree!.root.findByProps({ 'data-testid': 'codex-user-code' }).props.children).toBe('REMOTE-1234');
});

test('blocked popup exposes the pending authorization URL as a clickable recovery link without a futile mode switch', async () => {
  const { intervals, tabs } = setupBrowser('localhost', true);
  const modes: string[] = [];
  let state: CodexLoginStatus = { state: 'idle' };
  const url = 'https://auth.openai.com/oauth/authorize?state=public';
  DaemonClient.prototype.getCodexLogin = async () => state;
  DaemonClient.prototype.startCodexLogin = async (mode) => {
    modes.push(mode);
    state = { state: 'pending', mode, authorizeUrl: url };
    return state;
  };
  const login = await selectCodex();
  await act(async () => { await login.props.onClick(); });
  expect(modes).toEqual(['browser']);
  expect(tabs).toHaveLength(0);
  expect(tree!.root.findByType('a').props.href).toBe(url);
  expect(tree!.root.findByType('a').props.target).toBe('_blank');
  expect(JSON.stringify(tree!.toJSON())).toContain('The new tab was blocked');
  // Recovery while the browser login is pending: switch to the device code (no waiting for the 5-minute timeout).
  expect(tree!.root.findAllByType('button').some(node => node.props.children === 'Switch to device code')).toBe(true);
  expect(tree!.root.findAllByType('button').some(node => String(node.props.children).includes('Another way'))).toBe(false);
  await act(async () => { await intervals.get(1)!(); });
  expect(tree!.root.findByType('a').props.href).toBe(url);
  expect(modes).toEqual(['browser']);
});

test('returning to setup restores the browser login URL without starting a second attempt', async () => {
  setupBrowser('localhost');
  const url = 'https://auth.openai.com/oauth/authorize?state=public';
  DaemonClient.prototype.getCodexLogin = async () => ({ state: 'pending', mode: 'browser', authorizeUrl: url });
  DaemonClient.prototype.startCodexLogin = async () => { throw new Error('unexpected second attempt'); };
  await act(async () => { tree = mount(async () => snapshot); });
  expect(tree!.root.findByType('a').props.href).toBe(url);
  expect(tree!.root.findAllByType('button').some(node => String(node.props.children).includes('Another way'))).toBe(false);
});

test('returning to setup resumes an in-progress daemon login and advances on completion', async () => {
  const { intervals } = setupBrowser('phone.tailnet.test');
  let state: CodexLoginStatus = { state: 'pending', mode: 'device', userCode: 'RESUME-1234', verificationUrl: 'https://auth.openai.com/codex/device' };
  DaemonClient.prototype.getCodexLogin = async () => state;
  await act(async () => { tree = mount(async () => snapshot); });
  expect(tree!.root.findByProps({ 'data-testid': 'codex-user-code' }).props.children).toBe('RESUME-1234');
  state = { state: 'ok', mode: 'device' };
  await act(async () => { intervals.get(1)!(); });
  expect(navigated).toContain('/setup/done');
});

test('remote HTTP device without Clipboard API shows manual-copy guidance and offers retry plus alternate login on failure', async () => {
  const { intervals, tabs } = setupBrowser('phone.tailnet.test');
  const modes: string[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  let state: CodexLoginStatus = { state: 'idle' };
  DaemonClient.prototype.getCodexLogin = async () => state;
  DaemonClient.prototype.startCodexLogin = async (mode) => {
    modes.push(mode);
    state = mode === 'device'
      ? { state: 'pending', mode, userCode: 'ABCD-EFGH', verificationUrl: 'https://auth.openai.com/codex/device' }
      : { state: 'pending', mode, authorizeUrl: 'https://auth.openai.com/oauth/authorize?state=public' };
    return state;
  };
  const login = await selectCodex();
  await act(async () => { await login.props.onClick(); });
  expect(modes).toEqual(['device']);
  expect(tabs).toHaveLength(0);
  expect(tree!.root.findByProps({ 'data-testid': 'codex-user-code' }).props.children).toBe('ABCD-EFGH');
  expect(tree!.root.findByType('a').props.href).toBe('https://auth.openai.com/codex/device');
  await act(async () => { await tree!.root.findAllByType('button').find(node => node.props.children === 'Copy')!.props.onClick(); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Select and copy the code above.');
  state = { state: 'error', mode: 'device', error: 'timeout' };
  await act(async () => { await intervals.get(1)!(); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Sign-in did not finish within 5 minutes');
  // Remote device: the browser login's callback would land on this phone's own localhost, so no browser alternative.
  expect(tree!.root.findAllByType('button').some(node => String(node.props.children).includes('Another way'))).toBe(false);
  await act(async () => { await tree!.root.findAllByType('button').find(node => node.props.children === 'Try again')!.props.onClick(); });
  expect(modes).toEqual(['device', 'device']);
  expect(tabs).toHaveLength(0);
});

test('device code copies with Clipboard API and offers manual copy when clipboard rejects', async () => {
  setupBrowser('phone.tailnet.test');
  const copied: string[] = [];
  let rejectCopy = false;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text: string) => {
      if (rejectCopy) throw new Error('permission denied');
      copied.push(text);
    } } },
  });
  DaemonClient.prototype.getCodexLogin = async () => ({ state: 'pending', mode: 'device', userCode: 'COPY-1234', verificationUrl: 'https://auth.openai.com/codex/device' });
  await act(async () => { tree = mount(async () => snapshot); });
  const copy = tree!.root.findAllByType('button').find(node => node.props.children === 'Copy')!;
  await act(async () => { await copy.props.onClick(); });
  expect(copied).toEqual(['COPY-1234']);
  expect(JSON.stringify(tree!.toJSON())).toContain('Code copied.');
  rejectCopy = true;
  await act(async () => { await copy.props.onClick(); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Select and copy the code above.');
});

test('loading reserves three provider cards and updates elapsed seconds every second', async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const clock = spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(1000);
  const callbacks = new Map<number, () => void>();
  let nextId = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { protocol: 'http:', host: 'localhost', hostname: 'localhost' }, addEventListener: () => {}, removeEventListener: () => {}, setInterval: (fn: () => void, delay: number) => { if (delay === 1000) callbacks.set(++nextId, fn); return delay === 1000 ? nextId : 2000; }, clearInterval: (id: number) => { callbacks.delete(id); } },
  });
  try {
    await act(async () => { tree = mount(() => new Promise(() => {})); });
    const status = tree!.root.findByProps({ role: 'status' });
    expect(status.findAllByProps({ className: 'h-24 animate-pulse rounded border border-border bg-card p-3' })).toHaveLength(3);
    expect(String(status.findByType('p').props.children)).toContain('Finding the AIs you can use · 0s');
    expect(callbacks.size).toBe(1);
    await act(async () => { callbacks.values().next().value!(); });
    expect(String(status.findByType('p').props.children)).toContain('Finding the AIs you can use · 1s');
    await act(async () => { tree!.unmount(); });
    tree = undefined;
    expect(callbacks.size).toBe(0);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    clock.mockRestore();
  }
});

test('the ChatGPT sign-in is one press away, the list holds only keys, and everything else stays folded', async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'http:', host: 'localhost', hostname: 'localhost' }, addEventListener: () => {}, removeEventListener: () => {}, setInterval, clearInterval, requestAnimationFrame: () => 0 } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: () => null } });
  await act(async () => { tree = mount(async () => snapshot); });
  expect(tree!.root.findByProps({ 'data-testid': 'setup-chatgpt' }).findAllByType('button').some((button) => button.props.children === 'Sign in with ChatGPT')).toBe(true);
  expect(tree!.root.findAllByProps({ 'data-testid': 'provider-card-openai-codex' })).toHaveLength(0);
  expect(JSON.stringify(tree!.toJSON())).not.toMatch(/_API_KEY|OAuth|wizard/u);
  await act(async () => { tree!.root.findByProps({ 'data-testid': 'provider-card-openai' }).props.onClick(); });
  expect(tree!.root.findByProps({ 'data-testid': 'provider-card-openai' }).props['aria-pressed']).toBe(true);
  const advanced = tree!.root.findAllByType('details').find((node) => node.findAllByType('summary').some((summary) => summary.props.children === 'More choices (you can skip these)'))!;
  expect(advanced.props.open).toBeUndefined();
  expect(advanced.findAll((node) => node.type === 'section' && node.props['data-testid'] === 'child-llm-preference-card')).toHaveLength(0);
});

test('SSH setup offers masked browser paste-back and advances after Nexus saves the credential', async () => {
  const { intervals, tabs } = setupBrowser('localhost', false, '?remote=1');
  const authorizeUrl = 'https://auth.openai.com/oauth/authorize?state=fixture';
  let state: CodexLoginStatus = { state: 'idle' };
  DaemonClient.prototype.getCodexLogin = async () => state;
  DaemonClient.prototype.startCodexLogin = async mode => {
    expect(mode).toBe('paste');
    return state = { state: 'pending', mode, authorizeUrl };
  };
  const callbackUrl = 'http://localhost:1455/auth/callback?code=fixture&state=fixture';
  DaemonClient.prototype.completeCodexLogin = async value => {
    expect(value).toBe(callbackUrl);
    return state = { state: 'ok', mode: 'paste' };
  };
  await selectCodex();
  const alternate = tree!.root.findAllByType('button').find(node => node.props.children === 'Paste address after browser sign-in')!;
  await act(async () => { await alternate.props.onClick(); });
  expect(tabs[0]?.location.href).toBe(authorizeUrl);
  const input = tree!.root.findAllByType('input').find(node => node.props.type === 'password')!;
  await act(async () => { input.props.onChange({ target: { value: callbackUrl } }); });
  await act(async () => { await tree!.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
  expect(input.props.value).toBe('');
  await act(async () => { await intervals.get(1)!(); });
  expect(navigated).toContain('/setup/done');
});

test.each(['en', 'ko'])('provider selection and timeout follow the screen language (%s)', async (locale) => {
  setupBrowser('localhost');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: locale, platform: 'Win32' } });
  DaemonClient.prototype.getCodexLogin = async () => ({ state: 'error', error: 'timeout' });
  await act(async () => { tree = mount(async () => snapshot); });
  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain(locale === 'ko' ? '5분 안에 로그인이 끝나지 않았습니다' : 'Sign-in did not finish within 5 minutes');
  expect(text).toContain(locale === 'ko' ? 'API 키로 연결하기' : 'Connect with an API key');
});
