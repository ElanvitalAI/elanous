import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { Command } from 'commander';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RECIPE-PARAM-BINDING-SHEET-PROOF',
  title: 'Three sheet rows drive three browser executions and persist three receipts',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'demo-'));
    const { pane, views } = rig({ home: root });
    const signingKey = crypto.randomUUID();
    const path = join(root, 'recipes', 'web', 'portal.json');
    const actions: string[] = [];
    let target = '', blocked = false;
    let bindings: unknown = [{ name: 'private-1' }, { name: 'private-2' }, { name: 'private-3' }];
    const cli = async (action: string, success = true) => {
      const program = new Command();
      let output = '', status = 0;
      registerBrowserAnnotateCommand(program, {
        demo: { root, signingKey, bindings: () => bindings },
        out: { log: line => { output = line; } }, exit: code => { status = code; },
      });
      await program.parseAsync(['browser', 'demo', action, 'portal', ...(action === 'repeat' ? ['--sheet'] : [])], { from: 'user' });
      assert.equal(status, success ? 0 : 1, output);
      return success ? JSON.parse(output) : output;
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
        event('name', true);
        event('preview');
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
        if (blocked && actions.includes('private-2')) throw new Error('Synthetic CDP interruption');
        target = ['name', 'preview', 'next'].find(id => exp.includes(JSON.stringify(`[data-el="${id}"]`))) ?? '';
        return { result: { value: { kind: 'navigation', editable: true, same: true, x: 20, y: 10, w: 10, h: 10 } } };
      }
    };
    try {
      await pane.startBridge();
      await pane.bridgeStep('open', { url: (site as { steps: { url: string }[] }).steps[0]!.url });
      assert.equal((await cli('record')).revision, 1);
      const result = await cli('repeat');
      assert.deepEqual(actions, ['private-1', 'preview', 'private-2', 'preview', 'private-3', 'preview']);
      const receiptsPath = join(root, 'recipes', 'web', 'portal.runs.jsonl');
      const readReceipts = () => readFileSync(receiptsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const receipts = readReceipts();
      assert.deepEqual(receipts, result.receipts);
      assert.deepEqual(receipts.map(r => [r.row, r.completed, r.status, r.revision]),
        [[1, 2, 'ok', 1], [2, 2, 'ok', 1], [3, 2, 'ok', 1]]);
      assert.equal(new Set(receipts.map(r => r.runId)).size, 3);
      assert.doesNotMatch(readFileSync(receiptsPath, 'utf8'), /private-/);
      assert.doesNotMatch(readFileSync(path, 'utf8'), /private-|forged/);
      actions.length = 0;
      for (const invalid of [[], [{ name: 'valid' }, {}], [{ name: 42 }], { name: 'not-a-sheet' }]) {
        bindings = invalid;
        await cli('repeat', false);
        assert.deepEqual(actions, []);
        assert.equal(readReceipts().length, 3);
      }
      bindings = [{ name: 'private-1' }, { name: 'private-2' }, { name: 'private-3' }];
      blocked = true;
      assert.match(await cli('repeat', false), /Stopped at row 2, step 2/);
      assert.deepEqual(actions, ['private-1', 'preview', 'private-2']);
      assert.deepEqual(readReceipts().slice(3).map(r => [r.row, r.completed, r.status]), [[1, 2, 'ok'], [2, 1, 'failed']]);
      recorder.event('recipe-sheet', { executions: receipts.length, receipts: receipts.length, stoppedRow: 2 });
      return { ok: true };
    } finally {
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
