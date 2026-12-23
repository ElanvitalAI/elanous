import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const PROBE_SCRIPT = `
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from './src/browser-companion/companion-scene-fixture.js';
import { CompanionError, CompanionHub } from './src/browser-companion/hub.js';

const home = mkdtempSync(join(tmpdir(), 'eln-snap-diet-'));
const hub = new CompanionHub({ home, port: 0, log: () => undefined });
try {
  const { port, code } = hub.start();
  const tabs = [{ id: 7, url: 'https://example.test/page', title: 'Page', groupId: -1, windowId: 1, active: true }];
  const f = fakeChrome(tabs);
  const originalSend = f.chrome.debugger.sendCommand;
  const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'Chrome', version: '0.4.6' });

  f.chrome.debugger.sendCommand = async (target, method, params) => {
    if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
    if (method === 'DOM.querySelector') {
      await ext.stop();
      return new Promise(() => undefined);
    }
    return originalSend(target, method, params);
  };

  await ext.connect(code);
  await waitFor(() => ext.status().paired);
  const shared = await ext.share(7);
  assert.deepEqual(shared, { ok: true });

  let caught;
  try {
    await hub.action('snapshot', { tabId: 7, selector: 'main' });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof CompanionError, 'expected CompanionError, got ' + String(caught));
  assert.equal(caught.code, 'refused');
  assert.equal(caught.message, 'The shared browser stopped driving.');
  console.log('SNAP_DIET_OK');
} finally {
  hub.stop();
  rmSync(home, { recursive: true, force: true });
}
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SNAPSHOT-TOKEN-DIET',
  title: 'Stop during snapshot selector lookup preserves CompanionError refused code and message',
  async run() {
    const out = execFileSync(process.execPath, ['-e', PROBE_SCRIPT], {
      cwd: REPO,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ok(out.includes('SNAP_DIET_OK'), out);
    return { ok: true };
  },
}];
