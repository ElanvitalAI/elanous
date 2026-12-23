import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SimWorldScenario } from '../types.js';

const extension = resolve(import.meta.dir, '../../../../apps/browser-extension');
const { createCompanion } = require(resolve(extension, 'core.js'));
const { POLICY } = require(resolve(extension, 'policy.js'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-EXT-ACCOUNT-6',
  title: 'The extension requests account approval from the side panel without a code',
  async run({ recorder }) {
    const html = readFileSync(resolve(extension, 'sidepanel.html'), 'utf8');
    const elements = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [
      id!, { hidden: true, disabled: false, value: '', textContent: '', onclick: () => undefined },
    ]));
    const sent: unknown[] = [];
    let socket: SyntheticSocket | undefined;
    class SyntheticSocket {
      readyState = 1;
      onopen?: () => void;
      onclose?: () => void;
      onmessage?: (e: { data: string }) => void;
      constructor() { socket = this; }
      send(data: string) { sent.push(JSON.parse(data)); }
      close() { this.onclose?.(); }
      receive(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
    }
    const chrome = { storage: { local: { get: async () => ({}), set: async () => undefined } } };
    const companion = createCompanion({ chrome, WebSocketImpl: SyntheticSocket, policy: POLICY, browserName: 'Synthetic browser' });
    // Simulate the service worker's message channel and the local approval response.
    let notify = (_message: object) => {};
    companion.subscribe(() => notify({ cmd: 'status' }));
    runInNewContext(readFileSync(resolve(extension, 'sidepanel.js'), 'utf8'), {
      document: { getElementById: (id: string) => elements.get(id) },
      chrome: { runtime: {
        sendMessage: async (msg: { cmd: string }) => {
          if (msg.cmd === 'pair-account') await companion.connect(undefined, true);
          return { status: companion.status(), shared: [] };
        },
        onMessage: { addListener: (listener: typeof notify) => { notify = listener; } },
      } },
    });
    const flush = () => new Promise<void>(resolve => setImmediate(resolve));
    const connect = async () => {
      elements.get('pair-account')!.onclick();
      await flush();
      assert.ok(socket);
      socket.onopen?.();
      assert.deepEqual(sent.at(-1), { type: 'account-pairing', browser: 'Synthetic browser', version: '0', browserVersion: '', relayDrive: true });
      socket.receive({ type: 'account-pairing-pending', requestId: 'synthetic-request' });
      await flush();
      assert.equal(elements.get('account-request')!.hidden, false);
      assert.match(elements.get('account-request')!.textContent, /companion approve synthetic-request/);
      assert.equal(companion.status().paired, false);
    };
    try {
      await connect();
      assert.ok(socket);
      socket.receive({ type: 'denied', reason: 'account-denied' });
      socket.close();
      await flush();
      assert.match(elements.get('error')!.textContent, /declined/);
      assert.equal(elements.get('account-request')!.hidden, true);
      assert.equal(companion.status().paired, false);
      recorder.event('account-pairing.declined', { paired: false });

      await connect();
      socket.receive({ type: 'welcome', token: 'synthetic-extension-token' });
      await flush();
      assert.equal(elements.get('pair')!.hidden, true);
      assert.match(elements.get('status')!.textContent, /Connected to Elanous/);
      assert.equal(elements.get('code')!.value, '');
      recorder.event('account-pairing.connected', { simulated: true, codeUsed: false });
      return { ok: true };
    } finally {
      socket?.close();
    }
  },
}];
