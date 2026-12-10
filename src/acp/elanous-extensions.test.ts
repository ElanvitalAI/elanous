// ELANOUS-BROWSER-EXT-ACCOUNT-6-1: ACP extensions contract and side-panel account-pairing proof.
// Note from origin/main check: `src/acp/elanous-extensions.ts` owns ACP channel envelopes (`[elanous/ui|term|feedback/*]`),
// while real browser-extension account pairing lives in `src/browser-companion/{hub,discovery,member-account}.ts` and
// `apps/browser-extension/{core,sidepanel}.js`. Both are verified here so side-panel account approval reaches real
// code-free pairing for an account-connected machine without requesting a six-digit code.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { decideCompanionAccountPairing } from '../browser-companion/discovery.js';
import { CompanionHub } from '../browser-companion/hub.js';
import { createSeqTracker, makeEnvelope } from '../feedback/envelope.js';
import {
  formatElanousFeedbackEnvelope,
  formatElanousTermEnvelope,
  formatElanousUiEnvelope,
  parseElanousFeedbackEnvelope,
  parseElanousTermEnvelope,
  parseElanousUiCapabilities,
  parseElanousUiEnvelope,
} from './elanous-extensions.js';

const EXTENSION_DIR = resolve(import.meta.dir, '../../apps/browser-extension');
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

function createSidePanelHarness(port: number) {
  const html = readFileSync(resolve(EXTENSION_DIR, 'sidepanel.html'), 'utf8');
  const elements = new Map<string, PanelElement>(
    Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [
      id!,
      { hidden: true, disabled: false, value: '', textContent: '', onclick: () => undefined },
    ]),
  );
  const store = new Map<string, unknown>();
  const chrome = {
    storage: {
      local: {
        get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
        set: async (patch: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(patch)) store.set(k, v);
        },
      },
    },
  };
  class ExtensionWebSocket extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]);
    }
  }
  const companion = createCompanion({
    chrome,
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
  throw new Error('Timed out waiting for side-panel state');
}

describe('src/acp/elanous-extensions', () => {
  test('round-trips ui, term, and feedback extension envelopes and capability flags', () => {
    const ui = formatElanousUiEnvelope({
      method: 'showToast',
      payload: { id: 't1', tone: 'success', text: 'paired' },
    });
    expect(parseElanousUiEnvelope(ui)).toEqual({
      method: 'showToast',
      payload: { id: 't1', tone: 'success', text: 'paired' },
    });
    expect(parseElanousUiCapabilities({ elanous: { ui: { showModal: true, usage: true } } })).toEqual({
      showModal: true,
      showToast: false,
      updateStatusPill: false,
      usage: true,
    });
    const term = formatElanousTermEnvelope({
      method: 'terminalOutput',
      payload: { terminalId: 'term-1', data: 'ready\n' },
    });
    expect(parseElanousTermEnvelope(term)).toEqual({
      method: 'terminalOutput',
      payload: { terminalId: 'term-1', data: 'ready\n' },
    });
    const fb = formatElanousFeedbackEnvelope({
      method: 'emit',
      payload: makeEnvelope({
        kind: 'agent.thinking',
        phase: 'start',
        sessionId: 's-1',
        blockId: 'b1',
        payload: { msg: 'reading source' },
        asciiFallback: ['thinking'],
        now: () => 1_700_000_000_000,
      }, createSeqTracker()),
    });
    expect(parseElanousFeedbackEnvelope(fb)).toMatchObject({ method: 'emit', payload: { blockId: 'b1' } });
  });
});

describe('side-panel account approval reaches real code-free companion pairing', () => {
  test('account-connected machine approves live side-panel request without a six-digit code', async () => {
    const home = mkdtempSync(join(tmpdir(), 'acp-ext-pairing-'));
    const hub = new CompanionHub({
      home,
      port: 0,
      log: () => {},
      verifyMemberAccount: async () => true,
    });
    const { port } = hub.start();
    const { elements, store, companion } = createSidePanelHarness(port);
    try {
      elements.get('pair-account')!.onclick();
      await waitFor(() => companion.status().accountRequest.length > 0 && !elements.get('account-request')!.hidden);
      const requestId = companion.status().accountRequest;
      expect(elements.get('code')!.value).toBe('');
      expect(elements.get('account-request')!.textContent).toContain(`companion approve ${requestId}`);
      expect(hub.paired).toBe(false);

      const decision = await decideCompanionAccountPairing(home, requestId, 'approve');
      expect(decision).toBe('paired');

      await waitFor(() => companion.status().paired && elements.get('pair')!.hidden);
      expect(hub.paired).toBe(true);
      expect(elements.get('status')!.textContent).toBe('Connected to Elanous (Chrome)');
      expect(elements.get('code')!.value).toBe('');
      expect(typeof store.get('elanousToken')).toBe('string');
      expect(await hub.action('state', {})).toMatchObject({
        paired: true,
        accountPairingReceipt: { method: 'account-approval', accountVerified: true, codeUsed: false },
      });
    } finally {
      await companion.stop();
      hub.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('machine without an active member account stays unpaired even after local approval click', async () => {
    const home = mkdtempSync(join(tmpdir(), 'acp-ext-unverified-'));
    const hub = new CompanionHub({
      home,
      port: 0,
      log: () => {},
      verifyMemberAccount: async () => false,
    });
    const { port } = hub.start();
    const { elements, companion } = createSidePanelHarness(port);
    try {
      elements.get('pair-account')!.onclick();
      await waitFor(() => companion.status().accountRequest.length > 0);
      const requestId = companion.status().accountRequest;

      const decision = await decideCompanionAccountPairing(home, requestId, 'approve');
      expect(decision).toBe('unavailable');
      await waitFor(() => elements.get('error')!.textContent.includes('unavailable'));
      expect(hub.paired).toBe(false);
      expect(companion.status().paired).toBe(false);
    } finally {
      await companion.stop();
      hub.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
