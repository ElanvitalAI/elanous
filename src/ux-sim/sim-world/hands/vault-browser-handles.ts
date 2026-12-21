// Exercise the real desktop bridge with a synthetic site and isolated file vault.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { parseBindings, secretRef } from '../../../../apps/desktop/src/browser-vault-handles.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { callDesktopBrowser, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VAULT-BROWSER-HANDLES',
  title: 'Vault browser handles protect values and audit operations',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'vault-browser-home');
    mkdirSync(home, { recursive: true });
    const { pane, views, logs } = rig({ home });
    const store = new LogStore(join(home, 'audit.db'));
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const password = 'synthetic-fill-98241', token = 'synthetic-capture-67352';
    const url = 'https://renew.example/login';
    const dom = new JSDOM('<input type="password" id="login"><code id="token"></code>', { url, runScripts: 'outside-only' });
    const field = dom.window.document.querySelector('input')!;
    const code = dom.window.document.querySelector('code')!;
    field.oninput = () => { code.textContent = token; };
    try {
      setElanousConfigDir(home);
      useBackend('file');
      await setSecretAsync('site:renew.example:password', password);
      const policy = pane['policy'];
      Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
        { url, operation: 'fill', name: 'site:renew.example:password', selector: '#login' },
        { url, operation: 'capture', name: 'site:renew.example:API_KEY', selector: '#token' },
      ]) } } });
      FakeWc.hook = (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.callFunctionOn') {
          const fn = dom.window.eval('(' + params!.functionDeclaration + ')');
          if (typeof fn !== 'function') throw new Error('Invalid CDP function');
          return { result: { value: fn(...(params!.arguments as { value: unknown }[]).map(a => a.value)) } };
        }
      };
      setDesktopBrowserDeps({
        readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 4321, token: 'test' }),
        fetchImpl: async (path, init) => Response.json({ ok: true, ...await pane.bridgeStep(
          String(path).endsWith('/fill') ? 'fill' : 'capture', JSON.parse(String(init.body))) }),
        audit: event => store.insertBatch([{ rec: { ...event, data: { ...event.data } }, surface: 'desktop' }]),
      });
      const output: unknown[] = [await pane.bridgeStep('open', { url })];
      views[1]!.wall.passwordFields = 1;
      const fill = { ...secretRef('site:renew.example:password'), selector: '#login' };
      const capture = { ...secretRef('site:renew.example:API_KEY'), selector: '#token' };
      let denied = false;
      try { await pane.bridgeStep('fill', { ...fill, selector: '#token' }); } catch { denied = true; }
      output.push(await callDesktopBrowser('desktop_browser_fill_credential', fill));
      const filled = field.value === password && code.textContent === token;
      output.push(await callDesktopBrowser('desktop_browser_capture_secret', capture));
      const captured = await getSecretAsync('site:renew.example:API_KEY') === token && code.hidden;
      const events = store.query({ exactCategories: ['secret'] });
      const audit = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
      const operations = audit.trim().split('\n').map(line => JSON.parse(line).operation);
      const leakCount = [password, token].reduce((n, value) => n + JSON.stringify({ output, logs, events, audit }).split(value).length - 1, 0);
      if (!denied || !filled || !captured || leakCount !== 0 || JSON.stringify(operations) !== '["fill","capture"]' ||
          events.filter(e => e.event === 'browser.fill').length !== 1 || events.filter(e => e.event === 'browser.capture').length !== 1 ||
          output.some(item => (item as { ok?: boolean }).ok === false)) {
        return { ok: false, reason: 'vault browser boundary failed', diff: 'Expected authorized fill and capture, denied wrong selector, zero leaks, and both audit rows.' };
      }
      ctx.recorder.event('vault-browser-handles', { secretValuesInOutputAndLogs: leakCount, auditRows: operations.length, deniedWrongSelector: denied });
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      store.close();
      FakeWc.hook = null;
      dom.window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
