// EN-SCREENS-SIGNUP · EN-SCREENS-SETUP — the real pages, drawn on an English and on a Korean screen.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { SETUP_KO } from '@/lib/words/setup';
import { SIGNUP_KO } from '@/lib/words/signup';
import type { NexusClient } from '@/nexus/client';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import MemberSignupPage from '../signup/page';
import SignupCompletePage from '../signup/complete/page';
import SetupDonePage from './done/page';
import SetupLayout from './layout';
import SetupPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NAMES = ['window', 'document', 'navigator', 'localStorage', 'fetch'] as const;
const own = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const login = DaemonClient.prototype.getCodexLogin;
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
let tree: ReactTestRenderer | undefined, screen: EventTarget;

beforeEach(() => {
  screen = new EventTarget();
  put('window', Object.assign(screen, {
    location: { hostname: 'localhost', host: 'localhost', protocol: 'http:', search: '', href: 'http://localhost/', assign: () => {} },
    setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout, requestAnimationFrame: () => 0, dispatchEvent: screen.dispatchEvent.bind(screen),
  }));
  put('document', { getElementById: () => null, addEventListener: () => {}, removeEventListener: () => {} });
  put('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  put('fetch', async () => Response.json({ member: { eventCode: null } }));
  DaemonClient.prototype.getCodexLogin = async () => ({ state: 'idle' });
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
  for (const [name, was] of own) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  DaemonClient.prototype.getCodexLogin = login;
});

const headroom = 15;
const client = {
  getLlmProviders: async () => ({ activeProvider: 'auto', providers: [
    { provider: 'openai', label: 'OpenAI', description: 'API key', apiKeyLabel: 'key', flow: 'apiKey', recommended: true, hasSavedKey: true },
    { provider: 'openai-codex', label: 'OpenAI Codex', description: 'Subscription', apiKeyLabel: '', flow: 'codex', recommended: false, hasSavedKey: false },
  ] }),
  getChildLlmPreference: async () => ({ providers: [], resolved: { mode: 'auto', chain: [{ provider: 'grok' }], budgetGate: { minHeadroomPercent: headroom, onShortfall: 'proceed' } } }),
  getAnswerPriority: async () => ({ value: 'cost', effective: 'cost', choices: [{ value: 'cost', label: '비용', description: '비용 최소' }] }),
  getChatFastPath: async () => ({ enabled: true }),
} as unknown as NexusClient;
const daemon = { config: { baseUrl: 'https://api.example.test', token: '', provider: '' }, client: {}, sessionId: '', setConfig: () => {}, setSessionId: () => {} } as never;
const page = (inside: ReactElement) => (
  <AppRouterContext.Provider value={{ push: () => {} } as never}>
    <DaemonContext.Provider value={daemon}><NexusProvider client={client}>{inside}</NexusProvider></DaemonContext.Provider>
  </AppRouterContext.Provider>
);

for (const [name, inside, english, korean] of [
  ['sign-up', <MemberSignupPage key="a" />, 'I agree to the privacy policy and terms of service.', '개인정보 처리와 이용약관에 동의합니다.'],
  ['after sign-up', <SignupCompletePage key="b" />, 'Signup complete', '가입'],
  ['first setup', <SetupLayout key="c"><SetupPage /></SetupLayout>, 'Connect AI', 'AI 연결'],
  ['setup done', <SetupDonePage key="d" />, 'Go straight to chat', '바로 대화하기'],
] as const) test(`${name}: English, and Korean as soon as the screen turns Korean`, async () => {
  put('navigator', { language: 'en-US', userAgent: '' });
  await act(async () => { tree = create(page(inside)); });
  const shown = () => JSON.stringify(tree!.toJSON());
  expect(shown()).toContain(english);
  expect(shown()).not.toMatch(/[가-힣]/u);
  put('navigator', { language: 'ko-KR', userAgent: '' });
  await act(async () => { screen.dispatchEvent(new Event('languagechange')); });
  expect(shown()).toContain(korean);
  expect(shown()).not.toContain(english);
  // Not one sentence of the page stays English: the newsletter lines, the consents, the notes.
  expect(Object.keys({ ...SIGNUP_KO, ...SETUP_KO }).filter((line) => line.length > 12 && !line.includes('{') && shown().includes(JSON.stringify(line).slice(1, -1)))).toEqual([]);
});
