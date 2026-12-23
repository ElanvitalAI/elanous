import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { FirstRunSetup, parseSetupAction, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');

async function runSignInWaitCase(mode: 'cancel-and-retry' | 'browser-closed') {
  let setupMode = true;
  let stops = 0;
  let opened = 0;
  const emitters: Array<(line: string) => void> = [];

  const setup = new FirstRunSetup({
    platform: 'win32', uid: 0, resolveBin: () => 'elanous.cmd', isRegistered: () => true,
    health: async () => ({ up: true, baseUrl: 'http://localhost', setupMode }),
    httpGet: async () => assert.fail('unexpected download'), saveInstaller: () => assert.fail('unexpected install'),
    run: async () => { setupMode = false; return { code: 0, stdout: '' }; }, sleep: async () => {},
    readConsent: () => null, writeConsent() {}, openApp() { opened++; }, openInPane() {},
    spawnSignIn(_bin, _args, emit) {
      emitters.push(emit);
      let close!: (code: number | null) => void;
      const done = new Promise<number | null>((resolve) => { close = resolve; });
      queueMicrotask(() => emit('{"t":"choose","id":"q1","nothingFound":true,"options":[{"vendor":"codex","label":"Codex","ready":false}]}'));
      return {
        done,
        stop() { stops++; close(0); },
        answer(id, value) {
          assert.equal(id, 'q1');
          assert.equal(value, 'codex');
          emit('{"t":"open-url","url":"https://example.test/login"}');
          if (mode === 'browser-closed') close(null);
        },
      };
    },
  });

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'language', { value: mode === 'cancel-and-retry' ? 'ko' : 'en' });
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
  const unsubscribe = setup.onChange((view) => page.renderSetup(view));

  const chooseCodex = () => {
    assert.equal(element('#q-choose').hidden, false);
    assert.equal(cancel.hidden, true);
    element('#choose-list button').click();
    assert.equal(element('#signin').hidden, false);
    assert.equal(element('#external-hint').hidden, false);
    assert.equal(cancel.hidden, false);
    assert.equal(cancel.textContent, mode === 'cancel-and-retry' ? '취소 · 다른 방법' : 'Cancel · choose another way');
  };

  try {
    const run = setup.start();
    await tick();
    chooseCodex();

    if (mode === 'cancel-and-retry') {
      // C1 & U1: cancel stops the waiting child and returns to the provider list.
      // E1: pressing cancel twice must stop once; a late done on the cancelled child must be ignored.
      cancel.click();
      setup.answerSignIn('cancel-signin', null);
      assert.equal(stops, 1);
      await tick();
      emitters[0]!('{"t":"done","ok":true,"vendor":"codex"}');
      await tick();
      assert.equal(opened, 0);
      assert.equal(setup.snapshot().finished, false);
      assert.equal(setup.snapshot().steps.find((s) => s.id === 'brain')?.status, 'pending');
      assert.equal(element('#q-choose').hidden, false);
      assert.equal(cancel.hidden, true);

      // Re-choose and finish normally.
      chooseCodex();
      assert.equal(emitters.length, 2);
      emitters[1]!('{"t":"done","ok":true,"vendor":"codex"}');
      await run;
      assert.equal(setup.snapshot().finished, true);
      assert.equal(opened, 1);
      assert.equal(cancel.hidden, true);
      return { stops, opened, attempts: emitters.length };
    }

    // E1: browser closed before finishing (automatic retry also closes) -> Setup paused shows one Show log.
    await tick();
    chooseCodex();
    await run;
    assert.equal(opened, 0);
    assert.equal(element('#fix').hidden, false);
    assert.equal(element('#fix-log').hidden, false);
    assert.equal(element('#toggle-log').hidden, true);
    assert.equal(cancel.hidden, true);
    return { stops, opened, fixVisible: !element('#fix').hidden, singleShowLog: !element('#fix-log').hidden && element('#toggle-log').hidden };
  } finally {
    unsubscribe();
    setup.dispose();
    dom.window.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-SIGNIN-WAIT-NO-CANCEL-PROOF',
  title: 'C1 E1 U1 — Windows browser sign-in cancel returns provider list, ignores double-cancel and late done, and shows one Show log on pause',
  async run(ctx) {
    // This scene must not retain the unused process-close callback collection.
    const source = readFileSync(new URL(import.meta.url), 'utf8');
    assert.doesNotMatch(source, /const\s+closers\s*:/, 'unused close callback collection returned');
    const cancelAndRetry = await runSignInWaitCase('cancel-and-retry');
    const browserClosed = await runSignInWaitCase('browser-closed');
    ctx.recorder.event('win.signin.wait.cancel', { cancelAndRetry, browserClosed });
    return { ok: true };
  },
}];
