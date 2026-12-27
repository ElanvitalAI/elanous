import { strict as assert } from 'node:assert';
import { act, create } from 'react-test-renderer';
import MemberSignupPage from '../signup/page';
import SetupDonePage from './done/page';
import SetupPage from './page';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonClient } from '@/lib/daemon-client';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';

/** Render the actual pages in a synthetic browser and daemon, not copies of their strings. */
export async function exerciseSignupAndSetup(): Promise<void> {
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const win = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
  const originalFetch = globalThis.fetch;
  const originalLogin = DaemonClient.prototype.getCodexLogin;
  DaemonClient.prototype.getCodexLogin = async () => ({ state: 'idle' });
  const oldAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { search: '', hostname: 'localhost', host: 'localhost', protocol: 'http:' }, addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {} } });
  globalThis.fetch = (async () => Response.json({ available: false })) as unknown as typeof fetch;
  try {
    for (const locale of ['en', 'ko']) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: locale, platform: 'Win32' } });
      let signup!: ReturnType<typeof create>;
      await act(async () => { signup = create(<MemberSignupPage />); await Promise.resolve(); });
      const signupHtml = JSON.stringify(signup.toJSON());
      assert.match(signupHtml, locale === 'ko' ? /가입/u : /sign up|signup/iu);
      if (locale === 'en') assert.doesNotMatch(signupHtml, /[가-힣]/u);
      await act(async () => { signup.unmount(); });
      const firstClient = {
        getLlmProviders: async () => ({ activeProvider: 'auto', providers: [{ provider: 'auto', label: 'Auto', description: 'Automatic', apiKeyLabel: '', flow: 'auto', recommended: true, hasSavedKey: false }] }),
        getChildLlmPreference: async () => ({ providers: [], resolved: { mode: 'pinned', chain: [], budgetGate: { minHeadroomPercent: 15, onShortfall: 'proceed' } } }),
        getAnswerPriority: async () => ({ effective: 'balanced', value: 'balanced', choices: [{ value: 'balanced', label: 'balanced', description: '균형 — claude 12 / codex 6 / gemini 6 turn (default)' }] }),
      } as unknown as Parameters<typeof NexusProvider>[0]['client'];
      let first!: ReturnType<typeof create>;
      await act(async () => { first = create(<AppRouterContext.Provider value={{ push() {} } as never}><NexusProvider client={firstClient}><SetupPage /></NexusProvider></AppRouterContext.Provider>); await Promise.resolve(); });
      const firstHtml = JSON.stringify(first.toJSON());
      assert.match(firstHtml, locale === 'ko' ? /화면 역할/u : /Screen role/u);
      assert.match(firstHtml, locale === 'ko' ? /답변 깊이/u : /Answer depth/u);
      if (locale === 'en') assert.doesNotMatch(firstHtml, /[가-힣]/u);
      await act(async () => { first.unmount(); });
      for (const fastPath of [true, false]) {
        const client = { getLlmProviders: async () => ({ activeProvider: 'example' }), getChatFastPath: async () => ({ enabled: fastPath }), getChannelBots: async () => ({ platforms: [] }), getObsidianSkills: async () => ({ obsidian: { vault: '', exists: false, looksLikeVault: false }, skills: { activeSet: 'custom', dirs: [], presets: [] } }) } as unknown as Parameters<typeof NexusProvider>[0]['client'];
        let setup!: ReturnType<typeof create>;
        await act(async () => { setup = create(<NexusProvider client={client}><SetupDonePage /></NexusProvider>); await Promise.resolve(); });
        const html = JSON.stringify(setup.toJSON());
        assert.match(html, locale === 'ko' ? /곧장 chat 으로/u : /Go straight to chat/u);
        if (locale === 'en') assert.doesNotMatch(html, /[가-힣]/u);
        assert.match(html, new RegExp(`chat.fastPath=${fastPath}`));
        assert.equal(setup.root.findByProps({ 'data-testid': 'setup-done-link-channels' }).props.href, '/settings#channels');
        assert.equal(setup.root.findByProps({ 'data-testid': 'setup-done-chat-link' }).props.href, '/chat');
        const steps = setup.root.findByProps({ 'data-testid': 'setup-next-steps' });
        const bots = steps.findAllByType('button').find(button => button.props['aria-controls'] === 'setup-next-bots')!;
        await act(async () => { bots.props.onClick(); });
        const botsHtml = JSON.stringify(setup.toJSON());
        assert.match(botsHtml, locale === 'ko' ? /봇 연결/u : /Connect bots/u);
        if (locale === 'en') assert.doesNotMatch(botsHtml, /[가-힣]/u);
        await act(async () => { setup.unmount(); });
      }
    }
  } finally {
    if (nav) Object.defineProperty(globalThis, 'navigator', nav); else Reflect.deleteProperty(globalThis, 'navigator');
    if (win) Object.defineProperty(globalThis, 'window', win); else Reflect.deleteProperty(globalThis, 'window');
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage); else Reflect.deleteProperty(globalThis, 'localStorage');
    globalThis.fetch = originalFetch;
    DaemonClient.prototype.getCodexLogin = originalLogin;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
}
