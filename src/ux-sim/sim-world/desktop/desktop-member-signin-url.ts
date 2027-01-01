import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FirstRunSetup, firstRunPolicy, parseFirstRunPolicy, type SetupConsent, type SetupView,
} from '../../../../apps/desktop/src/first-run-setup.js';
import { DesktopMemberFlow, MemberApi, MemberSessionStore } from '../../../../apps/desktop/src/member-api.js';
import pack from '../../../../graphs/policies/desktop-first-run.yaml';
import type { SimWorldScenario } from '../types.js';

const PAGE = 'https://elanous.ai/members/';
const API = 'https://api.elanous.ai';
const SESSION = 'synthetic-member-session-for-simkit';
const APP = 'http://127.0.0.1:7777';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MEMBER-SIGNIN-URL',
  title: 'Desktop sign-in and account creation open the HTML member page',
  async run(ctx) {
    const policy = firstRunPolicy();
    assert.equal(policy.member.signInUrl, PAGE);
    assert.equal(policy.member.sessionCookieUrl, API);
    assert.equal(policy.member.sessionCookie, '__Host-elanous_member_session');
    for (const path of ['/v1/members', '/v1/members/profile', '/v1/']) {
      const raw = structuredClone(pack) as { desktop_first_run: { member: { sign_in_url: string } } };
      raw.desktop_first_run.member.sign_in_url = API + path;
      assert.throws(() => parseFirstRunPolicy(raw), /member\.sign_in_url.*not an API path/);
      ctx.recorder.event('member.refused', { path });
    }

    for (const action of ['sign-in', 'create', 'cancel', 'foreign'] as const) {
      const jar = new Map<string, string>();
      const consentFile = join(ctx.universeRoot, action + '.json');
      writeFileSync(consentFile, 'null');
      const readConsent = (): SetupConsent | null => JSON.parse(readFileSync(consentFile, 'utf8'));
      const calls: string[] = [];
      const pages: string[] = [];
      const opened: string[] = [];
      let handle: string | null = null;
      let saved = false;
      let polls = 0;
      // In-process member server. Only the public page serves HTML, the API serves JSON.
      function serve(url: string): Response {
        if (url !== PAGE) return Response.json({ error: 'unauthorized' });
        const signedIn = jar.has('__Host-elanous_member_session');
        const body = !signedIn ? '<button>Sign in with Google</button>'
          : handle === null ? '<form id="handle-step"></form>' : '<h1>Profile: ' + handle + '</h1>';
        return new Response(body, { headers: { 'content-type': 'text/html' } });
      }
      async function browse(url: string) {
        const show = async () => {
          const page = serve(url);
          assert.equal(page.headers.get('content-type'), 'text/html');
          pages.push(await page.text());
        };
        await show();
        if (action === 'foreign') jar.set('__Host-other', SESSION);
        if (action === 'cancel' || action === 'foreign') return;
        // Google callback sets the API cookie. A new member completes the handle form.
        jar.set('__Host-elanous_member_session', SESSION);
        if (action === 'sign-in') handle = 'existing7';
        await show();
        if (pages.at(-1)?.includes('handle-step')) {
          handle = 'newbie42';
          await show();
        }
      }

      let browsing = Promise.resolve();
      let signingIn = false;
      let last: SetupView | undefined;
      const bin = join(ctx.universeRoot, 'elanous');
      const setup = new FirstRunSetup({
        policy, platform: 'darwin', uid: 501, flow: action === 'create' ? 'first-run' : 'account',
        detect: async () => ({ state: 'healthy', bin, baseUrl: APP }),
        resolveBin: () => bin, isRegistered: () => true,
        health: async () => ({ up: true, baseUrl: APP, setupMode: false }),
        member: {
          open(url) { opened.push(url); browsing = browse(url); },
          async readSession() {
            polls++;
            await browsing;
            return jar.get(policy.member.sessionCookie) ?? null;
          },
        },
        readConsent, writeConsent: value => writeFileSync(consentFile, JSON.stringify(value)),
        run: async (_, args, opts) => {
          const command = args.join(' ');
          calls.push(command);
          if (command === 'secret backup session save --json') saved = opts.input === SESSION;
          if (command === 'secret backup status --json') return { code: 0, stdout: '{"ok":true,"remote":"absent"}' };
          if (command === 'secret list') return { code: 0, stdout: 'no secrets' };
          return { code: 0, stdout: '{"ok":true}' };
        },
        httpGet: async () => assert.fail('unexpected download'),
        saveInstaller: () => assert.fail('unexpected install'),
        spawnSignIn: () => assert.fail('unexpected AI sign-in'),
        openInPane: () => assert.fail('unexpected external navigation'),
        sleep: async () => { await new Promise(resolve => setTimeout(resolve, 1)); }, openApp: url => { calls.push('open ' + url); },
      });
      setup.onChange(view => {
        last = view;
        // Both account buttons submit the same affirmative answer in setup.html.
        if (view.account?.phase === 'ask') queueMicrotask(() => setup.answerAccount(!signingIn));
        if (view.account?.phase === 'signing-in') {
          signingIn = true;
          if (action === 'cancel') queueMicrotask(() => setup.answerAccount(false));
        }
        if (view.vault?.phase === 'create') queueMicrotask(() => setup.answerVault());
        if (view.backup?.phase === 'offer') queueMicrotask(() => setup.answerBackup('no'));
      });
      try {
        await setup.start();
        await browsing;
        const steps = last?.steps.map(s => s.id + ':' + s.status) ?? [];
        ctx.recorder.event('member.pane', { action, opened, pages, steps, polls, saved });
        assert.deepEqual(opened, [PAGE]);
        assert.match(pages[0]!, /Sign in with Google/);
        assert.equal(last?.finished, true);
        assert.ok(calls.includes('open http://127.0.0.1:7777'));
        assert.ok(!calls.some(line => line.includes(SESSION)));
        if (action === 'cancel' || action === 'foreign') {
          assert.equal(steps[0], 'account:skipped', `${action}: account step`);
          assert.equal(readConsent(), null);
          assert.ok(!calls.some(line => line.startsWith('secret backup')));
          assert.ok(action === 'cancel' ? polls === 1 : polls > 1);
        } else {
          assert.equal(steps[0], 'account:done');
          assert.equal(readConsent()?.account, 'signed-in');
          assert.equal(saved, true);
          if (action === 'sign-in') assert.equal(steps[1], 'restore:skipped');
          else {
            assert.match(pages[1]!, /handle-step/);
            assert.equal(pages[2], '<h1>Profile: newbie42</h1>');
          }
        }
      } catch (error) {
        throw new Error(`${action}: ${String(error).replaceAll('\n', ' ')}`);
      } finally { setup.dispose(); }
    }
    // The desktop supplies a real in-app flow before the legacy browser path.
    {
      const calls: string[] = [];
      const store = new MemberSessionStore(join(ctx.universeRoot, 'in-app'), {
        isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '',
      });
      const paths = { start: '/v1/members/desktop/start', verify: '/v1/members/desktop/verify', exchange: '/v1/members/desktop/exchange', profile: '/v1/members', handleCheck: '/v1/members/handle/check', handle: '/v1/members/handle', logout: '/v1/members/desktop/logout', webLogout: '/v1/members/logout' };
      const transport: typeof fetch = Object.assign(async (): Promise<Response> => assert.fail('cancel must not call the member server'), { preconnect: () => {} });
      let last: SetupView | undefined;
      let sawAsk = false;
      const setup = new FirstRunSetup({
        policy, platform: 'darwin', uid: 501, flow: 'account',
        detect: async () => ({ state: 'healthy', bin: join(ctx.universeRoot, 'elanous'), baseUrl: APP }),
        resolveBin: () => join(ctx.universeRoot, 'elanous'), isRegistered: () => true,
        health: async () => ({ up: true, baseUrl: APP, setupMode: false }),
        member: {
          open: () => assert.fail('in-app cancellation must not open the legacy page'),
          readSession: async () => null,
          createFlow: changed => new DesktopMemberFlow({
            api: new MemberApi(API, 1000, paths, policy.member.sessionCookie, transport), store,
            locale: 'en', deviceLabel: 'sim', timeoutMs: 1000, debounceMs: 1, resendSeconds: 0,
            codeDigits: 6, handleMinLength: 3, handleMaxLength: 20, randomBytesCount: 32,
            callbackPath: '/member-return', callbackMinPort: 1024, callbackMaxPort: 65535,
            privacyVersion: 'privacy-v1', termsVersion: 'terms-v1', privacyUrl: 'https://elanous.ai/privacy', termsUrl: 'https://elanous.ai/terms',
            openExternal: async () => assert.fail('unexpected external navigation'), openBuiltIn: () => assert.fail('unexpected built-in navigation'),
            openAuthBuiltIn: () => assert.fail('unexpected auth navigation'), bringToFront: () => {}, online: () => true, changed,
          }),
        },
        readConsent: () => null, writeConsent: () => assert.fail('account flow must not save setup consent'),
        run: async (_, args) => { calls.push(args.join(' ')); return { code: 0, stdout: '{"ok":true}' }; },
        httpGet: async () => assert.fail('unexpected download'), saveInstaller: () => assert.fail('unexpected install'),
        spawnSignIn: () => assert.fail('unexpected AI sign-in'), openInPane: () => assert.fail('unexpected pane'),
        sleep: async () => {}, openApp: () => {},
      });
      setup.onChange(view => {
        last = view;
        if (view.account?.desktop?.phase === 'ask' && !sawAsk) {
          sawAsk = true;
          queueMicrotask(() => { void setup.answerDesktopMember({ kind: 'later' }); });
        }
      });
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          setup.start(),
          new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('in-app member flow did not finish')), 3000); }),
        ]);
        assert.equal(sawAsk, true, 'real in-app member flow was displayed');
        assert.equal(last?.finished, true);
        assert.equal(last?.steps[0]?.status, 'skipped');
        assert.equal(store.read(), null);
        assert.ok(!calls.some(line => line === 'secret backup session save --json'));
        ctx.recorder.event('member.in-app-cancel', { sawAsk, status: last?.steps[0]?.status });
      } finally { if (deadline) clearTimeout(deadline); setup.dispose(); }
    }
    return { ok: true };
  },
}];
