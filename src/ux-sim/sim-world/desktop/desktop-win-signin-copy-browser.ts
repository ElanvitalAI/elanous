// DESKTOP-WIN-SIGNIN-COPY-BROWSER — first-run sign-in browser copy matches actual behavior:
//   win32 (shell.openExternal → external default browser): explains a new browser window opens + close/skip any welcome screen; no «on the right»
//   darwin (browserPane.openForPerson → built-in browser pane): keeps «on the right» copy for the built-in browser path
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { FirstRunSetup, parseSetupAction, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const mainTs = readFileSync(new URL('../../../../apps/desktop/src/main.ts', import.meta.url), 'utf8');

async function verifyPlatform(platform: 'win32' | 'darwin', language: 'en-US' | 'ko-KR') {
  let setupMode = true;
  let openedUrl = '';
  let finish: () => void = () => assert.fail('sign-in did not start');
  const setup = new FirstRunSetup({
    platform,
    uid: platform === 'win32' ? 0 : 501,
    resolveBin: () => (platform === 'win32' ? 'elanous.cmd' : '/usr/local/bin/elanous'),
    isRegistered: () => true,
    health: async () => ({ up: true, baseUrl: 'http://127.0.0.1:49152', setupMode }),
    httpGet: async () => assert.fail('unexpected download'),
    saveInstaller: () => assert.fail('unexpected install'),
    run: async () => { setupMode = false; return { code: 0, stdout: '' }; },
    sleep: async () => {},
    readConsent: () => null,
    writeConsent() {},
    openApp() {},
    openInPane(url) { openedUrl = url; },
    spawnSignIn(_bin, _args, emit) {
      let close!: (code: number | null) => void;
      const done = new Promise<number | null>((resolve) => { close = resolve; });
      queueMicrotask(() => emit('{"t":"choose","id":"q1","nothingFound":true,"options":[{"vendor":"codex","label":"Sign in with ChatGPT (Codex)","ready":false}]}'));
      finish = () => { emit('{"t":"done","ok":true,"vendor":"codex"}'); close(0); };
      return {
        done,
        stop() { close(0); },
        answer(id, value) {
          assert.equal(id, 'q1');
          assert.equal(value, 'codex');
          emit('{"t":"open-url","url":"https://auth.openai.com/oauth/authorize"}');
        },
      };
    },
  });

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: language });
      window.open = (url) => {
        const action = parseSetupAction(String(url));
        if (action?.action === 'answer') setup.answerSignIn(action.id, action.answer);
        return null;
      };
    },
  });
  const page = dom.window as unknown as { renderSetup(view: SetupView): void };
  const doc = dom.window.document;
  const el = (selector: string) => doc.querySelector<HTMLElement>(selector)!;
  const unsubscribe = setup.onChange((view) => page.renderSetup(view));
  try {
    assert.equal(setup.snapshot().browserTarget, platform === 'win32' ? 'external' : 'pane');
    const run = setup.start();
    await tick();

    assert.equal(el('#q-choose').hidden, false, `${platform}/${language}: choose card visible`);
    const chooseCopy = el('#q-choose p').textContent ?? '';
    if (platform === 'win32') {
      assert.equal(setup.snapshot().signIn?.browserTarget, 'external');
      assert.doesNotMatch(chooseCopy, /on the right|오른쪽/i, `${platform}/${language}: external browser copy must not mention on the right`);
      if (language === 'en-US') {
        assert.match(chooseCopy, /new browser window opens/i);
        assert.match(chooseCopy, /welcome screen/i);
        assert.match(chooseCopy, /close or skip/i);
      } else {
        assert.match(chooseCopy, /새 브라우저 창이 열립니다/);
        assert.match(chooseCopy, /닫거나 건너뛰세요/);
      }
    } else {
      assert.equal(setup.snapshot().signIn?.browserTarget, 'pane');
      if (language === 'en-US') {
        assert.match(chooseCopy, /browser on the right/i);
      } else {
        assert.match(chooseCopy, /오른쪽 브라우저/);
      }
    }

    el('#choose-list button').click();
    assert.equal(openedUrl, 'https://auth.openai.com/oauth/authorize');

    if (platform === 'win32') {
      assert.equal(el('#external-hint').hidden, false);
      assert.equal(el('#pane-hint').hidden, true);
      const waitCopy = el('#external-hint').textContent ?? '';
      assert.doesNotMatch(waitCopy, /on the right|오른쪽/i);
      if (language === 'en-US') {
        assert.match(waitCopy, /new browser window opens/i);
        assert.match(waitCopy, /close or skip/i);
      } else {
        assert.match(waitCopy, /새 브라우저 창이 열립니다/);
        assert.match(waitCopy, /닫거나 건너뛰세요/);
      }
    } else {
      assert.equal(el('#pane-hint').hidden, false);
      assert.equal(el('#external-hint').hidden, true);
      const waitCopy = el('#pane-hint').textContent ?? '';
      if (language === 'en-US') assert.match(waitCopy, /on the right/i);
      else assert.match(waitCopy, /오른쪽 브라우저/);
    }

    finish();
    await run;
    return { platform, language, chooseCopy };
  } finally {
    unsubscribe();
    setup.dispose();
    dom.window.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-WIN-SIGNIN-COPY-BROWSER',
    title: 'First-run sign-in copy matches external browser on Windows (with welcome-screen hint) and preserves built-in pane copy on macOS',
    async run(ctx) {
      // Drift guard: main.ts openInPane (external vs browserPane) and FirstRunSetup({ platform }) share the same `win` branch.
      const createRun = mainTs.slice(mainTs.indexOf('export function createFirstRun'));
      assert.match(createRun, /const win = process\.platform === 'win32'[\s\S]*?const platform = win \? 'win32' :[\s\S]*?new FirstRunSetup\(\{\s*\n\s*platform,/);
      assert.match(createRun, /openInPane:\s*\(url\)\s*=>\s*\{\s*\n\s*if \(win\) \{[\s\S]*?shell\.openExternal\(url\)[\s\S]*?\} else if \(!state\.browserPane\?\.openForPerson\(url\)\)/);
      const results = [
        await verifyPlatform('win32', 'en-US'),
        await verifyPlatform('win32', 'ko-KR'),
        await verifyPlatform('darwin', 'en-US'),
        await verifyPlatform('darwin', 'ko-KR'),
      ];
      ctx.recorder.event('signin.copy.browser', {
        checked: results.map((r) => `${r.platform}:${r.language}`),
        mainPlatformAligned: true,
      });
      return { ok: true };
    },
  },
];
