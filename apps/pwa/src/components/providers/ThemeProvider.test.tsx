import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { restoreModuleMocksAfterAll } from '@/lib/testing/restore-module-mocks';
import { createReactHookHarness } from '@/lib/testing/react-hook-harness';
import type { ThemeName } from './ThemeProvider';
import type { NexusClient, PutSwitchResult, SwitchWire } from '@/nexus/client';

const require = createRequire(import.meta.url);
const harness = createReactHookHarness(require('react'));

let client: Pick<NexusClient, 'getSwitch' | 'putSwitch'> | null = null;

function themeSwitch(value: string): SwitchWire {
  return {
    id: 'dashboard.theme.active',
    scope: 'global',
    kind: 'enum',
    label: 'Theme',
    description: 'Shared dashboard theme',
    default: 'catppuccin-mocha',
    hotApplicable: true,
    value,
  };
}

function hotSwitchWrite(switchId = 'dashboard.theme.active'): PutSwitchResult {
  return { outcome: 'hot', switchId };
}

// R-TST23 — 아래 mock.module 은 프로세스 전역이다. 원본을 잡아 두고 파일 끝에 되돌린다(`@/lib/testing/restore-module-mocks`).
await restoreModuleMocksAfterAll([
  '@/nexus/hooks/use-nexus-context',
  '@/lib/debug',
], (specifier) => import(specifier));

mock.module('@/nexus/hooks/use-nexus-context', () => ({
  useOptionalNexusClient: () => client,
}));
mock.module('@/lib/debug', () => ({ debugLog: () => {} }));

const storage = new Map<string, string>();
const priorWindow = (globalThis as { window?: unknown }).window;
const priorDocument = (globalThis as { document?: unknown }).document;
const priorLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
const documentElement = { dataset: {} as Record<string, string> };
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
};

(globalThis as { window?: unknown }).window = { localStorage };
(globalThis as { localStorage?: unknown }).localStorage = localStorage;
(globalThis as { document?: unknown }).document = { documentElement, dispatchEvent: () => true };

afterAll(() => {
  harness.unmount();
  if (priorWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = priorWindow;
  if (priorDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = priorDocument;
  if (priorLocalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
  else (globalThis as { localStorage?: unknown }).localStorage = priorLocalStorage;
});

beforeEach(() => {
  harness.unmount();
  storage.clear();
  documentElement.dataset = {};
  client = null;
});

async function renderThemeProvider(settle = true, scope?: { kind: 'user' | 'project' | 'organization'; id: string }) {
  const { ThemeProvider } = await import('./ThemeProvider');
  harness.render(() => ThemeProvider({ children: null, scope }));
  if (settle) await harness.settle();
  return harness.find((element) => 'value' in element.props && 'themes' in (element.props.value as Record<string, unknown>)).props.value as {
    theme: string;
    setTheme: (theme: ThemeName) => void;
  };
}

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve: resolve! };
}

describe('ThemeProvider daemon theme switch', () => {
  test('boot paint distinguishes legacy mocha from an explicit selection', () => {
    const layout = readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
    const script = /const THEME_BOOT_SCRIPT = `([^`]*)`/.exec(layout)?.[1];
    expect(script).toBeDefined();
    storage.set('elanous.pwa.theme', 'catppuccin-mocha');
    const paint = () => runInNewContext(script!, { localStorage, document: { documentElement }, matchMedia: () => ({ matches: false }) });
    paint();
    expect(documentElement.dataset.theme).toBe('elanous-light');
    storage.set('elanous.pwa.theme.explicit', 'catppuccin-mocha');
    paint();
    expect(documentElement.dataset.theme).toBe('catppuccin-mocha');
  });

  test('restores an explicitly selected mocha theme after remount', async () => {
    const value = await renderThemeProvider();
    harness.act(() => value.setTheme('catppuccin-mocha'));
    await harness.settle();
    harness.unmount();
    const remounted = await renderThemeProvider();
    expect(remounted.theme).toBe('catppuccin-mocha');
    expect(documentElement.dataset.theme).toBe('catppuccin-mocha');
  });

  test('prefers a valid daemon theme over localStorage after mount', async () => {
    storage.set('elanous.pwa.theme', 'catppuccin-latte');
    client = {
      getSwitch: async () => ({ switch: themeSwitch('nord-light') }),
      putSwitch: async () => hotSwitchWrite(),
    };

    const value = await renderThemeProvider();

    expect(value.theme).toBe('nord-light');
    expect(documentElement.dataset.theme).toBe('nord-light');
    expect(storage.get('elanous.pwa.theme')).toBe('nord-light');
  });

  test('keeps a user theme change when a prior daemon lookup resolves late', async () => {
    const daemonTheme = deferred<{ switch: SwitchWire }>();
    client = {
      getSwitch: () => daemonTheme.promise,
      putSwitch: async () => hotSwitchWrite(),
    };

    const value = await renderThemeProvider(false);
    harness.act(() => value.setTheme('rose-pine-dawn'));
    daemonTheme.resolve({ switch: themeSwitch('nord-light') });
    await harness.settle();

    expect(documentElement.dataset.theme).toBe('rose-pine-dawn');
    expect(storage.get('elanous.pwa.theme')).toBe('rose-pine-dawn');
  });

  test('writes a user theme change to the daemon switch and localStorage', async () => {
    const putCalls: Array<[string, { value: unknown }]> = [];
    client = {
      getSwitch: async () => ({ switch: themeSwitch('catppuccin-mocha') }),
      putSwitch: async (id, body) => {
        putCalls.push([id, body]);
        return hotSwitchWrite(id);
      },
    };

    const value = await renderThemeProvider();
    harness.act(() => value.setTheme('rose-pine-dawn'));
    await harness.settle();

    expect(putCalls).toEqual([['dashboard.theme.active', { value: 'rose-pine-dawn' }]]);
    expect(documentElement.dataset.theme).toBe('rose-pine-dawn');
    expect(storage.get('elanous.pwa.theme')).toBe('rose-pine-dawn');
  });

  test('defaults to the Elanous light theme and does not adopt the legacy daemon default', async () => {
    let lookups = 0;
    const putCalls: string[] = [];
    client = {
      getSwitch: async () => { lookups += 1; return { switch: themeSwitch('catppuccin-mocha') }; },
      putSwitch: async (id) => { putCalls.push(id); return hotSwitchWrite(id); },
    };

    const value = await renderThemeProvider();

    expect(value.theme).toBe('elanous-light');
    expect(documentElement.dataset.theme).toBe('elanous-light');
    expect(lookups).toBe(0);
    harness.act(() => (value.setTheme as (theme: string) => void)('elanous-dark'));
    await harness.settle();
    expect(documentElement.dataset.theme).toBe('elanous-dark');
    expect(storage.get('elanous.pwa.theme')).toBe('elanous-dark');
    expect(putCalls).toEqual([]);
  });

  test('a saved legacy default is replaced by the light theme', async () => {
    storage.set('elanous.pwa.theme', 'catppuccin-mocha');

    const value = await renderThemeProvider();

    expect(value.theme).toBe('elanous-light');
    expect(documentElement.dataset.theme).toBe('elanous-light');
  });

  test('restores an explicitly selected unscoped theme across remounts', async () => {
    const { choice, legacyDefault } = process.env.POST_LAND_THEME_SCENE
      ? JSON.parse(process.env.POST_LAND_THEME_SCENE) as { choice: ThemeName; legacyDefault: string }
      : { choice: 'catppuccin-mocha' as const, legacyDefault: 'elanous-light' };
    storage.set('elanous.pwa.theme', choice);
    const value = await renderThemeProvider();
    expect(value.theme).toBe(legacyDefault);

    harness.act(() => value.setTheme(choice));
    await harness.settle();
    expect(documentElement.dataset.theme).toBe(choice);
    harness.unmount();

    expect((await renderThemeProvider()).theme).toBe(choice);
    expect(documentElement.dataset.theme).toBe(choice);
    harness.unmount();
    expect((await renderThemeProvider(true, { kind: 'project', id: 'alpha' })).theme).toBe(choice);
  });

  test('«Match system» stays a choice and resolves by the OS appearance', async () => {
    storage.set('elanous.pwa.theme', 'elanous');

    const value = await renderThemeProvider();

    expect(value.theme).toBe('elanous');
    expect(documentElement.dataset.theme).toBe('elanous-dark');
  });

  test('persists project choice without overwriting user choice or the daemon switch', async () => {
    storage.set('elanous.pwa.theme', 'elanous-dark');
    const putCalls: string[] = [];
    client = {
      getSwitch: async () => ({ switch: themeSwitch('nord-light') }),
      putSwitch: async (id) => { putCalls.push(id); return hotSwitchWrite(id); },
    };

    const value = await renderThemeProvider(true, { kind: 'project', id: 'alpha' });
    expect(value.theme).toBe('elanous-dark');
    harness.act(() => value.setTheme('rose-pine-dawn'));
    await harness.settle();

    expect(storage.get('elanous.pwa.theme.project.alpha')).toBe('rose-pine-dawn');
    expect(storage.get('elanous.pwa.theme')).toBe('elanous-dark');
    expect(documentElement.dataset.theme).toBe('rose-pine-dawn');
    expect(putCalls).toEqual([]);
    harness.unmount();

    const other = await renderThemeProvider(true, { kind: 'project', id: 'beta' });
    expect(other.theme).toBe('elanous-dark');
    harness.unmount();
    const restored = await renderThemeProvider(true, { kind: 'project', id: 'alpha' });
    expect(restored.theme).toBe('rose-pine-dawn');
    expect(documentElement.dataset.theme).toBe('rose-pine-dawn');
  });

  test('restores a saved theme only in its original scope across remounts and scope switches', async () => {
    const alice = { kind: 'user' as const, id: 'alice' };
    const bob = { kind: 'user' as const, id: 'bob' };
    const first = await renderThemeProvider(true, alice);
    harness.act(() => first.setTheme('catppuccin-mocha'));
    await harness.settle();
    harness.unmount();

    expect((await renderThemeProvider(true, alice)).theme).toBe('catppuccin-mocha');
    expect((await renderThemeProvider(true, bob)).theme).toBe('elanous-light');
    const other = await renderThemeProvider(true, bob);
    harness.act(() => other.setTheme('nord-light'));
    await harness.settle();
    expect((await renderThemeProvider(true, alice)).theme).toBe('catppuccin-mocha');
    expect((await renderThemeProvider(true, bob)).theme).toBe('nord-light');
  });

  test('restores an injected project selection without exposing it to another project', async () => {
    const input = process.env.THEME_SCENE_INPUT ? JSON.parse(process.env.THEME_SCENE_INPUT) as { projectId: string; otherProjectId: string; theme: string } : { projectId: 'alpha', otherProjectId: 'beta', theme: 'catppuccin-mocha' };
    expect(input.theme).toBe('catppuccin-mocha');
    expect(input.projectId).toBeTruthy();
    expect(input.otherProjectId).toBeTruthy();
    expect(input.projectId).not.toBe(input.otherProjectId);
    const original = { kind: 'project' as const, id: input.projectId };
    const other = { kind: 'project' as const, id: input.otherProjectId };
    const first = await renderThemeProvider(true, original);
    harness.act(() => first.setTheme(input.theme as 'catppuccin-mocha'));
    await harness.settle();
    harness.unmount();
    expect((await renderThemeProvider(true, other)).theme).toBe('elanous-light');
    harness.unmount();
    expect((await renderThemeProvider(true, original)).theme).toBe('catppuccin-mocha');
  });

  test('ignores invalid theme tokens without changing the active theme or storage', async () => {
    const value = await renderThemeProvider(true, { kind: 'project', id: 'alpha' });
    harness.act(() => value.setTheme('nord-light'));
    await harness.settle();
    const before = [...storage.entries()];
    harness.act(() => (value.setTheme as (theme: string) => void)('invalid-token'));
    await harness.settle();
    expect(documentElement.dataset.theme).toBe('nord-light');
    expect([...storage.entries()]).toEqual(before);
  });

  test('ignores a delayed unscoped daemon theme after switching scope', async () => {
    storage.set('elanous.pwa.theme', 'catppuccin-latte');
    const delayed = deferred<{ switch: SwitchWire }>();
    client = { getSwitch: () => delayed.promise, putSwitch: async () => hotSwitchWrite() };
    await renderThemeProvider(false);
    const project = await renderThemeProvider(true, { kind: 'project', id: 'alpha' });
    harness.act(() => project.setTheme('rose-pine-dawn'));
    delayed.resolve({ switch: themeSwitch('nord-light') });
    await harness.settle();
    expect(documentElement.dataset.theme).toBe('rose-pine-dawn');
    expect(storage.get('elanous.pwa.theme.project.alpha')).toBe('rose-pine-dawn');
    expect(storage.get('elanous.pwa.theme')).toBe('catppuccin-latte');
  });

  test('restores a user-scoped selection without leaking it to another user', async () => {
    const first = await renderThemeProvider(true, { kind: 'user', id: 'alice' });
    harness.act(() => first.setTheme('nord-light'));
    await harness.settle();
    expect(storage.get('elanous.pwa.theme.user.alice')).toBe('nord-light');
    harness.unmount();

    const second = await renderThemeProvider(true, { kind: 'user', id: 'bob' });
    expect(second.theme).toBe('elanous-light');
    harness.unmount();
    const restored = await renderThemeProvider(true, { kind: 'user', id: 'alice' });
    expect(restored.theme).toBe('nord-light');
  });

  test('scoped selection reports the applied theme and scope', async () => {
    const events: Array<{ theme: string; scope: { kind: string; id: string } }> = [];
    const priorCustomEvent = (globalThis as { CustomEvent?: unknown }).CustomEvent;
    const priorDispatch = (globalThis.document as { dispatchEvent?: unknown }).dispatchEvent;
    (globalThis as { CustomEvent?: unknown }).CustomEvent = class {
      constructor(public type: string, public init: { detail: { theme: string; scope: { kind: string; id: string } } }) {}
    };
    (globalThis.document as { dispatchEvent?: unknown }).dispatchEvent = (event: { type: string; init: { detail: { theme: string; scope: { kind: string; id: string } } } }) => {
      if (event.type === 'design.theme.applied') events.push(event.init.detail);
      return true;
    };
    try {
      const value = await renderThemeProvider(true, { kind: 'organization', id: 'team/a' });
      harness.act(() => value.setTheme('nord-light'));
      await harness.settle();
      expect(events.at(-1)).toEqual({ theme: 'nord-light', scope: { kind: 'organization', id: 'team/a' } });
      expect(storage.get('elanous.pwa.theme.organization.team%2Fa')).toBe('nord-light');
      console.log(`design.theme.applied ${JSON.stringify(events.at(-1))}`);
    } finally {
      (globalThis as { CustomEvent?: unknown }).CustomEvent = priorCustomEvent;
      (globalThis.document as { dispatchEvent?: unknown }).dispatchEvent = priorDispatch;
    }
  });

  test('keeps local theme changes when the daemon lookup fails', async () => {
    client = {
      getSwitch: async (): Promise<{ switch: SwitchWire }> => { throw new Error('daemon unavailable'); },
      putSwitch: async (): Promise<PutSwitchResult> => { throw new Error('daemon unavailable'); },
    };

    const value = await renderThemeProvider();
    harness.act(() => value.setTheme('nord-light'));
    await harness.settle();

    expect(documentElement.dataset.theme).toBe('nord-light');
    expect(storage.get('elanous.pwa.theme')).toBe('nord-light');
  });
});
