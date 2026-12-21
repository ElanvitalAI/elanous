import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { Command } from 'commander';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-DEMO-TO-RECIPE-PROOF',
  title: 'Demonstrate once, repeat three rows, correct a target and replay the signed revision',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'demo-'));
    const { pane, views } = rig({ home: root });
    const signingKey = crypto.randomUUID();
    const path = join(root, 'recipes', 'web', 'portal.json');
    const actions: string[] = [];
    let row = 0, target = '', correction = false;
    const cli = async (action: string, success = true) => {
      const program = new Command();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, {
        demo: { root, signingKey, bindings: () => ({ name: 'private-' + ++row }) },
        out: { log: line => { output = line; } }, exit: code => { status = code; },
      });
      await program.parseAsync(['browser', 'demo', action, 'portal', ...(action === 'correct' ? ['--step', '2'] : [])], { from: 'user' });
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
      if (method === 'Input.insertText') actions.push(String(params?.text));
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') actions.push(target);
      if (method !== 'Runtime.evaluate') return;
      const exp = String(params?.expression);
      if (params?.contextId === 42) return { result: { value: runInContext(exp, world) } };
      if (exp.includes('el.focus()')) return { result: { value: true } };
      if (exp.includes('editable:')) {
        target = ['name', 'preview', 'next'].find(id => exp.includes(JSON.stringify(`[data-el="${id}"]`))) ?? '';
        return { result: { value: { kind: 'navigation', editable: true, same: true, x: 20, y: 10, w: 10, h: 10 } } };
      }
    };
    try {
      await pane.startBridge();
      await pane.bridgeStep('open', { url: (site as { steps: { url: string }[] }).steps[0]!.url });
      assert.equal((await cli('record')).revision, 1);
      for (let i = 0; i < 3; i++) assert.equal((await cli('repeat')).revision, 1);
      correction = true;
      const second = await cli('correct');
      assert.deepEqual(second.diff, { step: 2, before: { verb: 'click', target: 'preview' }, after: { verb: 'click', target: 'next' } });
      assert.equal((await cli('repeat')).revision, 2);
      assert.deepEqual(actions, ['private-1', 'preview', 'private-2', 'preview', 'private-3', 'preview', 'private-4', 'next']);
      const raw = readFileSync(path, 'utf8');
      assert.doesNotMatch(raw, /private-|forged/);
      const [one, two] = JSON.parse(raw);
      assert.equal(one.body.schema, 'recipe@1');
      assert.equal(one.body.source, 'person');
      assert.notEqual(one.sig, two.sig);
      const wc = views.find(view => view.loads.length > 0 && view.url.startsWith("https:"))!, original = wc.url;
      wc.url = 'about:blank';
      await cli('repeat', false);
      wc.url = original;
      writeFileSync(path, raw.replaceAll('next', 'wrong'));
      await cli('repeat', false);
      assert.equal(actions.length, 8);
      recorder.event('recipe', { revision: second.revision, rows: row, diff: second.diff });
      return { ok: true };
    } finally {
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
