// PWA `/setup/done` Phase 2 — page export + link inventory contract.
//
// Page 렌더 순서와 SETUP_LINKS inventory / Phase 3 anchor sync 를 검증한다.

import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// ⛔ 2026-08-14 — `SETUP_LINKS` 는 `./setup-links` 로 «옮겨졌다»(Next 가 Page 파일의
//   비표준 export 를 거부한다 — 그 파일 머리말이 이유를 적어 뒀다). 이 검사만 옛 자리를
//   가리키고 있어서 `SyntaxError: Export named 'SETUP_LINKS' not found` 로 파일 전체가 죽었다.
import SetupDonePage from './page';
import { SETUP_LINKS } from './setup-links';

describe('SetupDonePage — Phase 2 mount surface', () => {
  test('exports a default component function', () => {
    expect(typeof SetupDonePage).toBe('function');
  });

  test('prerenders without a daemon provider', () => {
    expect(() => renderToStaticMarkup(createElement(SetupDonePage))).not.toThrow();
  });

  test('renders next steps below direct chat and retains the settings links when mounted', async () => {
    const { act, create } = await import('react-test-renderer');
    const { NexusProvider } = await import('@/nexus/hooks/use-nexus-context');
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const client = {
      getLlmProviders: async () => ({ activeProvider: 'test' }),
      getChatFastPath: async () => ({ enabled: true }),
    } as Parameters<typeof NexusProvider>[0]['client'];
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(createElement(NexusProvider, { client, children: createElement(SetupDonePage) }));
    });
    const html = JSON.stringify(tree.toJSON());
    expect(html).toContain('Go straight to chat');
    expect(html).toContain('elanous doctor --fix --yes');
    expect(html).toContain('chat.fastPath=true');
    expect(html).toContain('elanous config set chat.fastPath false');
    expect(html).not.toContain('smart');
    expect(html.indexOf('Fix what can be fixed')).toBeLessThan(html.indexOf('Fast answers to short questions'));
    expect(html.indexOf('Fast answers to short questions')).toBeLessThan(html.indexOf('Current LLM provider'));
    expect(html).toContain('Next setup steps (optional)');
    expect(html).toContain('Set up more if needed');
    expect(tree.root.findByProps({ 'data-testid': 'setup-done-link-channels' }).props.href).toBe('/settings#channels');
    expect(html).not.toContain('Slack');
    expect(html.indexOf('Go straight to chat')).toBeLessThan(html.indexOf('Next setup steps (optional)'));
    expect(html.indexOf('Next setup steps (optional)')).toBeLessThan(html.indexOf('Set up more if needed'));
    for (const anchor of ['channels', 'voice', 'ios', 'providers', 'personas', 'tools', 'advanced']) {
      expect(html).toContain(`setup-done-link-${anchor}`);
    }
    await act(async () => { tree.unmount(); });
  });
});

describe('SETUP_LINKS inventory contract', () => {
  test('channels link stays on settings but describes only the supported bots', () => {
    const channels = SETUP_LINKS.find(link => link.anchor === 'channels');
    expect(channels?.description).toBe('Connect Telegram / Discord bots');
    expect(channels?.description).not.toContain('Slack');
  });
  test('exports 7 link cards', () => {
    expect(SETUP_LINKS.length).toBe(7);
  });

  test('every link has anchor + label + description + primary fields', () => {
    for (const link of SETUP_LINKS) {
      expect(typeof link.anchor).toBe('string');
      expect(link.anchor.length).toBeGreaterThan(0);
      expect(typeof link.label).toBe('string');
      expect(link.label.length).toBeGreaterThan(0);
      expect(typeof link.description).toBe('string');
      expect(link.description.length).toBeGreaterThan(0);
      expect(typeof link.primary).toBe('boolean');
    }
  });

  test('anchor ids are unique', () => {
    const ids = SETUP_LINKS.map((l) => l.anchor);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('anchor ids are kebab-case (lowercase alphanumerics + dash)', () => {
    for (const link of SETUP_LINKS) {
      expect(link.anchor).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });

  test('3 primary + 4 optional split', () => {
    const primaryCount = SETUP_LINKS.filter((l) => l.primary).length;
    const optionalCount = SETUP_LINKS.filter((l) => !l.primary).length;
    expect(primaryCount).toBe(3);
    expect(optionalCount).toBe(4);
  });

  test('personas anchor is in the optional (collapsed) set — per user feedback', () => {
    const personas = SETUP_LINKS.find((l) => l.anchor === 'personas');
    expect(personas).toBeDefined();
    expect(personas?.primary).toBe(false);
  });

  test('expected anchor inventory (Phase 3 가 동일 id 사용해야 함)', () => {
    const anchors = SETUP_LINKS.map((l) => l.anchor).sort();
    expect(anchors).toEqual([
      'advanced',
      'channels',
      'ios',
      'personas',
      'providers',
      'tools',
      'voice',
    ]);
  });
});

test.each(['en', 'ko'])('done page localizes settings links without changing their destinations (%s)', async (locale) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: locale, platform: 'Win32' } });
  const { act, create } = await import('react-test-renderer');
  const { NexusProvider } = await import('@/nexus/hooks/use-nexus-context');
  const client = { getLlmProviders: async () => ({ activeProvider: 'test' }), getChatFastPath: async () => ({ enabled: false }) } as Parameters<typeof NexusProvider>[0]['client'];
  let tree!: ReturnType<typeof create>;
  try {
    await act(async () => { tree = create(createElement(NexusProvider, { client, children: createElement(SetupDonePage) })); });
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain(locale === 'ko' ? '곧장 chat 으로' : 'Go straight to chat');
    expect(text).toContain(locale === 'ko' ? 'Telegram / Discord 봇 연결' : 'Connect Telegram / Discord bots');
    expect(tree.root.findByProps({ 'data-testid': 'setup-done-link-channels' }).props.href).toBe('/settings#channels');
  } finally {
    if (tree) await act(async () => { tree.unmount(); });
    if (previous) Object.defineProperty(globalThis, 'navigator', previous); else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
