import { expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { callDesktopBrowser, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes';
import { LogStore } from '../../../mss/logging/log-store';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { parseBindings, secretRef } from '../../../../apps/desktop/src/browser-vault-handles';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets';

test('BROWSER-VAULT-AUDIT-LOGS-SECRET · fill, capture, TOTP produce three value-free audit rows', async () => {
  const { pane, views, logs, home } = rig({ dialogResponse: 0 });
  const store = new LogStore(join(home, 'logs.db'));
  setDesktopBrowserDeps({
    readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 4321, token: 'test' }),
    fetchImpl: async (path, init) => Response.json({ ok: true, ...await pane.bridgeStep(
      String(path).endsWith('/fill') ? 'fill' : String(path).endsWith('/otp') ? 'otp' : 'capture', JSON.parse(String(init.body))) }),
    audit: event => store.insertBatch([{ rec: { ...event, data: { ...event.data } }, surface: 'desktop' }]),
  });
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const url = 'https://renew.example/login';
  const password = randomUUID(), token = randomUUID();
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', otp = '287082';
  const totpRef = 'site:renew.example:totp';
  const dom = new JSDOM('<input type="password" id="login"><code id="token"></code><input autocomplete="one-time-code" id="otp">', { url, runScripts: 'outside-only' });
  const page = dom.window;
  const field = page.document.querySelector('input')!;
  const code = page.document.querySelector('code')!;
  field.oninput = () => { code.textContent = token; };
  try {
    setElanousConfigDir(home);
    useBackend('file');
    await setSecretAsync('site:renew.example:password', password);
    await setSecretAsync(totpRef, seed);
    pane['otpDeps'].nowMs = () => 59_000;
    const otpInput = page.document.querySelector<HTMLInputElement>('#otp')!;
    otpInput.getBoundingClientRect = () => new page.DOMRect(0, 0, 120, 32);
    const policy = pane['policy'];
    Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
      { url, operation: 'fill', name: 'site:renew.example:password', selector: '#login' },
      { url, operation: 'capture', name: 'site:renew.example:API_KEY', selector: '#token' },
    ]) } } });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate') return { result: { value: page.eval(String(params?.expression)) } };
      if (method === 'Runtime.callFunctionOn') {
        const fn = page.eval('(' + params!.functionDeclaration + ')');
        if (typeof fn !== 'function') throw new Error('Invalid CDP function');
        const args = params!.arguments as { value: unknown }[];
        return { result: { value: fn(...args.map(a => a.value)) } };
      }
    };
    const open = pane.bridgeStep('open', { url });
    const wc = views[1]!;
    wc.wall.passwordFields = 1;
    const output = [await open];
    const fill = { ...secretRef('site:renew.example:password'), selector: '#login' };
    const capture = { ...secretRef('site:renew.example:API_KEY'), selector: '#token' };
    await expect(pane.bridgeStep('fill', { ...fill, selector: '#token' })).rejects.toThrow('Protected');
    output.push(await callDesktopBrowser('desktop_browser_fill_credential', fill));
    expect(field.value === password).toBe(true);
    expect(code.textContent === token).toBe(true);
    output.push(await callDesktopBrowser('desktop_browser_capture_secret', capture));
    expect((await getSecretAsync('site:renew.example:API_KEY')) === token).toBe(true);
    expect(code.hidden).toBe(true);
    output.push(await callDesktopBrowser('desktop_browser_fill_otp', { secretRef: totpRef }));
    expect(output.at(-1)).toMatchObject({ ok: true, source: 'TOTP', filled: true });
    expect(otpInput.value === otp).toBe(true);
    // Query the same store/category filter used by `eln logs --category secret`.
    const events = store.query({ categories: ['secret'] }).reverse();
    expect(events.map(e => e.event)).toEqual(['browser.fill', 'browser.capture', 'browser.totp']);
    expect(events).toHaveLength(3);
    for (const [i, event] of events.entries()) {
      const data = JSON.parse(event.data!);
      expect(data).toMatchObject({ site: new URL(url).origin,
        itemId: [fill.secretRef, capture.secretRef, totpRef][i], actor: output[i + 1]!.actorSession });
      expect(data.actor).toBeTruthy();
      expect(Object.keys(data).sort()).toEqual((i === 2 ? ['actor', 'itemId', 'site']
        : ['actor', 'fingerprint', 'itemId', 'site']).sort());
    }
    const audit = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
    for (const value of [password, token, seed, otp]) {
      expect(JSON.stringify({ output, logs, audit, events }).includes(value)).toBe(false);
    }
    // Process lifecycle cases are n/a: this scene spawns no child processes.
  } finally {
    setDesktopBrowserDeps(null);
    store.close();
    FakeWc.hook = null;
    page.close();
    useBackend(backend);
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
});
