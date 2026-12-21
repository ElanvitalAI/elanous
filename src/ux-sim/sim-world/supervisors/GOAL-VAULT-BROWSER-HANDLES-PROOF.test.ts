import { expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { callDesktopBrowser, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes';
import { LogStore } from '../../../mss/logging/log-store';
import { createHash, randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { parseBindings, secretRef } from '../../../../apps/desktop/src/browser-vault-handles';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets';

test('VAULT-BROWSER-HANDLES · protected login and token through the real desktop bridge step', async () => {
  const { pane, views, logs, home } = rig();
  const store = new LogStore(join(home, 'logs.db'));
  setDesktopBrowserDeps({
    readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 4321, token: 'test' }),
    fetchImpl: async (path, init) => Response.json({ ok: true, ...await pane.bridgeStep(
      String(path).endsWith('/fill') ? 'fill' : 'capture', JSON.parse(String(init.body))) }),
    audit: event => store.insertBatch([{ rec: { ...event, data: { ...event.data } }, surface: 'desktop' }]),
  });
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const url = 'https://renew.example/login';
  const password = randomUUID(), token = randomUUID();
  const dom = new JSDOM('<input type="password" id="login"><code id="token"></code>', { url, runScripts: 'outside-only' });
  const page = dom.window;
  const field = page.document.querySelector('input')!;
  const code = page.document.querySelector('code')!;
  field.oninput = () => { code.textContent = token; };
  try {
    setElanousConfigDir(home);
    useBackend('file');
    await setSecretAsync('site:renew.example:password', password);
    expect(() => parseBindings([{ url, operation: 'fill', name: 'site:other.example:password', selector: '#login' }])).toThrow();
    const policy = pane['policy'];
    Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
      { url, operation: 'fill', name: 'site:renew.example:password', selector: '#login' },
      { url, operation: 'capture', name: 'site:renew.example:API_KEY', selector: '#token' },
    ]) } } });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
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
    wc.getTitle = () => token;
    output.push(await pane.bridgeStep('state', {}));
    expect(await pane['worldPageContext'](true)).toEqual({ url: '', title: '' });
    for (const action of ['snapshot', 'evaluate', 'screenshot', 'printpdf'] as const) {
      await expect(pane.bridgeStep(action, {})).rejects.toThrow('Protected');
    }
    let blocked = false;
    wc.emit('will-redirect', { preventDefault() { blocked = true; } }, 'https://outside.example/');
    expect(blocked).toBe(true);
    await expect(pane.bridgeStep('open', { url: 'https://outside.example/' })).rejects.toThrow('Protected');
    output.push(await callDesktopBrowser('desktop_browser_capture_secret', capture));
    expect((await getSecretAsync('site:renew.example:API_KEY')) === token).toBe(true);
    expect(code.hidden).toBe(true);
    const events = store.query({ exactCategories: ['secret'] }).reverse();
    expect(events.map(e => e.event)).toEqual(['browser.fill', 'browser.capture']);
    for (const [i, raw] of [password, token].entries()) {
      const fingerprint = createHash('sha256').update(raw).digest('hex').slice(0, 8);
      expect(JSON.parse(events[i]!.data!)).toMatchObject({ fingerprint, site: new URL(url).origin,
        itemId: i ? capture.secretRef : fill.secretRef, actor: output[i ? 3 : 1]!.actorSession });
      expect(JSON.stringify(output)).not.toContain(fingerprint);
    }
    const audit = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
    const rows = audit.trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(r => [r.operation, r.name])).toEqual([['fill', 'site:renew.example:password'], ['capture', 'site:renew.example:API_KEY']]);
    for (const [i, row] of rows.entries()) {
      expect(row.service).toBe(new URL(url).origin);
      expect(row.actor).toBeTruthy();
      expect(row.actor).toBe(output[i === 0 ? 1 : 3]!.actorSession);
      expect(Number.isFinite(Date.parse(row.time))).toBe(true);
    }
    FakeWc.hook = (method) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.callFunctionOn') throw new Error(token);
    };
    const failure = await pane.bridgeStep('capture', capture).catch(error => ({ error: String(error) }));
    expect(failure['error']).toContain('Protected');
    output.push(failure);
    // Protected page metadata can contain the same one-time token as the field.
    wc.emit('did-fail-load', {}, -2, token, url + '?' + token, true);
    let windowTitle: string | undefined;
    Object.assign(pane['electron'], { BaseWindow: class {
      constructor(options: { title: string }) { windowTitle = options.title; throw new Error('stop after construction'); }
    } });
    pane.popOut();
    expect(windowTitle).toContain(new URL(url).origin);
    expect(views[0]!.toolbarScripts.join('')).not.toContain(token);
    for (const step of ['Page.getFrameTree', 'Page.createIsolatedWorld']) {
      FakeWc.hook = method => {
        if (method === step) throw new Error(token);
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      };
      await expect(pane.bridgeStep('capture', capture)).rejects.toThrow('Protected');
    }
    for (const value of [password, token]) expect(JSON.stringify({ output, logs, audit, events }).split(value).length - 1).toBe(0);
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
