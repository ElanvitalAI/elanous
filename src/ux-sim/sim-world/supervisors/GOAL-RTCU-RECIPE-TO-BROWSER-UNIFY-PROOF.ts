import { strict as assert } from 'node:assert';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { UnifiedRecipeHost } from '../../../graph-runner/capability-providers/unified-recipe.js';
import type { SimWorldScenario } from '../types.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger } from '../desktop/rtcu-native-execute-through-gate.js';
import { permissions, winHelper } from '../desktop/GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF.js';
import site from './fake-issuance.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-RECIPE-TO-BROWSER-UNIFY-PROOF',
  title: 'One recipe@1 replays web, RTCU screen and web in order; mismatch stops the tail',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'mixed-recipe-'));
    const { pane } = rig({ home: root });
    const signingKey = randomUUID();
    const url = (site as { steps: { url: string }[] }).steps[0]!.url;
    const actions: string[] = [];
    let title = 'Ready', approved = true;
    let cancelOnApproval: AbortController | undefined;
    const brain = supervisedBrain(root);
    const ledger = screenLedger(join(root, 'screen.jsonl'));
    const body = { schema: 'recipe@1', kind: 'web', name: 'portal', source: 'person',
      origin: new URL(url).origin, revision: 1, steps: [{ verb: 'click', target: 'preview' }] };
    const dir = join(root, 'recipes', 'web');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'portal.json'), JSON.stringify([{ body,
      sig: createHmac('sha256', signingKey).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex') }]));
    const store = createRecipeStore(join(root, 'screen'), signingKey);
    const app = brain.session.targetApp;
    const target = { layer: 'ax' as const, role: 'button', name: 'Continue' };
    const screen = { key: recipeKey('Continue task', app), goal: 'Continue task', target_app: app,
      revision: 1, steps: [{ verb: 'click' as const, target, expect: { title: 'Ready' } }], done: { title: 'Done' } };
    assert.equal(store.save({ ...screen, id: recipeId(screen) }), true);
    const host: UnifiedRecipeHost = {
      sequence: { schema: 'recipe@1', name: 'mixed', steps: [
        { kind: 'web', name: 'portal' }, { kind: 'screen', key: screen.key }, { kind: 'web', name: 'portal' },
      ] },
      browser: { deps: { root, signingKey } },
      screen: { store, scenario: 'mixed', now: Date.now,
        planner: async () => { throw Error('Replay must not plan'); },
        driver: { mode: 'drive',
          observe: async () => { throw Error('Native replay must not use simulated observations'); },
          perform: async () => { throw Error('Native replay must pass the input gate'); },
        },
        windows: { runId: 'mixed-proof', allowedApps: [app], signal: new AbortController().signal,
          approve: async () => { cancelOnApproval?.abort(); return approved; },
          host: { ...brain.host, brain: brain.host.bind, ledger: ledger.writer, windows: {
            spawnWin: () => winHelper({ secure: false, elevated: false }), winPermissions: permissions,
            executionParts: () => ({ ledger: { canWrite: () => true }, supervisor: brain.host.supervisor, inputEngine: brain.session }),
          } },
          runtime: { signer: 'A'.repeat(40), modulePath: 'C:\\Runtime\\UIAutomationClient.dll', probe: {
            env: { ProgramFiles: 'C:\\Programs' }, run(_file, args, env) {
              const script = args.at(-1)!;
              if (script.includes('$PSVersionTable')) return { code: 0, stdout: '7.5.0' };
              if (!script.includes('Add-Type')) return { code: 0, stdout: 'A'.repeat(40) };
              assert.equal(JSON.parse(env!.ELN_UIA_TARGET!).button, target.name);
              assert.ok(script.includes('InvokePattern]::Pattern).Invoke()'));
              if (title !== 'Unexpected') { actions.push('screen'); title = 'Done'; }
              return { code: 0, stdout: JSON.stringify(title) };
            },
          } },
        },
      },
    };
    setDesktopBrowserDeps({ home: () => root });
    FakeWc.hook = (method, params) => {
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') actions.push('web');
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('editable:'))
        return { result: { value: { kind: 'navigation', same: true, x: 20, y: 10, w: 10, h: 10 } } };
    };
    const invoke = createComputerUseProvider(host);
    const context = { runId: 'mixed-proof', graphId: host.sequence.name, nodeId: screen.key, input: { recipe: 'mixed' }, outputs: {} };
    try {
      await pane.startBridge();
      await pane.bridgeStep('open', { url });
      const result = await invoke(context);
      assert.equal(result.outcome, 'done', JSON.stringify(result));
      assert.deepEqual(actions, ['web', 'screen', 'web']);
      assert.deepEqual((result.result as { lines: string[] }).lines, actions);
      assert.deepEqual(store.reactions().map(r => [r.path, r.modelCalls]), [['recipe', 0]]);
      assert.deepEqual(ledger.rows.map(r => r.phase), ['begin', 'applied']);
      actions.length = 0;
      approved = false;
      assert.equal((await invoke(context)).outcome, 'needs-human');
      assert.deepEqual(actions, ['web']);
      assert.equal(ledger.rows.length, 2);
      approved = true;
      actions.length = 0;
      cancelOnApproval = new AbortController();
      assert.equal((await invoke({ ...context, signal: cancelOnApproval.signal })).outcome, 'failed');
      assert.deepEqual(actions, ['web']);
      assert.equal(ledger.rows.length, 2);
      cancelOnApproval = undefined;
      actions.length = 0;
      title = 'Unexpected';
      assert.equal((await invoke(context)).outcome, 'failed');
      assert.deepEqual(actions, ['web']);
      actions.length = 0;
      assert.equal((await invoke({ ...context, input: { recipe: 'unapproved' } })).outcome, 'rejected');
      assert.deepEqual(actions, []);
      const abort = new AbortController();
      abort.abort();
      assert.equal((await invoke({ ...context, signal: abort.signal })).outcome, 'failed');
      assert.deepEqual(actions, []);
      // A missing signed RTCU recipe stops at the boundary; browser signature failure stops before RTCU.
      const savedLoad = store.load;
      store.load = () => null;
      assert.equal((await invoke(context)).outcome, 'rejected');
      assert.deepEqual(actions, ['web']);
      store.load = savedLoad;
      actions.length = 0;
      title = 'Ready';
      writeFileSync(join(dir, 'portal.json'), '[]');
      assert.equal((await invoke(context)).outcome, 'failed');
      assert.deepEqual(actions, []);
      recorder.event('mixed-recipe', { completed: ['web', 'screen', 'web'], mismatchStopsTail: true, nativeGate: true, modelCalls: 0 });
      return { ok: true };
    } finally {
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
