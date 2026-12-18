import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { FirstRunSetup, parseSetupAction, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');

async function scene(path: 'cancel' | 'retry' | 'complete' | 'timeout') {
  let setupMode = true;
  let stops = 0;
  let opened = 0;
  let attempts = 0;
  let finish: () => void = () => assert.fail('no sign-in');
  const setup = new FirstRunSetup({
    platform: 'win32', uid: 0, resolveBin: () => 'elanous.cmd', isRegistered: () => true,
    health: async () => ({ up: true, baseUrl: 'http://localhost', setupMode }),
    httpGet: async () => assert.fail('unexpected download'), saveInstaller: () => assert.fail('unexpected install'),
    run: async () => { setupMode = false; return { code: 0, stdout: '' }; }, sleep: async () => {},
    readConsent: () => null, writeConsent() {}, openApp() { opened++; }, openInPane() {},
    spawnSignIn(_bin, _args, emit) {
      attempts++;
      let close!: (code: number | null) => void;
      const done = new Promise<number | null>((resolve) => { close = resolve; });
      queueMicrotask(() => emit('{"t":"choose","id":"q1","nothingFound":true,"options":[{"vendor":"codex","label":"Codex","ready":false}]}'));
      finish = () => emit('{"t":"done","ok":true,"vendor":"codex"}');
      return {
        done, stop() { stops++; close(0); },
        answer(id, value) {
          assert.equal(id, 'q1');
          assert.equal(value, 'codex');
          emit('{"t":"open-url","url":"https://example.test/login"}');
          // Native timeout kills the process without a done event.
          if (path === 'timeout') close(null);
        },
      };
    },
  });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: path === 'retry' ? 'ko' : 'en' });
      window.open = (url) => {
        const action = parseSetupAction(String(url));
        if (action?.action === 'answer') setup.answerSignIn(action.id, action.answer);
        return null;
      };
    },
  });
  const page = dom.window as unknown as { renderSetup(view: SetupView): void };
  const element = (selector: string) => dom.window.document.querySelector<HTMLElement>(selector)!;
  const cancel = element('#signin-cancel');
  const choose = () => {
    assert.equal(element('#q-choose').hidden, false);
    assert.equal(cancel.hidden, true);
    element('#choose-list button').click();
    assert.equal(element('#signin').hidden, false);
    assert.equal(element('#external-hint').hidden, false);
    assert.equal(cancel.hidden, false);
    assert.equal(cancel.textContent, path === 'retry' ? '취소 · 다른 방법' : 'Cancel · choose another way');
  };
  const unsubscribe = setup.onChange((view) => page.renderSetup(view));
  try {
    const run = setup.start();
    await tick();
    choose();
    if (path === 'cancel' || path === 'retry') {
      cancel.click();
      await tick();
      assert.equal(stops, 1);
      assert.equal(opened, 0);
      assert.equal(setup.snapshot().steps.find((s) => s.id === 'brain')?.status, 'pending');
      assert.equal(element('#signin').hidden, false);
      assert.equal(element('#q-choose').hidden, false);
      assert.equal(cancel.hidden, true);
      if (path === 'cancel') return { stops, opened };
      choose();
      assert.equal(attempts, 2);
    }
    if (path === 'timeout') {
      await tick();
      // The existing automatic retry asks again.
      choose();
      await run;
      assert.equal(element('#fix').hidden, false);
      assert.equal(element('#fix-log').hidden, false);
      assert.equal(element('#toggle-log').hidden, true);
      assert.equal(element('#fix-reason').textContent, 'Sign-in did not finish (the sign-in stopped).');
      assert.equal(opened, 0);
    } else {
      finish();
      await run;
      assert.equal(setup.snapshot().finished, true);
      assert.equal(opened, 1);
    }
    assert.equal(cancel.hidden, true);
    return { stops, opened };
  } finally {
    unsubscribe();
    setup.dispose();
    dom.window.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-SIGNIN-WAIT-NO-CANCEL', title: 'Cancel the Windows browser wait and choose again',
    async run(ctx) {
      ctx.recorder.event('signin.cancel', await scene('cancel'));
      return { ok: true };
    },
  },
  {
    id: 'WIN-SIGNIN-WAIT-NO-CANCEL-EDGES', title: 'Retry, browser completion and timeout',
    async run(ctx) {
      ctx.recorder.event('signin.edges', { retry: await scene('retry'), complete: await scene('complete'), timeout: await scene('timeout') });
      return { ok: true };
    },
  },
];
