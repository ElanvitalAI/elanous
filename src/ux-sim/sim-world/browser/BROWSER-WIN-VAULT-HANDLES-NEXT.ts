import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import facts from './BROWSER-WIN-VAULT-HANDLES-NEXT.facts.yaml';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { defaultOtpDeps } from '../../../../apps/desktop/src/browser-otp.js';
import { createDesktopTotpVault } from '../../../../apps/desktop/src/browser-totp.js';
import { parseBindings, protectedTabs, transferHandle } from '../../../../apps/desktop/src/browser-vault-handles.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { secretsPath } from '../../../nexus/config/paths.js';
import { setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import { DPAPI_FORMAT } from '../../../nexus/config/secrets/dpapi-envelope.js';
import type { WritableDpapi } from '../../../platform/dpapi-node.js';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-WIN-VAULT-HANDLES-NEXT',
  title: 'Protected capture survives vault reopen and supplies desktop TOTP',
  async run(ctx) {
    const native = process.platform === 'win32';
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const oldHook = FakeWc.hook;
    // Synthetic OS transport only. Native Windows uses CurrentUser DPAPI and PowerShell.
    const reverse = (b: Uint8Array) => Buffer.from(b).reverse();
    const fixture = { available: () => true, protect: reverse, unprotect: reverse };
    const adapter: WritableDpapi = { available: fixture.available, async protect(b) { return reverse(b); }, async unprotect(b) { return reverse(b); } };
    const windows = native ? undefined : adapter;
    const url = facts.site, host = new URL(url).hostname;
    const password = `synthetic-password-${ctx.seed}`;
    const login = { name: `site:${host}:password`, selector: '#login', operation: 'fill', url };
    const capture = { name: `site:${host}:totp`, selector: '#seed', operation: 'capture', url };
    const bindings = parseBindings([login, capture]);
    const page = new JSDOM('<input id="login" type="password"><code id="seed"></code><form method="post"><input autocomplete="one-time-code"></form>', { url, runScripts: 'outside-only' });
    const { window } = page;
    const field = window.document.querySelector<HTMLInputElement>('#login')!;
    const otp = window.document.querySelector<HTMLInputElement>('[autocomplete]')!;
    otp.getBoundingClientRect = () => new window.DOMRect(0, 0, 120, 32);
    field.oninput = () => { window.document.querySelector('#seed')!.textContent = facts.seed; };
    let signedIn = false;
    otp.form!.onsubmit = event => { event.preventDefault(); signedIn = otp.value === facts.expected_code; };
    const output: unknown[] = [];
    let frameHost = host;
    const cdp: Cdp = async (method, params) => {
      if (method === 'Page.captureScreenshot') return { data: Buffer.from(facts.seed).toString('base64') };
      if (method === 'Accessibility.getFullAXTree') return { nodes: [] };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) {
        return { result: { value: { url, otpFields: 0, passwordFields: 0, frameUrls: [] } } };
      }
      if (method === 'Runtime.evaluate') {
        const value = window.eval(String(params?.expression));
        if (value && typeof value === 'object' && 'host' in value) value.host = frameHost;
        return { result: { value } };
      }
      if (method === 'Runtime.callFunctionOn') {
        const fn = window.eval('(' + params!.functionDeclaration + ')');
        if (typeof fn !== 'function') throw new Error('Invalid CDP function');
        return { result: { value: fn(...(params!.arguments as { value: unknown }[]).map(a => a.value)) } };
      }
      return {};
    };
    const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };
    const denied = async (action: () => Promise<unknown>) => {
      try { await action(); } catch (error) { output.push(String(error)); return; }
      throw new Error('Expected protected operation refusal');
    };
    try {
      setElanousConfigDir(ctx.universeRoot);
      useBackend('file');
      if (!native) setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: fixture });
      await setSecretAsync(login.name, password);
      const wc = Object.assign(new FakeWc(), { session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} } });
      wc.url = url;
      protectedTabs.set(wc, new URL(url).origin);
      const transfer = (grant: typeof login, operation: 'fill' | 'capture') => transferHandle(
        cdp, 1, wc, bindings, operation, { secretRef: grant.name, selector: grant.selector }, 'sim', ctx.universeRoot, windows,
      );
      wc.url = facts.other_site;
      await denied(() => transfer(login, 'fill'));
      wc.url = url + '?unapproved';
      await denied(() => transfer(login, 'fill'));
      wc.url = url;
      page.reconfigure({ url: facts.other_site });
      await denied(() => transfer(login, 'fill'));
      check(field.value === '', 'Refused fill changed the page');
      page.reconfigure({ url });
      output.push(await transfer(login, 'fill'));
      check(field.value === password, 'Password was not filled');
      output.push(await transfer(capture, 'capture'));
      check(await getSecretAsync(capture.name) === facts.seed, 'Capture did not persist the seed');
      check(window.document.querySelector<HTMLElement>('#seed')!.hidden, 'Captured seed remained visible');
      const path = secretsPath();
      check(JSON.parse(readFileSync(path, 'utf8')).protection === DPAPI_FORMAT, 'Vault lost protection');
      // Drop the writer and recreate the reader: persistence, not a Windows sign-out receipt.
      if (!native) setSecretFileSyncHooksForTest(null);
      const deps = defaultOtpDeps(process.platform, ctx.universeRoot, async () => '');
      deps.totpVault = createDesktopTotpVault(windows);
      deps.nowMs = () => facts.now_ms;
      deps.relayFeed = undefined;
      const { win, electron, views } = browserWindowRig({ dialogResponse: 0 });
      const pane = new BrowserPane(win, electron, line => output.push(line), ctx.universeRoot, undefined, undefined, undefined, undefined, deps);
      FakeWc.hook = (method, params) => cdp(method, params);
      output.push(await pane.agentAction('open', { url }));
      const result = await pane.agentAction('otp', { secretRef: capture.name, submit: true });
      output.push(result);
      check(signedIn && result.filled === true && result.source === 'TOTP', 'Reopened vault did not complete TOTP login');
      await denied(() => pane.agentAction('screenshot', {}));
      await denied(() => pane.agentAction('snapshot', {}));
      const next = browserWindowRig({ dialogResponse: 0 });
      const framePane = new BrowserPane(next.win, next.electron, line => output.push(line), ctx.universeRoot, undefined, undefined, undefined, undefined, deps);
      output.push(await framePane.agentAction('open', { url }));
      otp.value = '';
      frameHost = new URL(facts.other_site).hostname;
      await denied(() => framePane.agentAction('otp', { secretRef: capture.name }));
      check(otp.value === '', 'Cross-origin frame received a code');
      frameHost = host;
      deps.totpVault = createDesktopTotpVault({ ...adapter, async unprotect() { throw new Error(facts.seed); } });
      const locked = browserWindowRig({ dialogResponse: 0 });
      const lockedPane = new BrowserPane(locked.win, locked.electron, line => output.push(line), ctx.universeRoot, undefined, undefined, undefined, undefined, deps);
      output.push(await lockedPane.agentAction('open', { url }));
      await denied(() => lockedPane.agentAction('otp', { secretRef: capture.name }));
      check(otp.value === '', 'Unavailable DPAPI filled a code');
      const audit = readFileSync(join(ctx.universeRoot, '.elanous/desktop/browser-vault.jsonl'), 'utf8');
      const visible = JSON.stringify({ output, audit });
      for (const secret of [password, facts.seed, facts.expected_code]) check(!visible.includes(secret), 'Secret appeared in public output');
      check(views.length > 0, 'Desktop entry point was not reached');
      ctx.recorder.event('windows-vault-handles', { fill: true, capture: true, totp: true, reopened: true, secretLeaks: 0, transport: native ? 'CurrentUser' : 'synthetic' });
      return { ok: true };
    } finally {
      FakeWc.hook = oldHook;
      setSecretFileSyncHooksForTest(null);
      window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
