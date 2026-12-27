// BROWSER-BUILTIN-EXT-WORKER — Built-in extension service worker starts without chrome.debugger in macOS and Windows apps.
// Drives the real apps/browser-extension/service-worker.js and core.js against synthetic Electron chrome.* objects
// (macOS and Windows user agents, without chrome.debugger / sidePanel / tabGroups / windows) and full Chrome.
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const EXT_DIR = join(import.meta.dir, '../../../../apps/browser-extension');

let importSeq = 0;

function makeElectronChrome(opts: { withDebugger?: boolean } = {}) {
  const messageListeners: Array<(msg: unknown, sender: unknown, reply: (res: unknown) => void) => boolean | void> = [];
  const actionClickListeners: Array<() => void> = [];
  const detachListeners: Array<(source: { tabId?: number }) => void> = [];
  const createdTabs: Array<{ url?: string }> = [];
  const store: Record<string, unknown> = {};
  let sidePanelConfigured = false;
  let connectListeners = 0;
  let storageProtected = false;

  const chrome: Record<string, unknown> = {
    runtime: {
      getManifest: () => ({ version: '0.4.6' }),
      onConnect: { addListener: () => { connectListeners++; } },
      onMessage: { addListener: (fn: (msg: unknown, sender: unknown, reply: (res: unknown) => void) => boolean | void) => messageListeners.push(fn) },
      sendMessage: async () => undefined,
    },
    storage: {
      local: {
        get: async (k: string) => ({ [k]: store[k] }),
        setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => { storageProtected = accessLevel === 'TRUSTED_CONTEXTS'; },
        set: async (o: Record<string, unknown>) => { Object.assign(store, o); },
      },
    },
    tabs: {
      query: async () => [],
      create: async (opts: { url?: string }) => { createdTabs.push(opts); return { id: 1 }; },
      onUpdated: { addListener: () => undefined, removeListener: () => undefined },
      onRemoved: { addListener: () => undefined, removeListener: () => undefined },
    },
    action: {
      onClicked: { addListener: (fn: () => void) => actionClickListeners.push(fn) },
      setBadgeText: async () => undefined,
    },
  };

  if (opts.withDebugger) {
    chrome.debugger = {
      onDetach: { addListener: (fn: (source: { tabId?: number }) => void) => detachListeners.push(fn) },
      attach: async () => undefined,
      detach: async () => undefined,
      sendCommand: async () => ({}),
    };
    chrome.sidePanel = {
      setPanelBehavior: async () => { sidePanelConfigured = true; },
    };
  }

  return {
    chrome,
    messageListeners,
    actionClickListeners,
    detachListeners,
    createdTabs,
    isSidePanelConfigured: () => sidePanelConfigured,
    snippetPortReady: () => connectListeners === 1 && storageProtected,
  };
}

async function bootWorker(
  universeRoot: string,
  worker: string,
  userAgent: string,
  opts: { withDebugger?: boolean } = {},
  exercise?: (env: ReturnType<typeof makeElectronChrome>) => Promise<void>,
) {
  const env = makeElectronChrome(opts);
  const g = globalThis as Record<string, unknown>;
  const prevChrome = g.chrome;
  const prevNav = g.navigator;
  const hadChrome = 'chrome' in g;
  const hadNav = 'navigator' in g;
  const copyDir = join(universeRoot, `ext-${++importSeq}`);
  cpSync(EXT_DIR, copyDir, { recursive: true, filter: source => !source.endsWith('/service-worker.js') });
  writeFileSync(join(copyDir, 'service-worker.js'), worker);
  const workerUrl = pathToFileURL(join(copyDir, 'service-worker.js')).href;

  try {
    g.chrome = env.chrome;
    Object.defineProperty(g, 'navigator', { value: { userAgent }, configurable: true });
    await import(workerUrl);
    // Allow microtasks from initial companion.connect() to settle.
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (exercise) await exercise(env);
    return { ok: true as const, env };
  } catch (err) {
    return { ok: false as const, error: `expected successful startup, observed ${err instanceof Error ? err.message : String(err)}`, env };
  } finally {
    if (hadChrome) g.chrome = prevChrome; else delete g.chrome;
    if (hadNav) Object.defineProperty(g, 'navigator', { value: prevNav, configurable: true }); else delete g.navigator;
  }
}

async function sendRuntimeMessage(env: ReturnType<typeof makeElectronChrome>, msg: unknown): Promise<Record<string, unknown>> {
  const listener = env.messageListeners[0];
  if (!listener) throw new Error('no runtime.onMessage listener registered');
  return new Promise((resolve) => {
    listener(msg, {}, (res) => resolve(res as Record<string, unknown>));
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BROWSER-BUILTIN-EXT-WORKER',
    title: 'Built-in extension service worker starts without chrome.debugger in macOS and Windows apps',
    async run(ctx) {
      const worker = ctx.readProduct('apps/browser-extension/service-worker.js');
      const failures: string[] = [];
      const check = (name: string, pass: boolean, detail?: string) => {
        ctx.recorder.event('browser.ext.worker', { name, pass, ...(detail ? { detail } : {}) });
        if (!pass) failures.push(detail ? `${name}: ${detail}` : name);
      };

      const macUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Elanous/0.4.24 Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36';
      const winUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Elanous/0.4.24 Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36';

      const macBoot = await bootWorker(ctx.universeRoot, worker, macUa, {}, async (env) => {
        const reply = await sendRuntimeMessage(env, { cmd: 'noop' });
        check('macOS worker responds to status noop', reply.ok === true && (reply.status as { browser?: string })?.browser === 'Chrome');
        env.actionClickListeners.forEach((fn) => fn());
        check('macOS action click without chrome.windows opens sidepanel tab without throwing', env.createdTabs.some((t) => t.url === 'sidepanel.html'));
      });
      check('macOS built-in browser starts service-worker.js with zero errors', macBoot.ok, macBoot.ok ? undefined : macBoot.error);

      const winBoot = await bootWorker(ctx.universeRoot, worker, winUa, {}, async (env) => {
        const reply = await sendRuntimeMessage(env, { cmd: 'noop' });
        check('Windows worker responds to status noop', reply.ok === true && (reply.status as { browser?: string })?.browser === 'Chrome');
      });
      check('Windows built-in browser starts service-worker.js with zero errors', winBoot.ok, winBoot.ok ? undefined : winBoot.error);
      check('macOS snippet port registered with protected storage', macBoot.env.snippetPortReady(), `expected protected snippet port, observed ${macBoot.env.snippetPortReady()}`);
      check('Windows snippet port registered with protected storage', winBoot.env.snippetPortReady(), `expected protected snippet port, observed ${winBoot.env.snippetPortReady()}`);

      const chromeBoot = await bootWorker(ctx.universeRoot, worker, macUa, { withDebugger: true });
      check('Chrome with chrome.debugger and sidePanel registers detach and sidePanel listeners', chromeBoot.ok && chromeBoot.env.detachListeners.length === 1 && chromeBoot.env.isSidePanelConfigured());

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length === 0 ? 3 : 0, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
      if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
      return { ok: true };
    },
  },
];
