import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { createReactHookHarness } from '@/lib/testing/react-hook-harness';
import { restoreModuleMocksAfterAll } from '@/lib/testing/restore-module-mocks';

const require = createRequire(import.meta.url);
const harness = createReactHookHarness(require('react'));
await restoreModuleMocksAfterAll(['@/nexus/hooks/use-nexus-context', '@/lib/debug'], (s) => import(s));
let client: null | { getSwitch: () => Promise<unknown>; putSwitch: (...args: unknown[]) => Promise<unknown> } = null;
mock.module('@/nexus/hooks/use-nexus-context', () => ({ useOptionalNexusClient: () => client }));
mock.module('@/lib/debug', () => ({ debugLog: () => {} }));
const saved = new Map<string, string>();
const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
const element = { dataset: {} as Record<string, string> };
const g = globalThis as any;
const previous = { window: g.window, document: g.document, localStorage: g.localStorage };
g.window = { localStorage: storage }; g.localStorage = storage; g.document = { documentElement: element, dispatchEvent: () => true };
const { ThemeProvider } = await import('./ThemeProvider');
const key = 'elanous.pwa.theme';
const marker = 'elanous.pwa.theme.explicit';
async function mount(scope?: { kind: 'user'; id: string }) {
  harness.render(() => ThemeProvider({ children: null, scope }));
  await harness.settle();
  return harness.find((e) => 'value' in e.props && 'themes' in (e.props.value as object)).props.value as { theme: string; setTheme: (value: any) => void };
}
function boot() {
  const layout = readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
  const script = /const THEME_BOOT_SCRIPT = `([^`]*)`/.exec(layout)?.[1];
  if (!script) throw new Error('boot script missing');
  runInNewContext(script, { localStorage: storage, document: { documentElement: element }, matchMedia: () => ({ matches: false }) });
  return element.dataset.theme;
}
beforeEach(() => { harness.unmount(); saved.clear(); element.dataset = {}; client = null; });
afterAll(() => { harness.unmount(); for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete g[k]; else g[k] = v; } });

test('selection writes marker and survives boot paint and real provider remount', async () => {
  const first = await mount();
  harness.act(() => first.setTheme('catppuccin-mocha'));
  await harness.settle();
  expect(saved.get(key)).toBe('catppuccin-mocha');
  expect(saved.get(marker)).toBe('catppuccin-mocha');
  harness.unmount();
  expect(boot()).toBe('catppuccin-mocha');
  expect((await mount()).theme).toBe('catppuccin-mocha');
  expect(element.dataset.theme).toBe('catppuccin-mocha');
});

test('unmarked and mismatched legacy mocha remain light at boot and mount', async () => {
  for (const explicit of [undefined, 'nord-light', 'invalid']) {
    harness.unmount(); saved.clear(); saved.set(key, 'catppuccin-mocha');
    if (explicit) saved.set(marker, explicit);
    expect(boot()).toBe('elanous-light');
    expect((await mount()).theme).toBe('elanous-light');
    expect(element.dataset.theme).toBe('elanous-light');
  }
});

test('valid existing nonlegacy and invalid values keep their boundaries', async () => {
  for (const [input, bootExpected, mountedExpected] of [['nord-light', 'nord-light', 'nord-light'], ['bad-theme', 'bad-theme', 'elanous-light']] as const) {
    harness.unmount(); saved.clear(); saved.set(key, input);
    // The current boot script paints arbitrary saved strings; provider validation repairs it after mount.
    expect(boot()).toBe(bootExpected);
    expect((await mount()).theme).toBe(mountedExpected);
  }
});

test('scoped saved mocha survives while unmarked global fallback stays light', async () => {
  saved.set(key, 'catppuccin-mocha');
  expect((await mount({ kind: 'user', id: 'one' })).theme).toBe('elanous-light');
  harness.unmount(); saved.set(`${key}.user.one`, 'catppuccin-mocha');
  expect((await mount({ kind: 'user', id: 'one' })).theme).toBe('catppuccin-mocha');
});

test('explicit mocha remains selected when daemon supplies its legacy default', async () => {
  let reads = 0;
  client = { getSwitch: async () => { reads++; return { switch: { value: 'catppuccin-mocha' } }; }, putSwitch: async () => ({}) };
  const first = await mount();
  harness.act(() => first.setTheme('catppuccin-mocha'));
  await harness.settle(); harness.unmount();
  expect((await mount()).theme).toBe('catppuccin-mocha');
  expect(element.dataset.theme).toBe('catppuccin-mocha');
  expect(reads).toBe(0);
});
