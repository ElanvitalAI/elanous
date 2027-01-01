// Exercise the shipped desktop boundaries, then check whether a paste actually completes setup.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { join } from 'node:path';
import { handleSecretPost } from '../../../nexus/api/config.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { getSecretAsync } from '../../../nexus/config/secrets/index.js';
import { simWorldScenarios as desktop } from '../desktop/live-eyes-one-paste-setup.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import '../../../../apps/pwa/src/lib/testing/button-library-first';

const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63315-PROOF',
  title: 'Live talk price and pasted key boundaries',
  async run(ctx) {
    const boundaries = await desktop[0]!.run(ctx);
    assert.equal(boundaries.ok, true, 'desktop price and key-check boundaries must pass');
    const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'en-US' });
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key] });
    const { act, createElement, simCreateRoot } = await import('../../../../apps/pwa/src/lib/live-eyes/sim-react');
    const { LiveTalkCard } = await import('../../../../apps/pwa/src/components/settings/LiveTalkCard');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const root = await simCreateRoot(dom.window.document.getElementById('r')!);
    const priorDir = getElanousConfigDirOverride(), priorSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(join(ctx.universeRoot, 'setup-vault'));
    let stored = false, failSave = false;
    const client = { fetchJson: async (path: string, init?: RequestInit) => {
      if (!init) return { can: false, perMinute: 0.07, limit: 2, today: 0 }; // source: graphs/policies/live-eyes.yaml
      if (path === '/v1/config/secrets') {
        assert.deepEqual(JSON.parse(String(init.body)), { id: 'OPENAI_API_KEY', value: 'made-up-key' });
        if (failSave) throw new Error('made-up vault failure');
        const response = await handleSecretPost(new Request('http://localhost/v1/config/secrets', init));
        stored = response.status === 201;
        return response.json();
      }
      return { result: 'available' };
    } };
    try {
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: null, setSessionId() {} };
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(LiveTalkCard))); });
      assert.match(dom.window.document.body.textContent ?? '', /\$0\.07 a minute, at most \$2\.00 a day/);
      const paste = async () => { await act(async () => {
        const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'made-up-key' } });
        dom.window.document.querySelector('[data-el="live.key"]')!.dispatchEvent(event);
      }); };
      await paste();
      if (!stored) return simWorldFailure('a pasted usable key must be saved for live talk');
      assert.equal(await getSecretAsync('OPENAI_API_KEY'), 'made-up-key', 'expected the daemon vault to retain the pasted key');
      assert.match(dom.window.document.body.textContent ?? '', /This key is saved for live talk/);
      await paste();
      assert.equal(await getSecretAsync('OPENAI_API_KEY'), 'made-up-key', 'repeating a paste retains the key');
      failSave = true;
      await paste();
      assert.match(dom.window.document.body.textContent ?? '', /Could not check or save the key/);
      assert.equal(await getSecretAsync('OPENAI_API_KEY'), 'made-up-key', 'failed save must not erase the previous key');
      return { ok: true };
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      if (priorDir) setElanousConfigDir(priorDir, priorSource); else resetElanousConfigDir();
      for (const key of keys) { const old = saved[key]; if (old) Object.defineProperty(globalThis, key, old); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
