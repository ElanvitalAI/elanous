// DESKTOP-BROWSER-CHAT-TOOLS — the daemon chat turn (desktop app / PWA chat → /v1/prompt) can call desktop_browser_*.
// Measured 12-03 21:04 on mbp: the chat answered «desktop browser and screenshot not used» because the tools were
// MCP-only. Expectations are literals (rule 11), not derived from product constants.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolSurface } from './index.js';
import { _resetToolRuntimeRegistryForTest } from '../../tool-runtime/registry.js';
import { setDesktopBrowserDeps } from '../../tool-runtime/desktop-browser-runtimes.js';
import { splitDeferredToolSpecs } from '../../session-runtime/tier-flip.js';

const homes: string[] = [];
afterEach(() => {
  setDesktopBrowserDeps(null);
  _resetToolRuntimeRegistryForTest();
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function useHome(withBridge: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'eln-dbc-'));
  homes.push(dir);
  if (withBridge) {
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45124, token: 'tok-chat', pid: 1 }));
  }
  setDesktopBrowserDeps({ home: () => dir });
  return dir;
}

const EIGHT = [
  'desktop_browser_open', 'desktop_browser_state', 'desktop_browser_snapshot', 'desktop_browser_screenshot',
  'desktop_browser_click', 'desktop_browser_type', 'desktop_browser_scroll', 'desktop_browser_evaluate', 'desktop_browser_pick',
];

const names = (kind: 'chat' | 'webterm') => toolSurface(kind).specs.map((spec) => spec.name);

describe('desktop_browser_* on the daemon chat surface', () => {
  test('desktop app running (bridge file present) → chat and webterm list all eight', () => {
    useHome(true);
    for (const kind of ['chat', 'webterm'] as const) {
      const listed = names(kind);
      for (const name of EIGHT) expect(listed).toContain(name);
    }
  });

  test('desktop app not running (no bridge file) → none listed', () => {
    useHome(false);
    const listed = names('chat');
    for (const name of EIGHT) expect(listed).not.toContain(name);
  });

  test('the same surface follows the app: opening it after the surface was built shows the tools on the next read', () => {
    const dir = useHome(false);
    const surface = toolSurface('chat');
    expect(surface.specs.map((spec) => spec.name)).not.toContain('desktop_browser_open');
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45125, token: 'tok-late' }));
    expect(surface.specs.map((spec) => spec.name)).toContain('desktop_browser_open');
  });

  test('deferred on an ordinary turn, warm-preloaded on a browse turn', () => {
    useHome(true);
    const specs = toolSurface('chat').specs;
    const plain = splitDeferredToolSpecs(specs);
    expect(plain.active.map((spec) => spec.name)).not.toContain('desktop_browser_open');
    expect(plain.deferred.map((entry) => entry.name)).toContain('desktop_browser_open');
    const browse = splitDeferredToolSpecs(specs, undefined, new Set(['browse'] as const));
    expect(browse.active.map((spec) => spec.name)).toContain('desktop_browser_open');
    expect(browse.active.map((spec) => spec.name)).toContain('desktop_browser_screenshot');
  });

  test('ToolSearch hydrates it and the call reaches the runtime (closed app → the «open the app» sentence)', async () => {
    const dir = useHome(true);
    const surface = toolSurface('chat');
    const ctx = { cwd: process.cwd(), signal: new AbortController().signal };
    const search = await surface.dispatch('ToolSearch', { query: 'select:desktop_browser_state' }, ctx) as { matched: string[] };
    expect(search.matched).toEqual(['desktop_browser_state']);
    // The app quits between listing and the call: dispatch still runs the tool, which answers in its own words.
    rmSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'));
    const out = await surface.dispatch('desktop_browser_state', {}, ctx) as Record<string, unknown>;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('desktop-not-running');
  });
});
