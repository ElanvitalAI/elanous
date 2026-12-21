import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { defaultOtpDeps } from '../../../../apps/desktop/src/browser-otp';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes';
import { getElanousConfigDirOverrideSource, getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets';

test('fake HTTPS login via fill_otp: vault → masked field only, before SMS and mail', async () => {
  const home = mkdtempSync(join(tmpdir(), 'totp-scene-'));
  const previousSource = getElanousConfigDirOverrideSource();
  const previous = getElanousConfigDirOverride();
  const backend = currentBackendId();
  const url = 'https://login.example/verify';
  const secretRef = 'site:login.example:totp';
  // RFC 6238 Appendix B, 59 seconds, SHA-1, last six digits.
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const expected = '287082';
  const { window } = new JSDOM('<form method="post"><input autocomplete="one-time-code"></form>', { url, runScripts: 'outside-only' });
  const input = window.document.querySelector('input')!;
  input.getBoundingClientRect = () => new window.DOMRect(0, 0, 120, 32);
  let signedIn = false;
  input.form!.onsubmit = event => { event.preventDefault(); signedIn = input.value === expected; };
  const logs: unknown[] = [];
  const oldHook = FakeWc.hook;
  try {
    setElanousConfigDir(home);
    useBackend('file');
    await setSecretAsync(secretRef, seed);
    let duringConsent: () => Promise<void> = async () => {};
    const { win, electron } = browserWindowRig({ dialogResponse: async () => { await duringConsent(); return 0; } });
    const deps = defaultOtpDeps('linux', home, async () => '');
    deps.nowMs = () => 59_000;
    let polls = 0;
    deps.relayFeed = { async recent() {
      polls++;
      return [{ source: 'mail', site: 'login.example', receivedAt: 58_000, text: 'Verification code: 123456' }];
    } };
    const pane = new BrowserPane(win, electron, line => logs.push(line), home, undefined, undefined, undefined, undefined, deps);
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) {
        return { result: { value: { url, otpFields: signedIn ? 0 : 1, passwordFields: 0, frameUrls: [] } } };
      }
      if (method === 'Runtime.evaluate') return { result: { value: window.eval(String(params?.expression)) } };
      if (method === 'Runtime.callFunctionOn') {
        const args = (params?.arguments ?? []) as { value: unknown }[];
        const call = window.eval('(' + params?.functionDeclaration + ')') as (...values: unknown[]) => unknown;
        return { result: { value: call(...args.map(a => a.value)) } };
      }
    };
    const dir = join(home, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge-78-test.json'), JSON.stringify({ port: 45178, token: 'fake', pid: process.pid }));
    setDesktopBrowserDeps({ home: () => home, fetchImpl: async (endpoint, init) => {
      const result = await pane.agentAction(endpoint.endsWith('/otp') ? 'otp' : 'open', JSON.parse(String(init.body)));
      logs.push(result);
      return Response.json({ ok: true, ...result });
    } });
    const run = (id: string, args: Record<string, unknown>) =>
      DESKTOP_BROWSER_RUNTIMES.find(r => r.id === id)!.run(args, { surface: 'mcp' });
    const opened = await run('desktop_browser_open', { url });
    expect(opened).toMatchObject({ otpCode: { secretRef } });
    await expect(pane.agentAction('otp', { secretRef: 'site:other.example:totp' })).rejects.toThrow('No matching');
    let blocked = false;
    duringConsent = async () => {
      try { await pane.agentAction('snapshot', {}); }
      catch (error) { blocked = String(error).includes('consent dialog'); }
    };
    const result = await run('desktop_browser_fill_otp', { secretRef, submit: true });
    expect(result).toMatchObject({ filled: true, submitted: true, source: 'TOTP', secretRef });
    expect(blocked).toBe(true);
    expect(signedIn).toBe(true);
    expect(polls).toBe(0);
    expect(input.hasAttribute('data-elanous-otp')).toBe(true);
    await expect(pane.agentAction('screenshot', {})).rejects.toThrow('Capture is disabled');
    await expect(pane.agentAction('evaluate', { expression: 'document.title' })).rejects.toThrow('inspection is disabled');
    await expect(pane.agentAction('wait', { selector: 'input' })).rejects.toThrow('inspection is disabled');
    // A vault read failure can contain the original seed. Mail still works when SMS is unavailable.
    deps.totpVault = { async has() { return true; }, async read() { throw new Error(seed); } };
    const fallback = await run('desktop_browser_fill_otp', { secretRef });
    expect(fallback).toMatchObject({ filled: true, source: 'mail' });
    expect(polls).toBe(1);
    expect(input.value === '123456').toBe(true);
    // A reactive form clears one digit. Never report success or submit five boxes.
    deps.totpVault = { async has() { return true; }, async read() { return seed; } };
    const form = input.form!;
    let submittedPartial = false;
    form.onsubmit = event => { event.preventDefault(); submittedPartial = true; };
    input.setAttribute('maxlength', '1');
    for (let i = 1; i < expected.length; i++) {
      const box = input.cloneNode() as HTMLInputElement;
      box.getBoundingClientRect = input.getBoundingClientRect;
      form.append(box);
    }
    input.oninput = () => { input.value = ''; };
    await expect(pane.agentAction('otp', { secretRef, submit: true })).rejects.toThrow('did not fit');
    expect(submittedPartial).toBe(false);
    for (const secret of [seed, expected, '123456']) expect(JSON.stringify([opened, result, logs]).includes(secret)).toBe(false);
  } finally {
    FakeWc.hook = oldHook;
    window.close();
    setDesktopBrowserDeps(null);
    useBackend(backend);
    if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
});
