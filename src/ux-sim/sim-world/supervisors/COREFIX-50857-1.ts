// COREFIX-50857-1 — Pairing through service-worker.js without chrome.storage completes welcome/denied cleanly,
// and an explicit storage.local.set failure surfaces as an explicit error instead of an unhandled rejection.
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const EXT_DIR = join(import.meta.dir, '../../../../apps/browser-extension');

let importSeq = 0;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

interface WorkerEnv {
  chrome: Record<string, unknown>;
  messageListeners: Array<(msg: unknown, sender: unknown, reply: (res: unknown) => void) => boolean | void>;
  statuses: Array<Record<string, unknown>>;
}

function makeWorkerEnv(storage?: unknown): WorkerEnv {
  const messageListeners: WorkerEnv['messageListeners'] = [];
  const statuses: Array<Record<string, unknown>> = [];
  const chrome: Record<string, unknown> = {
    runtime: {
      getManifest: () => ({ version: '0.4.6' }),
      onMessage: { addListener: (fn: WorkerEnv['messageListeners'][number]) => messageListeners.push(fn) },
      sendMessage: async (msg: { cmd?: string; status?: Record<string, unknown> }) => {
        if (msg?.cmd === 'status' && msg.status) statuses.push(msg.status);
      },
    },
    tabs: {
      query: async () => [],
      onUpdated: { addListener: () => undefined, removeListener: () => undefined },
      onRemoved: { addListener: () => undefined, removeListener: () => undefined },
    },
    action: {
      onClicked: { addListener: () => undefined },
      setBadgeText: async () => undefined,
    },
  };
  if (storage !== undefined) chrome.storage = storage;
  return { chrome, messageListeners, statuses };
}

async function bootWorker(universeRoot: string, storage?: unknown) {
  const env = makeWorkerEnv(storage);
  const g = globalThis as Record<string, unknown>;
  const prevChrome = g.chrome;
  const prevNav = g.navigator;
  const prevWs = g.WebSocket;
  const hadChrome = 'chrome' in g;
  const hadNav = 'navigator' in g;
  const hadWs = 'WebSocket' in g;
  FakeWebSocket.instances = [];

  const copyDir = join(universeRoot, `ext-${++importSeq}`);
  cpSync(EXT_DIR, copyDir, { recursive: true });
  const workerUrl = pathToFileURL(join(copyDir, 'service-worker.js')).href;

  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => { rejections.push(reason); };
  process.on('unhandledRejection', onRejection);

  const restore = () => {
    for (const ws of FakeWebSocket.instances) ws.close(4002);
    process.off('unhandledRejection', onRejection);
    if (hadChrome) g.chrome = prevChrome; else delete g.chrome;
    if (hadNav) Object.defineProperty(g, 'navigator', { value: prevNav, configurable: true }); else delete g.navigator;
    if (hadWs) g.WebSocket = prevWs; else delete g.WebSocket;
  };

  try {
    g.chrome = env.chrome;
    g.WebSocket = FakeWebSocket;
    Object.defineProperty(g, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36' },
      configurable: true,
    });
    await import(workerUrl);
    await new Promise((resolve) => setTimeout(resolve, 15));
    return { env, rejections, restore };
  } catch (err) {
    restore();
    throw err;
  }
}

async function sendRuntimeMessage(env: WorkerEnv, msg: unknown): Promise<{ ok?: boolean; status?: Record<string, unknown>; error?: string }> {
  const listener = env.messageListeners[0];
  if (!listener) throw new Error('no runtime.onMessage listener registered');
  return new Promise((resolve) => {
    listener(msg, {}, (res) => resolve(res as { ok?: boolean; status?: Record<string, unknown>; error?: string }));
  });
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50857-1',
    title: 'service-worker.js pairs via code and account without chrome.storage and surfaces storage errors explicitly',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, pass: boolean, detail?: string) => {
        ctx.recorder.event('browser.ext.pairing', { name, pass, ...(detail ? { detail } : {}) });
        if (!pass) failures.push(detail ? `${name}: ${detail}` : name);
      };

      // 1. Code pairing without chrome.storage -> welcome completes pairing with zero unhandled rejections.
      {
        const { env, rejections, restore } = await bootWorker(ctx.universeRoot, undefined);
        try {
          const reply = await sendRuntimeMessage(env, { cmd: 'pair', code: '123456' });
          await settle();
          const ws = FakeWebSocket.instances.at(-1);
          check('code pair without storage opens WebSocket and sends hello', Boolean(ws && ws.sent.some((s) => s.includes('"type":"hello"') && s.includes('"code":"123456"'))));
          check('code pair reply starts connected', reply.ok === true && reply.status?.connected === true);
          ws?.receive({ type: 'welcome', token: 'tok-no-storage' });
          await settle();
          const after = await sendRuntimeMessage(env, { cmd: 'noop' });
          check('welcome without storage produces zero unhandled rejections', rejections.length === 0, rejections.map((r) => String(r)).join('; '));
          check('welcome without storage marks paired=true with empty error', after.status?.paired === true && after.status?.error === '', JSON.stringify(after.status));
        } finally {
          restore();
        }
      }

      // 2. Account pairing with chrome.storage={} (missing .local) -> welcome completes pairing.
      {
        const { env, rejections, restore } = await bootWorker(ctx.universeRoot, {});
        try {
          await sendRuntimeMessage(env, { cmd: 'pair-account' });
          await settle();
          const ws = FakeWebSocket.instances.at(-1);
          check('account pair without storage.local sends account-pairing', Boolean(ws && ws.sent.some((s) => s.includes('"type":"account-pairing"'))));
          ws?.receive({ type: 'account-pairing-pending', requestId: 'req-1' });
          ws?.receive({ type: 'welcome', token: 'tok-account' });
          await settle();
          const after = await sendRuntimeMessage(env, { cmd: 'noop' });
          check('account welcome without storage.local produces zero unhandled rejections', rejections.length === 0, rejections.map((r) => String(r)).join('; '));
          check('account welcome without storage.local marks paired=true and clears accountRequest', after.status?.paired === true && after.status?.accountRequest === '' && after.status?.error === '', JSON.stringify(after.status));
        } finally {
          restore();
        }
      }

      // 3. Denied without chrome.storage -> sets explicit error without throwing.
      {
        const { env, rejections, restore } = await bootWorker(ctx.universeRoot, undefined);
        try {
          await sendRuntimeMessage(env, { cmd: 'pair', code: '999999' });
          await settle();
          const ws = FakeWebSocket.instances.at(-1);
          ws?.receive({ type: 'denied', reason: 'expired' });
          await settle();
          const after = await sendRuntimeMessage(env, { cmd: 'noop' });
          check('denied without storage produces zero unhandled rejections', rejections.length === 0, rejections.map((r) => String(r)).join('; '));
          check('denied without storage sets paired=false and expired error', after.status?.paired === false && String(after.status?.error || '').includes('expired'), JSON.stringify(after.status));
        } finally {
          restore();
        }
      }

      // 4. Present storage.local.set that rejects -> explicit failure (paired=false, error set), never unhandled rejection.
      {
        const failingStorage = {
          local: {
            get: async () => ({}),
            set: async () => { throw new Error('disk quota exceeded'); },
          },
        };
        const { env, rejections, restore } = await bootWorker(ctx.universeRoot, failingStorage);
        try {
          await sendRuntimeMessage(env, { cmd: 'pair', code: '654321' });
          await settle();
          const ws = FakeWebSocket.instances.at(-1);
          ws?.receive({ type: 'welcome', token: 'tok-fail' });
          await settle();
          const after = await sendRuntimeMessage(env, { cmd: 'noop' });
          check('storage.local.set rejection produces zero unhandled rejections', rejections.length === 0, rejections.map((r) => String(r)).join('; '));
          check('storage.local.set rejection surfaces explicit failure (paired=false, error set)', after.status?.paired === false && String(after.status?.error || '').includes('disk quota exceeded'), JSON.stringify(after.status));
        } finally {
          restore();
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 4, costUsd: 0, timeMs: 1 });
      if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
      return { ok: true };
    },
  },
];
