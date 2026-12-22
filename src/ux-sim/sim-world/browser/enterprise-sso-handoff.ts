import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { JSDOM } from 'jsdom';
import { rig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { parseBindings } from '../../../../apps/desktop/src/browser-vault-handles.js';
import type { BridgeAction } from '../../../../apps/desktop/src/browser-bridge.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import otpFixture from './BROWSER-WIN-VAULT-HANDLES-NEXT.facts.yaml';
import type { SimWorldScenario } from '../types.js';

const cases = ['login', 'conditional-access', 'redirect'] as const;
const blockedText = { ko: '회사 정책이 이 브라우저나 기기를 막았습니다', ja: '組織のポリシーにより', zh: '您的组织阻止了此浏览器或设备' } as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: `GOAL-BROWSER-ENTERPRISE-SSO-HANDOFF-${kind === 'login' ? 'PROOF' : kind.toUpperCase()}`,
  title: `Enterprise SSO ${kind}: real browser door with synthetic page and transport`,
  async run(ctx) {
    const host = `sso-${ctx.seed}.invalid`, url = `https://${host}/login`;
    const password = `synthetic-password-${ctx.seed}`;
    const secretRef = `site:${host}:password`, otpRef = `site:${host}:totp`;
    const dom = new JSDOM('<h1>Organization sign in</h1><form method="post"><input id="password" type="password"><input autocomplete="one-time-code" hidden></form>', { url, runScripts: 'outside-only' });
    const { window } = dom;
    // jsdom supplies the synthetic layout; production wall and fill expressions run unchanged.
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return new window.DOMRect(0, 0, this.hidden ? 0 : 120, this.hidden ? 0 : 32);
    };
    Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
    const pw = window.document.querySelector<HTMLInputElement>('#password')!;
    const otp = window.document.querySelector<HTMLInputElement>('[autocomplete]')!;
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const hook = FakeWc.hook;
    const lang = process.env.ELANOUS_LANG;
    let pane: ReturnType<typeof rig>['pane'] | undefined;
    try {
      setElanousConfigDir(ctx.universeRoot);
      process.env.ELANOUS_LANG = 'en';
      useBackend('file');
      await setSecretAsync(secretRef, password);
      const device = rig({ home: ctx.universeRoot, dialogResponse: 0 });
      pane = device.pane;
      const policy = pane['policy'];
      Object.assign(pane, { policy: { ...policy, credentials: { ...policy.credentials,
        handles: parseBindings([{ url, name: secretRef, operation: 'fill', selector: '#password' }]),
      } } });
      const reads: string[] = [];
      Object.assign(pane['otpDeps'], {
        nowMs: () => otpFixture.now_ms,
        totpVault: {
          has: async (name: string) => name === otpRef,
          read: async (name: string) => { reads.push(name); return name === otpRef ? otpFixture.seed : undefined; },
        },
      });
      let signedIn = false;
      pw.oninput = () => { pw.hidden = true; otp.hidden = false; };
      otp.form!.onsubmit = event => {
        event.preventDefault();
        signedIn = pw.value === password && otp.value === otpFixture.expected_code;
        if (signedIn) {
          pw.hidden = otp.hidden = true;
          window.document.querySelector('h1')!.textContent = 'Approve on your device';
        }
      };
      if (kind === 'conditional-access') window.document.querySelector('h1')!.textContent = 'Conditional access: this device is not compliant';
      FakeWc.hook = (method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.evaluate') return { result: { value: window.eval(String(params!.expression)) } };
        if (method === 'Runtime.callFunctionOn') {
          const fn = window.eval('(' + params!.functionDeclaration + ')');
          if (typeof fn !== 'function') throw new Error('Invalid synthetic CDP function');
          return { result: { value: fn(...((params!.arguments ?? []) as { value: unknown }[]).map(a => a.value)) } };
        }
      };
      const output: unknown[] = [], cards: string[] = [];
      const steps: string[] = [];
      const cli = async (verb: string, args: object) => {
        const command = new Command();
        let line = '';
        registerDesktopVerbs(command, text => { line = text; }, () => {}, {
          // Synthetic world-ledger transport terminates at the actual desktop bridge.
          remote: async (_host, name, data) => {
            const action = ({ fill_credential: 'fill', fill_otp: 'otp' } as Record<string, string>)[name] ?? name;
            steps.push(action);
            try { return { ok: true, ...await pane!.bridgeStep(action as BridgeAction, data) }; }
            catch { return { ok: false, code: 'refused' }; }
          },
          screenHost: async () => undefined,
          notify: async text => {
            cards.push(text);
            window.document.querySelector('h1')!.textContent = 'Signed in';
            pw.hidden = otp.hidden = true;
            device.views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
            return true;
          },
        });
        await command.parseAsync([verb, '--host', host, '--json', '--args', JSON.stringify({ instance: 'synthetic', ...args })], { from: 'user' });
        const result = JSON.parse(line);
        output.push(result);
        return result;
      };
      const opened = await cli('open', { url });
      assert.equal(opened.ok, true);
      if (kind === 'conditional-access') {
        assert.equal(cards.length, 1, 'Conditional access must hand off before filling');
        assert(cards[0]!.includes('Your organization blocked this browser or device'));
        assert.equal(pw.value, '');
        assert.deepEqual(reads, []);
        assert(device.logs.some(line => line.includes('reason=conditional-access')));
        for (const [locale, text] of Object.entries(blockedText)) {
          process.env.ELANOUS_LANG = locale;
          window.document.querySelector('h1')!.textContent = 'Conditional access: this device is not compliant';
          await cli('open', { url });
          assert(cards.at(-1)!.includes(text), `The ${locale} card must explain the block in ${locale}`);
        }
        assert.equal(cards.length, 4);
      } else {
        if (kind === 'redirect') dom.reconfigure({ url: `https://other-${host}/login` });
        const filled = await cli('fill_credential', { secretRef, selector: '#password' });
        if (kind === 'redirect') {
          assert.equal(filled.ok, false, 'Redirected SSO page must refuse the original handle');
          assert.equal(pw.value, '');
          assert.deepEqual(reads, []);
        } else {
          assert.equal(filled.ok, true);
          assert(pw.value === password, 'Password did not reach the fake SSO form');
          const result = await cli('fill_otp', { secretRef: otpRef, submit: true });
          assert.equal(result.ok, true);
          assert.equal(signedIn, true, 'Fake SSO login did not complete');
          assert.deepEqual(reads, [otpRef]);
          assert.equal(cards.length, 1);
          assert(device.logs.some(line => line.includes('reason=push')));
        }
      }
      const visible = JSON.stringify({ output, cards, logs: device.logs,
        audit: kind === 'login' ? readFileSync(join(ctx.universeRoot, '.elanous/desktop/browser-vault.jsonl'), 'utf8') : '',
      });
      for (const value of [password, otpFixture.seed, otpFixture.expected_code]) assert(!visible.includes(value), 'Secret escaped the browser');
      assert(steps.includes('open'));
      ctx.recorder.event('enterprise-sso', { case: kind, signedIn, cards: cards.length, secretValues: 0 });
      return { ok: true };
    } finally {
      pane?.hide();
      FakeWc.hook = hook;
      if (lang === undefined) delete process.env.ELANOUS_LANG; else process.env.ELANOUS_LANG = lang;
      dom.window.close();
      useBackend(backend);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}));
