import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { defaultOtpMailFeed } from '../../../../apps/desktop/src/browser-otp-mail.js';
import { MASK_PASSWORD_VALUES } from '../../../browser-shared/site-credentials.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Real Gmail adapter → mail ladder → BrowserPane agent action → production DOM fill.
// Only Gmail and Electron/CDP are synthetic. No OTP value enters the recorder or assertion messages.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-MAIL-OTP-LADDER',
  title: 'Synthetic mail OTP fills once; foreign origin, empty mail and timeout refuse without value logs',
  async run(ctx) {
    const policy = desktopBrowserPolicy().otpAutofill;
    const url = facts.document_origin, host = new URL(url).hostname;
    const foreign = new URL(url); foreign.hostname = facts.browser_hosts[ctx.seed % facts.browser_hosts.length]!;
    const canary = String(ctx.seed).repeat(policy.maxDigits);
    for (const mailMode of ['valid', 'redirect', 'iframe', 'empty', 'timeout']) {
      const root = join(ctx.universeRoot, mailMode);
      mkdirSync(root);
      let clock = policy.lookbackMs;
      const label = `Label_${ctx.seed}`;
      const labels = join(root, 'mail-labels.yaml');
      writeFileSync(labels, JSON.stringify({ [host]: label }));
      let gets = 0;
      const feed = defaultOtpMailFeed(labels, policy, async (_cmd, args) => {
        if (mailMode === 'timeout') throw Error('synthetic mail timeout');
        if (args.includes('list')) return JSON.stringify({ messages: mailMode === 'empty' ? [] : [{ id: 'abc' }] });
        gets++;
        return JSON.stringify({ internalDate: String(clock), labelIds: [label], payload: {
          mimeType: 'text/plain', body: { data: Buffer.from(`Verification code: ${canary}`).toString('base64url') },
        } });
      });
      assert.ok(feed);
      const dom = new JSDOM('<input autocomplete="one-time-code">', { url, runScripts: 'outside-only' });
      const nested = mailMode === 'iframe' ? new JSDOM('<input autocomplete="one-time-code">', { url: foreign.href }) : null;
      if (nested) {
        const iframe = dom.window.document.createElement('iframe');
        dom.window.document.body.replaceChildren(iframe);
        Object.defineProperty(iframe, 'contentDocument', { value: nested.window.document });
      }
      const field = (nested ?? dom).window.document.querySelector('input')!;
      field.getBoundingClientRect = () => ({ width: 10, height: 10 } as DOMRect);
      const rig = browserWindowRig({ home: root, dialogResponse: 0 });
      const logs: string[] = [], outputs: unknown[] = [];
      const pane = new BrowserPane(rig.win, rig.electron, line => logs.push(line), root,
        undefined, { has: async () => ({ username: false, password: false }), read: async () => ({}) }, undefined, undefined,
        { platform: 'linux', home: root, relayFeed: feed, exists: () => false, exec: async () => '',
          nowMs: () => clock, sleep: async () => { clock += policy.agentWaitMs; } });
      const oldHook = FakeWc.hook;
      const redirect = mailMode === 'redirect';
      FakeWc.hook = (method, params, wc) => {
        if (!rig.views.includes(wc)) return undefined;
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.evaluate' && String(params?.expression).includes('const find =')) {
          return { result: { value: dom.window.eval(String(params!.expression)) } };
        }
        if (method === 'Runtime.callFunctionOn') {
          if (redirect) dom.reconfigure({ url: foreign.href });
          const fn = dom.window.eval('(' + params!.functionDeclaration + ')') as (...args: unknown[]) => unknown;
          return { result: { value: fn(...(params!.arguments as { value: unknown }[]).map(a => a.value)) } };
        }
      };
      try {
        await pane.bridgeStep('open', { url });
        if (mailMode !== 'valid') {
          await assert.rejects(pane.bridgeStep('otp', {}), (error: { code?: string }) =>
            error.code === (redirect ? 'eval-error' : mailMode === 'iframe' ? 'refused' : 'no-credential'));
          assert.equal(field.value.length, 0, 'Refused mail must not inject');
          assert.equal(JSON.stringify(logs).includes(canary), false, 'OTP leaked into refusal logs');
          ctx.recorder.event('browser.mail-otp.refused', { edge: mailMode, injected: false });
          continue;
        }
        outputs.push(await pane.bridgeStep('otp', {}));
        assert.equal(field.value === canary, true, 'Mail OTP must reach the real field');
        assert.equal((outputs[0] as { source: string }).source, 'mail');
        assert.ok(gets > 0, 'Mail adapter must be called');
        assert.equal(field.style.getPropertyValue('-webkit-text-security'), 'disc');
        const before = gets;
        assert.deepEqual(await feed.recent(clock - policy.lookbackMs, clock, foreign.hostname), []);
        assert.equal(gets, before, 'Unlisted host must not read mail');
        // The production isolated-world mask hides the value from agent DOM reads.
        dom.window.eval(MASK_PASSWORD_VALUES);
        assert.equal(field.value, '');
        outputs.push(await pane.bridgeStep('state', {}));
        assert.equal(JSON.stringify({ logs, outputs, html: dom.serialize() }).includes(canary), false, 'OTP leaked into observable surfaces');
        ctx.recorder.event('browser.mail-otp', { source: 'mail', filled: true, valueLogs: 0, masked: true,
          edges: ['redirect', 'iframe', 'outside-allowlist', 'empty', 'timeout'] });
      } catch (error) { return simWorldFailure(String(error)); }
      finally { FakeWc.hook = oldHook; pane.stopBridge(); dom.window.close(); nested?.window.close(); }
    }
    return { ok: true };
  },
}];
