import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  aiListFromJson, detectSetupState, FirstRunSetup, firstRunPolicy, setupModeOpensApp,
  type SetupConsent, type SetupDeps, type SetupView,
} from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const baseUrl = `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`;
const unused = (): never => { throw new Error('Unexpected external operation'); };

function windows() {
  let consent: SetupConsent = { account: 'not-now' };
  let setupMode = true;
  const opened: string[] = [];
  const attempts: string[][] = [];
  const deps: SetupDeps = {
    platform: 'win32', uid: 0, resolveBin: () => 'elanous.exe', isRegistered: () => true,
    health: async () => ({ up: true, baseUrl, setupMode }),
    readConsent: () => consent, writeConsent: (value) => { consent = value; },
    openApp: (url) => { opened.push(url); },
    httpGet: unused, saveInstaller: unused, openInPane: unused, run: unused, sleep: async () => {},
    runDaemonHost: async () => { setupMode = false; return { code: 0, stdout: '' }; },
    spawnSignIn: unused,
  };
  async function run(reason: string, again = false) {
    const setup = new FirstRunSetup({
      ...deps, ...(again ? { signInArgs: firstRunPolicy().signIn.againArgs } : { aiList: true }),
      // An older CLI without the provider list falls back to the interactive subscription questions.
      runCli: async (args) => {
        assert.deepEqual([...args], ['ai', '--json']);
        return { code: 1, stdout: "unknown command 'ai'" };
      },
      spawnSignIn: (_bin, args, emit) => {
        attempts.push([...args]);
        const done = Promise.resolve().then(() => {
          emit(JSON.stringify({ t: 'brain', usable: reason === 'already-set' }));
          if (reason === 'no-subscription') emit('{"t":"line","text":"Then run `elanous onboarding sign-in` again."}');
          emit(JSON.stringify({ t: 'done', ok: reason === 'already-set' || reason === 'connected', reason }));
          return 0;
        });
        return { done, stop() {}, answer: unused };
      },
    });
    setup.onChange((view) => assert.doesNotMatch(JSON.stringify(view), /elanous onboarding sign-in/));
    await setup.start();
    assert.doesNotMatch(setup.logText().join('\n'), /elanous onboarding sign-in/);
    return setup.snapshot();
  }
  return { run, opened, attempts, consent: () => consent, state: async () => (await detectSetupState(deps)).state };
}

function render(view: SetupView, language: string) {
  const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(win) {
    win.open = () => null;
    Object.defineProperty(win.navigator, 'language', { value: language });
  } });
  try {
    (dom.window as unknown as { renderSetup(v: SetupView): void }).renderSetup(view);
    const node = (id: string) => dom.window.document.getElementById(id)!;
    return { options: node('ai-options').textContent, title: node('now').textContent, retry: !node('fix').hidden && node('fix-btn').textContent,
      details: Array.from(dom.window.document.querySelectorAll('.what'), (el) => el.textContent).join(' ') };
  } finally { dom.window.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-WIN-SIGNIN-DEAD-END',
    title: 'Windows opens once without a subscription and keeps the setup-mode daemon',
    async run(ctx) {
      const pc = windows();
      const view = await pc.run('no-subscription');
      assert.equal(view.finished, true);
      assert.deepEqual(view.steps.map((s) => [s.id, s.status]), [['brain', 'skipped'], ['open', 'done']]);
      assert.equal(setupModeOpensApp(pc.consent()), true);
      assert.deepEqual(pc.opened, [baseUrl]);
      const state = await pc.state();
      assert.equal(state, 'needs-brain');
      const en = render(view, 'en-US');
      assert.equal(en.title, 'Elanous is ready');
      assert.match(en.details, /Settings › AI/);
      assert.match(render(view, 'ko-KR').details, /설정 › AI/);
      const aiList = aiListFromJson(JSON.stringify({ providers: [], plan: { continueTo: 'no-ai',
        options: [{ title: 'GLM', how: 'Run `elanous onboarding sign-in glm`' }] } }));
      assert.ok(aiList);
      const options = render({ ...view, aiList }, 'en-US').options ?? '';
      assert.match(options, /Settings › AI/);
      assert.doesNotMatch(options, /elanous onboarding sign-in/);
      ctx.recorder.event('desktop.app-ready', { state, opens: pc.opened.length, finished: view.finished });
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-WIN-SIGNIN-DEAD-END-EDGES',
    title: 'Retry after stop, preserve existing AI, connect later on the same daemon URL',
    async run(ctx) {
      for (const reason of ['stopped', 'declined-paid', 'offline']) {
        const pc = windows();
        const view = await pc.run(reason);
        const page = render(view, 'en');
        assert.equal(page.title, 'Setup paused');
        assert.equal(page.retry, 'Choose again');
        assert.equal(view.finished, false);
        assert.deepEqual(pc.opened, []);
        assert.equal(pc.consent().ai, undefined);
        if (reason !== 'offline') assert.equal(pc.attempts.length, 1);
      }
      const existing = windows();
      const ready = await existing.run('already-set');
      assert.equal(ready.steps[0]?.detail, 'Already connected');
      assert.equal(ready.finished, true);
      assert.deepEqual(existing.opened, [baseUrl]);

      const pc = windows();
      await pc.run('no-subscription');
      assert.equal(pc.consent().ai, 'none');
      const connected = await pc.run('connected', true);
      assert.ok(pc.attempts.at(-1)?.includes('--again'));
      assert.equal(connected.steps[0]?.status, 'done');
      assert.deepEqual(pc.consent(), { account: 'not-now' });
      const state = await pc.state();
      assert.equal(state, 'healthy');
      assert.deepEqual(pc.opened, [baseUrl, baseUrl]);
      ctx.recorder.event('desktop.sign-in.edges', { state, opens: pc.opened.length });
      return { ok: true };
    },
  },
];
