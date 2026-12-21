import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture';
import { defaultOtpDeps } from '../../../../apps/desktop/src/browser-otp';
import { parseBindings, secretRef } from '../../../../apps/desktop/src/browser-vault-handles';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets';

// BROWSER-PROTECTED-TAB-TOTP — a vault sign-in tab reaches its 2FA page and finishes it with the site's vault TOTP handle.
// The agent never sees the code; plain codes, other handles and Messages/relay fallbacks stay refused on the protected tab.
test('protected vault login → 2FA → otp handle fill is GREEN; plain otp entry stays refused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'protected-totp-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const loginUrl = 'https://login.example/signin';
  const verifyUrl = 'https://login.example/verify';
  const passwordRef = 'site:login.example:password';
  const totpRef = 'site:login.example:totp';
  const password = 'pw-' + Math.random().toString(36).slice(2);
  // RFC 6238 Appendix B, 59 seconds, SHA-1, last six digits.
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const expected = '287082';
  const login = new JSDOM('<input type="password" id="pw">', { url: loginUrl, runScripts: 'outside-only' });
  const verify = new JSDOM('<form method="post" action="/verify"><input autocomplete="one-time-code"></form>', { url: verifyUrl, runScripts: 'outside-only' });
  const otpInput = verify.window.document.querySelector('input')!;
  otpInput.getBoundingClientRect = () => new verify.window.DOMRect(0, 0, 120, 32);
  let signedIn = false;
  let afterSignIn = () => {};
  otpInput.form!.onsubmit = event => { event.preventDefault(); signedIn = otpInput.value === expected; if (signedIn) afterSignIn(); };
  let page = login.window;
  const logs: unknown[] = [];
  try {
    setElanousConfigDir(home);
    useBackend('file');
    await setSecretAsync(passwordRef, password);
    await setSecretAsync(totpRef, seed);
    const { win, electron } = browserWindowRig({ dialogResponse: 0 });
    const deps = defaultOtpDeps('linux', home, async () => '');
    deps.nowMs = () => 59_000;
    let polls = 0;
    deps.relayFeed = { async recent() {
      polls++;
      return [{ source: 'mail', site: 'login.example', receivedAt: 58_000, text: 'Verification code: 123456' }];
    } };
    const pane = new BrowserPane(win, electron, line => logs.push(line), home, undefined, undefined, undefined, undefined, deps);
    const policy = pane['policy'];
    Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials, handles: parseBindings([
      { url: loginUrl, operation: 'fill', name: passwordRef, selector: '#pw' },
    ]) } } });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      // The wall probe falls through to the fake page's wall facts.
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) return undefined;
      if (method === 'Runtime.evaluate') return { result: { value: page.eval(String(params?.expression)) } };
      if (method === 'Runtime.callFunctionOn') {
        const call = page.eval('(' + params!.functionDeclaration + ')') as (...values: unknown[]) => unknown;
        const args = (params!.arguments ?? []) as { value: unknown }[];
        return { result: { value: call(...args.map(a => a.value)) } };
      }
    };
    logs.push(await pane.bridgeStep('open', { url: loginUrl }));
    const fake = pane['tab']('agent')!.view.webContents as unknown as FakeWc;
    logs.push(await pane.bridgeStep('fill', { ...secretRef(passwordRef), selector: '#pw' }));
    expect(login.window.document.querySelector('input')!.value === password).toBe(true);

    // The site answers the sign-in with its 2FA page on the same protected origin.
    page = verify.window;
    fake.url = verifyUrl;
    fake.wall = { passwordFields: 0, otpFields: 1, frameUrls: [] };
    afterSignIn = () => { fake.wall = { passwordFields: 0, otpFields: 0, frameUrls: [] }; };

    // Plain or unnamed code entry stays refused on the protected tab.
    for (const [action, args] of [
      ['otp', {}], ['type', { selector: 'input', text: '000000' }], ['fill', { selector: 'input', value: '000000' }],
      ['evaluate', { expression: 'document.title' }], ['snapshot', {}],
    ] as const) await expect(pane.bridgeStep(action, args)).rejects.toThrow();
    await expect(pane.bridgeStep('otp', { secretRef: 'site:other.example:totp' })).rejects.toThrow();
    // A seed the app cannot read never falls back to Messages or the relay on a protected tab.
    const vault = deps.totpVault;
    deps.totpVault = { async has() { return true; }, async read() { return 'not base32!'; } };
    await expect(pane.bridgeStep('otp', { secretRef: totpRef, submit: true })).rejects.toThrow('Protected');
    expect(polls).toBe(0);
    expect(otpInput.value).toBe('');
    deps.totpVault = vault;

    const result = await pane.bridgeStep('otp', { secretRef: totpRef, submit: true });
    logs.push(result);
    expect(result).toMatchObject({ filled: true, submitted: true, source: 'TOTP', secretRef: totpRef });
    expect(signedIn).toBe(true);
    expect(polls).toBe(0);

    const rows = readFileSync(join(home, '.elanous/desktop/browser-vault.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(r => [r.operation, r.name, r.service])).toEqual([
      ['fill', passwordRef, 'https://login.example'], ['otp', totpRef, 'https://login.example'],
    ]);
    for (const row of rows) {
      expect(row.actor).toBeTruthy();
      expect(Number.isFinite(Date.parse(row.time))).toBe(true);
    }
    for (const secret of [password, seed, expected]) expect(JSON.stringify([logs, rows]).includes(secret)).toBe(false);
  } finally {
    FakeWc.hook = null;
    login.window.close();
    verify.window.close();
    useBackend(backend);
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    rmSync(home, { recursive: true, force: true });
  }
});
