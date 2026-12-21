// BROWSER-TOTP-HANDLE — real browser and vault, synthetic site and devices.
import { JSDOM } from 'jsdom';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { defaultOtpDeps } from '../../../../apps/desktop/src/browser-otp.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-TOTP-HANDLE',
  title: 'Vault TOTP login without seed exposure',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const oldHook = FakeWc.hook;
    const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238 synthetic test vector
    const url = 'https://login.example/verify';
    const { window } = new JSDOM('<form method="post"><input autocomplete="one-time-code"></form>', { url, runScripts: 'outside-only' });
    const input = window.document.querySelector('input')!;
    input.getBoundingClientRect = () => new window.DOMRect(0, 0, 120, 32);
    let signedIn = false;
    input.form!.onsubmit = event => { event.preventDefault(); signedIn = input.value === '287082'; };
    const output: unknown[] = [];
    try {
      setElanousConfigDir(ctx.universeRoot);
      useBackend('file');
      await setSecretAsync('site:login.example:totp', seed);
      const { win, electron } = browserWindowRig({ dialogResponse: 0 });
      const deps = defaultOtpDeps('linux', ctx.universeRoot, async () => '');
      deps.nowMs = () => 59_000;
      let polls = 0;
      deps.relayFeed = { async recent() { polls++; return [{ source: 'mail', site: 'login.example', receivedAt: 58_000, text: 'Verification code: 123456' }]; } };
      const pane = new BrowserPane(win, electron, line => output.push(line), ctx.universeRoot, undefined, undefined, undefined, undefined, deps);
      FakeWc.hook = (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) return { result: { value: { url, otpFields: signedIn ? 0 : 1, passwordFields: 0, frameUrls: [] } } };
        if (method === 'Runtime.evaluate') return { result: { value: window.eval(String(params?.expression)) } };
        if (method === 'Runtime.callFunctionOn') {
          const args = (params?.arguments ?? []) as { value: unknown }[];
          const call = window.eval('(' + params?.functionDeclaration + ')') as (...values: unknown[]) => unknown;
          return { result: { value: call(...args.map(a => a.value)) } };
        }
      };
      output.push(await pane.agentAction('open', { url }));
      const result = await pane.agentAction('otp', { secretRef: 'site:login.example:totp', submit: true });
      output.push(result);
      const exposed = JSON.stringify(output).includes(seed) || window.document.documentElement.outerHTML.includes(seed);
      if (!signedIn || result.filled !== true || result.submitted !== true || result.source !== 'TOTP' || polls !== 0 || exposed || !input.hasAttribute('data-elanous-otp')) {
        return simWorldFailure('TOTP login or secrecy failed', 'TOTP login or secrecy failed');
      }
      ctx.recorder.event('totp-login', { signedIn: true, source: 'TOTP', seedExposed: false });
      return { ok: true };
    } finally {
      FakeWc.hook = oldHook;
      window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
