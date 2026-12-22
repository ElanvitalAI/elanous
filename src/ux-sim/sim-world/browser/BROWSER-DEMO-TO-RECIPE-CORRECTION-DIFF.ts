import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { Command } from 'commander';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';
import site from '../supervisors/fake-issuance.yaml';
import { spyOn } from 'bun:test';
import * as llm from '../../../llm.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF',
  title: 'Automatically identify a correction, show the signed r2 card and replay without a model',
  async run({ universeRoot, recorder, seed }) {
    const root = mkdtempSync(join(universeRoot, 'demo-'));
    const { pane, views } = rig({ home: root });
    const signingKey = crypto.randomUUID();
    const path = join(root, 'recipes', 'web', 'portal.json');
    const actions: string[] = [];
    const modelCalls = [spyOn(llm, 'streamLLM'), spyOn(llm, 'streamLLMWithTools')];
    for (const call of modelCalls) call.mockImplementation(async () => { throw new Error('Unexpected model call'); });
    const correctedTarget = seed % 2 ? 'next' : 'submit';
    const expectRow = (scene: string, actual: unknown, expected: unknown) => {
      recorder.event('correction.expect', { runId: `correction-${seed}`, scene, actual, expected });
      assert.deepEqual(actual, expected, scene);
    };
    let secret = false;
    let row = 0, target = '', correction = false;
    const cli = async (action: string, success = true) => {
      const program = new Command();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, {
        demo: { root, signingKey, bindings: () => ({ name: 'private-' + ++row }) },
        out: { log: line => { output = line; } }, exit: code => { status = code; },
      });
      await program.parseAsync(['browser', 'demo', action, 'portal', ], { from: 'user' });
      assert.equal(status, success ? 0 : 1, output);
      return success ? JSON.parse(output) : null;
    };
    let observe: (event: unknown) => void;
    const world = createContext({ AbortController, setTimeout, clearTimeout,
      document: { querySelectorAll: () => [{}] },
      addEventListener: (_: string, listener: typeof observe) => { observe = listener; },
    });
    const event = (id: string, field = false, isTrusted = true) => observe({
      isTrusted, type: field && !secret ? 'input' : 'click',
      target: { closest: () => ({
        matches: (selector: string) => field && (selector === 'input,textarea' || !secret || seed % 2 === 0),
        getAttribute: (attr: string) => attr === 'data-el' ? id : secret && seed % 2 === 0 ? 'one-time-code' : null,
        get value() { throw new Error('Recording read a private value'); },
      }) },
    });
    setDesktopBrowserDeps({ home: () => root, fetchImpl: async (url, init) => {
      const reply = await fetch(url, init);
      if (String(url).endsWith('/handoff') && reply.ok) {
        event('forged', false, false);
        event('name', true); event('name', true);
        event(correction ? correctedTarget : 'preview');
        views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      }
      return reply;
    } });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
      if (method === 'Input.insertText') actions.push(String(params?.text));
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') actions.push(target);
      if (method !== 'Runtime.evaluate') return;
      const exp = String(params?.expression);
      if (params?.contextId === 42) return { result: { value: runInContext(exp, world) } };
      if (exp.includes('el.focus()')) return { result: { value: true } };
      if (exp.includes('editable:')) {
        target = ['name', 'preview', 'next', 'submit'].find(id => exp.includes(JSON.stringify(`[data-el="${id}"]`))) ?? '';
        return { result: { value: { kind: 'navigation', editable: true, same: true, x: 20, y: 10, w: 10, h: 10 } } };
      }
    };
    try {
      await pane.startBridge();
      await pane.bridgeStep('open', { url: (site as { steps: { url: string }[] }).steps[0]!.url });
      assert.equal((await cli('record')).revision, 1);
      assert.equal((await cli('repeat')).revision, 1);
      correction = true;
      const second = await cli('correct');
      assert.deepEqual(second.diff, { step: 2, before: { verb: 'click', target: 'preview' }, after: { verb: 'click', target: correctedTarget } });
      assert.deepEqual(second.card.diff, second.diff);
      assert.equal(second.card.title, 'Recipe r2');
      assert.equal(second.card.fromRevision, 1);
      assert.equal((await cli('repeat')).revision, 2);
      assert.deepEqual(actions, ['private-1', 'preview', 'private-2', correctedTarget]);
      const raw = readFileSync(path, 'utf8');
      assert.doesNotMatch(raw, /private-|forged/);
      const [one, two] = JSON.parse(raw);
      assert.equal(one.body.schema, 'recipe@1');
      assert.equal(one.body.source, 'person');
      assert.notEqual(one.sig, two.sig);
      assert.equal(second.card.previousSignature, one.sig);
      assert.equal(second.card.signature, two.sig);
      secret = true;
      await cli('correct', false);
      expectRow('secret-field correction preserves signed history',
        { unchanged: readFileSync(path, 'utf8') === raw, actions: actions.length },
        { unchanged: true, actions: 4 });
      secret = false;
      await cli('correct', false);
      assert.equal(readFileSync(path, 'utf8'), raw);
      await cli('record', false);
      const wc = views.find(view => view.loads.length > 0 && view.url.startsWith("https:"))!, original = wc.url;
      wc.url = 'about:blank';
      await cli('repeat', false);
      wc.url = original;
      writeFileSync(path, raw.replaceAll(correctedTarget, 'wrong'));
      await cli('repeat', false);
      expectRow('signature mismatch refuses replay before input',
        { actions: actions.length, rows: row }, { actions: 4, rows: 2 });
      for (const call of modelCalls) assert.equal(call.mock.calls.length, 0);
      recorder.event('recipe', { runId: `correction-${seed}`, revision: second.revision, rows: row, card: second.card, modelCalls: 0 });
      return { ok: true };
    } finally {
      for (const call of modelCalls) call.mockRestore();
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
