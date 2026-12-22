import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { Command } from 'commander';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';
import { JSDOM } from 'jsdom';
import { hostExpensePortal } from './fake-portal.js';
import limits from '../../../../graphs/policies/browser-real-device.yaml';
import { debug } from '../../../debug/log.js';
import { llmObserveAttempt } from '../../../session-runtime/llm-call-gateway.js';
import { verifyHostRecovery } from './scene-b-host.js';
import { verifyDeviceReceipts } from './scene-b-device.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SCENE-B-SIM-GREEN',
  title: 'Demonstrate once, repeat three rows, correct a target and replay the signed revision',
  async run({ universeRoot, recorder, seed }) {
    const root = mkdtempSync(join(universeRoot, 'demo-'));
    const portal = hostExpensePortal();
    const page = new JSDOM(await (await fetch(portal.url)).text(), { url: portal.url, runScripts: 'dangerously' });
    let pending = Promise.resolve();
    page.window.fetch = (url: string, init: { body: FormData }) => {
      const body = new FormData();
      for (const [key, value] of init.body.entries()) body.set(key, String(value));
      const response = fetch(url, { method: 'POST', body });
      pending = response.then(() => undefined);
      return response;
    };
    let { pane, views } = rig({ home: root });
    const signingKey = crypto.randomUUID();
    const path = join(root, 'recipes', 'web', 'portal.json');
    const actions: string[] = [];
    let row = 0, target = '', correction = false, recordingFails = false;
    let modelCalls = 0;
    const verbose = debug.isVerboseEnabled();
    debug.setVerboseEnabled(true);
    const unsubscribe = debug.registerSink({ name: 'scene-b-model-calls', emit(rec) {
      if (rec.category === 'llm.call' && rec.event === 'attempt') modelCalls++;
    } });
    const cli = async (action: string, success = true) => {
      const program = new Command();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, {
        demo: { root, signingKey, bindings: () => ({ name: 'private-' + seed + '-' + ++row }) },
        out: { log: line => { output = line; } }, exit: code => { status = code; },
      });
      await program.parseAsync(['browser', 'demo', action, 'portal', ...(action === 'correct' ? ['--step', '2'] : [])], { from: 'user' });
      await pending;
      assert.equal(status, success ? 0 : 1, output);
      return success ? JSON.parse(output) : null;
    };
    let observe: (event: unknown) => void;
    const world = createContext({ AbortController, setTimeout, clearTimeout,
      document: { querySelectorAll: () => [{}] },
      addEventListener: (_: string, listener: typeof observe) => { observe = listener; },
    });
    const event = (id: string, field = false, isTrusted = true) => observe({
      isTrusted, type: field ? 'input' : 'click',
      target: { closest: () => ({ matches: () => field, getAttribute: () => id, value: 'private-demo' }) },
    });
    setDesktopBrowserDeps({ home: () => root, fetchImpl: async (url, init) => {
      if (recordingFails && String(url).endsWith('/handoff')) return Response.json({ ok: false });
      const reply = await fetch(url, init);
      if (String(url).endsWith('/handoff') && reply.ok) {
        event('forged', false, false);
        if (!correction) { event('name', true); event('name', true); }
        event(correction ? 'next' : 'preview');
        views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      }
      return reply;
    } });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
      if (method === 'Input.insertText') {
        actions.push(String(params?.text));
        page.window.document.querySelector<HTMLInputElement>('[data-el="name"]')!.value = String(params?.text);
      }
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') {
        actions.push(target);
        page.window.document.querySelector<HTMLButtonElement>(`[data-el="${target}"]`)!.click();
      }
      if (method !== 'Runtime.evaluate') return;
      const exp = String(params?.expression);
      if (params?.contextId === 42) return { result: { value: runInContext(exp, world) } };
      if (exp.includes('el.focus()')) return { result: { value: true } };
      if (exp.includes('editable:')) {
        target = ['name', 'preview', 'next'].find(id => exp.includes(JSON.stringify(`[data-el="${id}"]`))) ?? '';
        assert.ok(page.window.document.querySelector(`[data-el="${target}"]`), 'Recipe target must exist in the hosted pack');
        return { result: { value: { kind: 'navigation', editable: true, same: true, x: 20, y: 10, w: 10, h: 10 } } };
      }
    };
    try {
      // Calibrate the observer with a synthetic invocation, then count only this scene.
      llmObserveAttempt({}, () => undefined);
      assert.equal(modelCalls, 1, 'The LLM observer must detect its positive control');
      modelCalls = 0;
      await pane.startBridge();
      await pane.bridgeStep('open', { url: portal.url });
      assert.equal((await cli('record')).revision, 1);
      for (let i = 0; i < 3; i++) assert.equal((await cli('repeat')).revision, 1);
      correction = true;
      const started = performance.now();
      const second = await cli('correct');
      assert.deepEqual(second.diff, { step: 2, before: { verb: 'click', target: 'preview' }, after: { verb: 'click', target: 'next' } });
      const correctionMs = performance.now() - started;
      const budgetMs = Math.max(1, Math.min(3600, Number(limits.B.seconds))) * 1000;
      assert.ok(Number.isFinite(budgetMs) && correctionMs <= budgetMs, 'Correction exceeded the Scene B budget');
      const beforeReplay = modelCalls;
      assert.equal((await cli('repeat')).revision, 2);
      const replayModelCalls = modelCalls - beforeReplay;
      assert.equal(replayModelCalls, 0);
      assert.deepEqual(actions, [1, 2, 3, 4].flatMap(i => [`private-${seed}-${i}`, i === 4 ? 'next' : 'preview']));
      assert.deepEqual(portal.rows, [1, 2, 3, 4].map(i => ({ name: `private-${seed}-${i}`, action: i === 4 ? 'next' : 'preview' })));
      const raw = readFileSync(path, 'utf8');
      assert.doesNotMatch(raw, /private-|forged/);
      assert.equal(JSON.parse(raw).length, 2);
      recordingFails = true;
      await cli('correct', false);
      assert.equal(readFileSync(path, 'utf8'), raw, 'Failed recording must not produce a revision');
      recordingFails = false;

      // A real bridge restart has no page/session. A persisted recipe is not proof of a usable session.
      pane.stopBridge();
      ({ pane, views } = rig({ home: root }));
      await pane.startBridge();
      await cli('repeat', false);
      assert.equal(actions.length, 8, 'Session loss must stop before entering any row');
      await pane.bridgeStep('open', { url: portal.url });
      assert.equal((await cli('repeat')).revision, 2, 'Revision must survive a bridge restart');
      assert.deepEqual(actions.slice(-2), [`private-${seed}-5`, 'next']);
      await verifyHostRecovery(root, recorder);
      await verifyDeviceReceipts(root, correctionMs, replayModelCalls);
      recorder.event('simkit.metric', { successfulRows: 3, revision: second.revision, replayModelCalls, correctionMs });
      assert.equal(portal.rows.length, 5);
      recorder.event('browser.portal.receipt', { pack: 'BROWSER-DEMO-FAKE-PORTAL-PACK', rows: portal.rows.length });
      recorder.event('browser.scene.receipt', { scene: 'B', revision: second.revision, sessionLoss: 'red', recordingFailure: 'red' });
      return { ok: true };
    } finally {
      page.window.close();
      portal.stop();
      unsubscribe();
      debug.setVerboseEnabled(verbose);
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
