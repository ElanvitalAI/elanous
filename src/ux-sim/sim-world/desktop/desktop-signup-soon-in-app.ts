import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { parse } from 'yaml';
import { FirstRunSetup, parseFirstRunPolicy, parseSetupAction, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const yaml = readFileSync(new URL('../../../../graphs/policies/desktop-first-run.yaml', import.meta.url), 'utf8');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SIGNUP-SOON-IN-APP',
  title: 'First launch keeps unavailable sign-up guidance inside setup',
  async run(ctx) {
    // Sign-up is open in the shipped policy. Recreate the closed period only in this universe.
    const raw = parse(yaml);
    raw.desktop_first_run.member.signup_not_ready = ['https://elanous.ai/?from=members'];
    for (const lang of ['en', 'ko']) {
      const opened: string[] = [];
      let signedIn = false;
      let navigate = (_url: string) => false;
      let watching = false;
      const setup = new FirstRunSetup({
        policy: parseFirstRunPolicy(raw), platform: 'darwin', uid: 501,
        member: {
          open(url) { opened.push(url); },
          readSession: async () => signedIn ? 'synthetic-session' : null,
          watchNavigation(match, hit) {
            watching = true;
            navigate = url => {
              if (!watching || !match(url)) return false;
              hit(url);
              return true;
            };
            return () => { watching = false; };
          },
        },
        resolveBin: () => join(ctx.universeRoot, 'elanous'), isRegistered: () => true,
        health: async () => ({ up: true, baseUrl: 'http://localhost', setupMode: false }),
        run: async (_, args) => ({ code: 0, stdout: args.join(' ') === 'secret shell-keys' ? '{"found":[]}' : '{"ok":true}' }),
        httpGet: async () => assert.fail('unexpected download'), saveInstaller: () => assert.fail('unexpected install'),
        spawnSignIn: () => assert.fail('unexpected provider login'), openInPane: () => {}, openApp: () => {},
        readConsent: () => null, writeConsent: () => {}, sleep: () => new Promise(resolve => setTimeout(resolve, 1)),
      });
      const actions: string[] = [];
      const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(window) {
        Object.defineProperty(window.navigator, 'language', { value: lang });
        window.open = url => { actions.push(String(url)); return null; };
      } });
      const element = (id: string) => dom.window.document.getElementById(id)!;
      const click = (id: string) => {
        assert.equal(element(id).closest('[hidden]'), null, id);
        actions.length = 0; // Ignore the setup page’s initial ready event.
        element(id).click();
        const action = parseSetupAction(actions.pop() ?? '');
        if (action?.action === 'account') setup.answerAccount(action.yes);
        else if (action?.action === 'account-back') setup.answerAccountBack();
        else assert.fail('unexpected setup action: ' + id);
      };
      setup.onChange(view => dom.window.renderSetup(view));
      const run = setup.start();
      async function until(check: (view: SetupView) => boolean) {
        // Bounded fake-clock poll as in first-run-signup-soon.test.ts.
        for (let i = 0; i < 500; i++) {
          if (check(setup.snapshot())) return;
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        assert.fail('setup stalled: ' + JSON.stringify(setup.snapshot().steps));
      }
      try {
        await until(v => v.account?.phase === 'ask');
        click('account-create');
        await until(v => v.account?.phase === 'signing-in');
        assert.deepEqual(opened, ['https://elanous.ai/members/']);
        assert.equal(navigate('https://elanous.ai/members/help'), false);
        assert.equal(navigate('https://elanous.ai/?from=members#next'), true);
        assert.equal(setup.snapshot().account?.phase, 'signup-soon');
        assert.equal(element('account-wait').hidden, true);
        const ko = lang === 'ko';
        for (const [id, label] of [
          ['soon-head', ko ? '회원가입은 곧 열립니다' : 'Sign-up opens soon'],
          ['soon-go', ko ? '계정 없이 계속' : 'Continue without an account'],
          ['soon-back', ko ? '로그인으로 돌아가기' : 'Back to sign in'],
        ]) {
          assert.equal(element(id).closest('[hidden]'), null, id);
          assert.equal(element(id).textContent, label);
        }
        assert.equal(element('soon-code').closest('[hidden]'), null);
        assert.match(element('soon-code').textContent ?? '', ko ? /특별 코드.*AI 연결/ : /special code.*Connect your AI/);
        writeFileSync(join(ctx.universeRoot, lang + '.html'), dom.serialize());
        ctx.recorder.event('signup.held', { lang, card: element('account-soon').textContent });
        if (ko) {
          click('soon-back');
          assert.equal(setup.snapshot().account?.phase, 'signing-in');
          assert.deepEqual(opened, ['https://elanous.ai/members/', 'https://elanous.ai/members/']);
          assert.equal(watching, true);
          signedIn = true;
        } else {
          click('soon-go');
        }
        await until(v => v.steps.some(s => s.id === 'account' && s.status === (ko ? 'done' : 'skipped')));
        assert.equal(watching, false);
        ctx.recorder.event('signup.finished', { lang, account: setup.snapshot().steps.find(s => s.id === 'account') });
      } finally {
        setup.dispose();
        await run;
        dom.window.close();
      }
    }
    return { ok: true };
  },
}];
