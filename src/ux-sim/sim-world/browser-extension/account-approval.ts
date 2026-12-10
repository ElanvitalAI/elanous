// ELANOUS-BROWSER-EXT-ACCOUNT-6-1 — Side-panel account approval reaches real code-free extension pairing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { decideCompanionAccountPairing } from '../../../browser-companion/discovery.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import type { SimWorldScenario } from '../types.js';

const EXTENSION_DIR = resolve(import.meta.dir, '../../../../apps/browser-extension');
const { createCompanion } = require(resolve(EXTENSION_DIR, 'core.js')) as {
  createCompanion: (deps: Record<string, unknown>) => {
    connect(code?: string, account?: boolean): Promise<void>;
    status(): { connected: boolean; paired: boolean; browser: string; error: string; accountRequest: string };
    subscribe(listener: (status: Record<string, unknown>) => void): () => void;
    stop(): Promise<void>;
  };
};
const { POLICY } = require(resolve(EXTENSION_DIR, 'policy.js')) as { POLICY: Record<string, unknown> };

interface PanelElement {
  hidden: boolean;
  disabled: boolean;
  value: string;
  textContent: string;
  onclick: () => void;
}

function wireSidePanel(port: number) {
  const html = readFileSync(resolve(EXTENSION_DIR, 'sidepanel.html'), 'utf8');
  const elements = new Map<string, PanelElement>(
    Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [
      id!,
      { hidden: true, disabled: false, value: '', textContent: '', onclick: () => undefined },
    ]),
  );
  const store = new Map<string, unknown>();
  class ExtensionWebSocket extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]);
    }
  }
  const companion = createCompanion({
    chrome: {
      storage: {
        local: {
          get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
          set: async (patch: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(patch)) store.set(k, v);
          },
        },
      },
    },
    WebSocketImpl: ExtensionWebSocket,
    policy: { ...POLICY, port },
    browserName: 'Chrome',
  });
  let notify: (msg: Record<string, unknown>) => void = () => {};
  companion.subscribe(() => notify({ cmd: 'status' }));
  runInNewContext(readFileSync(resolve(EXTENSION_DIR, 'sidepanel.js'), 'utf8'), {
    document: { getElementById: (id: string) => elements.get(id) },
    chrome: {
      runtime: {
        sendMessage: async (msg: { cmd: string }) => {
          if (msg.cmd === 'pair-account') await companion.connect(undefined, true);
          return { status: companion.status(), shared: [] };
        },
        onMessage: { addListener: (listener: typeof notify) => { notify = listener; } },
      },
    },
  });
  return { elements, store, companion };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + Number(POLICY.navigateTimeoutMs);
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for side-panel pairing');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ACCOUNT-APPROVAL',
    title: 'Side-panel account approval reaches real code-free extension pairing',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'companion-home');
      const hub = new CompanionHub({
        home,
        port: 0,
        log: () => {},
        verifyMemberAccount: async () => true,
      });
      const { port } = hub.start();
      const { elements, store, companion } = wireSidePanel(port);
      try {
        elements.get('pair-account')!.onclick();
        await waitFor(() => companion.status().accountRequest.length > 0 && !elements.get('account-request')!.hidden);
        const requestId = companion.status().accountRequest;
        assert.equal(elements.get('code')!.value, '');
        assert.equal(hub.paired, false);
        ctx.recorder.event('account-approval.requested', { codeUsed: false });

        const result = await decideCompanionAccountPairing(home, requestId, 'approve');
        assert.equal(result, 'paired');
        await waitFor(() => companion.status().paired && elements.get('pair')!.hidden);

        const state = await hub.action('state', {});
        assert.equal(state.paired, true);
        assert.deepEqual(state.accountPairingReceipt, {
          method: 'account-approval',
          accountVerified: true,
          codeUsed: false,
        });
        assert.equal(elements.get('status')!.textContent, 'Connected to Elanous (Chrome)');
        assert.equal(typeof store.get('elanousToken'), 'string');
        ctx.recorder.event('account-approval.paired', { paired: true, codeUsed: false });
        return { ok: true };
      } finally {
        await companion.stop();
        hub.stop();
      }
    },
  },
];
