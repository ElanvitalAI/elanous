import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ScreenHand } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { bridgeDiscoveryPath } from '../../../../apps/desktop/src/browser-bridge.js';
import { DESKTOP_FEATURES } from '../../../../apps/desktop/src/shell/feature-list.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { recipePage } from '../../../../apps/desktop/src/browser-recipe-test-fixture.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { parseRecipe, type Recipe } from '../../../decide/recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-BROWSER-SCREEN-HANDOFF',
  title: 'Replay an upload through the OS file dialog and back',
  async run(ctx) {
    // Linux SimKit runs under unshare -rn with lo down. Enable only the isolated namespace's
    // loopback for the authenticated bridge. The namespace disappears with the runner.
    if (process.platform === 'linux' && !networkInterfaces().lo) {
      const devices = readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2);
      if (devices.length === 1 && devices[0]?.trim().startsWith('lo:')) {
        execFileSync('ip', ['link', 'set', 'lo', 'up'], { stdio: 'ignore' });
      }
    }
    const runId = 'upload';
    // The ledger the desktop writes for this run (BrowserPane.bridgeStep → screen-ledger/<runId> beside the bridge file).
    const ledgerRoot = join(dirname(bridgeDiscoveryPath(ctx.universeRoot, 'browser-bridge.json')), 'screen-ledger');
    const ledger = { rows: () => createScreenLedger({ dir: join(ledgerRoot, runId) }).rows() };
    const file = join(ctx.universeRoot, 'upload.txt');
    writeFileSync(file, 'attachment');
    const calls: string[] = [];
    let dialog = false, credential = false, captures = 0, selected = '';
    const recipe = parseRecipe(JSON.stringify({
      name: 'upload', questions: { ready: { type: 'noul' } },
      steps: [{ layer: 'dom', target: { 'data-el': 'attach' } }, { layer: 'screen', target: 'choose-file' },
        { layer: 'dom', target: { 'data-el': 'send' } }],
    }));
    // The first run holds at its first click until the rival request has been answered (one controller per run).
    let reached!: () => void, release!: () => void;
    const atFirstClick = new Promise<void>(resolve => { reached = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let firstClick = false;
    // Run the desktop's registered window hook. Only Electron, CDP and the OS device are simulated.
    const { electron, win } = browserWindowRig({ dialogResponse: 0 });
    let device: ScreenHand | undefined;
    const runtime = createShellContext({
      browserScreenHand: () => device,
      electron: { ...electron, app: { getPath: () => ctx.universeRoot, getVersion: () => '0.0.0' },
        Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, ipcMain: { handle() {} } } as unknown as ElectronMainRuntime,
      platform: 'darwin', paths: { distDir: ctx.universeRoot, appIconPath: '' },
    });
    Object.assign(runtime.ctx.state, { window: win, hostWindow: win, appView: win.contentView });
    const browserFeature = DESKTOP_FEATURES.find(feature => feature.id === 'browser');
    assert.ok(browserFeature);
    browserFeature.register(runtime.ctx);
    const startup = runtime.registry.windowCreated.find(entry => entry.area === 'Browser panel');
    assert.ok(startup);
    await startup.hook();
    const pane = runtime.ctx.state.browserPane;
    assert.ok(pane);
    const actions: string[] = [];
    const login = recipePage(pane, ctx.universeRoot, actions);
    const previous = FakeWc.hook;
    FakeWc.hook = (method, params, wc) => {
      const answer = login(method, params, wc);
      if (answer) return answer;
      if (method === 'Runtime.evaluate') {
        const expression = String(params?.expression);
        const attach = expression.includes(JSON.stringify('[data-el="attach"]'));
        if (attach || expression.includes(JSON.stringify('[data-el="send"]'))) {
          return { result: { value: { x: attach ? 10 : 20, y: 5, w: 8, h: 4, same: true, kind: 'navigation' } } };
        }
      }
      if (method !== 'Input.dispatchMouseEvent' || params?.type !== 'mouseReleased') return;
      assert.equal(dialog, false);
      dialog = params.x === 10;
      calls.push(dialog ? '[data-el="attach"]' : '[data-el="send"]');
      if (!dialog) assert.equal(selected, 'attachment');
      if (firstClick) { firstClick = false; reached(); return held.then(() => ({})); }
    };
    const hand: ScreenHand = { allowedApps: ['File Dialog'], capture: async () => {
      captures++;
      return { app: 'File Dialog', width: 1, height: 1, pixels: new Uint8Array(4),
        regions: credential ? [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }] : [] };
    }, perform: async target => {
      calls.push(target);
      if (target === 'choose-file') {
        assert.equal(dialog, true);
        selected = readFileSync(file, 'utf8');
        dialog = false;
      }
      return 'done';
    } };
    // The desktop's real loopback door: BrowserPane.startBridge → POST /v1/browser/recipe with the bridge token →
    // BrowserPane.bridgeStep → browserBridgeAction → the recipe provider.
    const discovery = (pane as unknown as { bridge: { discovery: { port: number; token: string } } }).bridge.discovery;
    const bridge = { discovery, stop: () => pane.stopBridge() };
    const invoke = async (plan: Recipe) => {
      const response = await fetch(`http://127.0.0.1:${bridge.discovery.port}/v1/browser/recipe`, {
        method: 'POST', headers: { authorization: `Bearer ${bridge.discovery.token}` },
        body: JSON.stringify({ runId, spaceMember: 'buyer', recipe: JSON.stringify(plan) }),
      });
      const reply = await response.json() as { ok: boolean; outcome?: string; evidence?: Record<string, unknown> };
      if (!reply.ok) throw new Error(`bridge refused the recipe: ${JSON.stringify(reply)}`);
      return reply;
    };

    try {
      await pane.agentAction('open', { url: 'https://shop.example/' });
      await pane.agentAction('open', { spaceMember: 'buyer', url: 'https://login.example/' });
      // OP decision 12-19 (contract stop line: real OS input only behind RTCU-NATIVE-SCREEN-LEDGER): a desktop whose host
      // gave no OS hand replays DOM steps to the end, stops at the first screen step for a person and writes no screen row.
      const domOnly = await invoke({ ...recipe, name: 'dom-only', steps: [{ layer: 'dom', target: { 'data-el': 'attach' } }] });
      assert.equal(domOnly.outcome, 'done');
      assert.equal(domOnly.evidence?.card, 'dom 1 · screen 0');
      dialog = false;
      calls.length = 0;
      const handless = await invoke(recipe);
      assert.equal(handless.outcome, 'needs-human');
      assert.equal(handless.evidence?.stopReason, 'blocked');
      assert.deepEqual(handless.evidence?.steps, [{ layer: 'dom', target: { 'data-el': 'attach' } }]);
      assert.deepEqual(calls, ['[data-el="attach"]']);
      assert.equal(captures, 0);
      assert.deepEqual(ledger.rows(), []);
      ctx.recorder.event('recipe.handless', { runId, outcome: handless.outcome, steps: handless.evidence?.steps, rows: 0 });
      dialog = false;
      calls.length = 0;
      device = hand;
      firstClick = true;
      const pending = invoke(recipe);
      // A refused first request must fail the scene, not hold it.
      await Promise.race([atFirstClick, pending]);
      const rival = await invoke({ ...recipe, steps: [{ layer: 'screen', target: 'rival' }] });
      release();
      assert.equal(rival.outcome, 'rejected');
      assert.equal(rival.evidence?.stopReason, 'controller busy');
      const upload = await pending;
      ctx.recorder.event('recipe.upload', upload.evidence);
      assert.equal(upload.outcome, 'done');
      assert.deepEqual(calls, ['[data-el="attach"]', 'choose-file', '[data-el="send"]']);
      assert.equal(captures, 1);
      assert.equal(upload.evidence?.card, 'dom 2 · screen 1');
      assert.deepEqual(upload.evidence?.events, [
        { runId: 'upload', type: 'boundary', from: 'dom', to: 'screen' },
        { runId: 'upload', type: 'boundary', from: 'screen', to: 'dom' },
      ]);
      assert.deepEqual(upload.evidence?.steps, [
        { layer: 'dom', target: { 'data-el': 'attach' } }, { layer: 'screen', target: 'choose-file' },
        { layer: 'dom', target: { 'data-el': 'send' } },
      ]);
      assert.deepEqual(ledger.rows().map(r => [r.line, r.result]), [['choose-file', 'pending'], ['choose-file', 'done']]);

      const saved = join(ctx.universeRoot, 'recorded.json');
      writeFileSync(saved, JSON.stringify({ ...recipe, steps: upload.evidence?.steps }));
      const replay = parseRecipe(readFileSync(saved, 'utf8'));
      // Replay the stored recipe as recorded (every step, no filtering): the screen step runs once through the ledger and
      // each DOM step reaches the page by its data-el with zero screen calls.
      actions.length = calls.length = captures = 0;
      const before = ledger.rows().length;
      const result = await invoke(replay);
      assert.equal(result.outcome, 'done');
      assert.equal(result.evidence?.runId, 'upload');
      assert.deepEqual(replay.steps, upload.evidence?.steps);
      assert.deepEqual(result.evidence?.steps, upload.evidence?.steps);
      assert.equal(result.evidence?.card, 'dom 2 · screen 1');
      assert.deepEqual(calls, ['[data-el="attach"]', 'choose-file', '[data-el="send"]']);
      assert.equal(captures, 1);
      // Only the screen step wrote ledger rows (pending → done); the DOM steps added none.
      assert.deepEqual(ledger.rows().slice(before).map(r => [r.line, r.result]), [['choose-file', 'pending'], ['choose-file', 'done']]);
      ctx.recorder.event('recipe.dom-replay', { runId, calls: [...calls], captures });

      const fallback = await invoke({ ...recipe, name: 'missing-control', steps: [{ layer: 'dom', target: { 'data-el': 'absent' } }] });
      assert.equal(fallback.evidence?.card, 'dom 0 · screen 1');
      assert.deepEqual(fallback.evidence?.events, [{ runId: 'upload', type: 'dom-missing', index: 0 }]);
      assert.equal(ledger.rows().at(-1)?.reason, 'dom-missing');
      credential = true;
      const refused = await invoke({ ...recipe, name: 'credential-refusal', steps: [{ layer: 'screen', target: 'login' }] });
      assert.equal(refused.outcome, 'needs-human');
      assert.equal(refused.evidence?.stopReason, 'vault');
      assert.deepEqual(calls, ['[data-el="attach"]', 'choose-file', '[data-el="send"]', 'absent']);
      assert.deepEqual(actions, ['click:login.example', 'click:login.example', 'read:site:login.example:password', 'fill:login.example']);
      ctx.recorder.event('recipe.page-actions', { actions });
      const blocked = ledger.rows().filter(r => r.result === 'blocked');
      assert.deepEqual(blocked.map(r => [r.reason, r.masked?.[0]?.reason]), [['credential', 'password']]);
      ctx.recorder.event('recipe.refused', { runId, blocked, fallback: fallback.evidence });
      device = undefined;
      const rowsBefore = ledger.rows();
      const capturesBefore = captures;
      const withdrawn = await invoke({ ...recipe, name: 'withdrawn-hand', steps: [{ layer: 'screen', target: 'choose-file' }] });
      assert.equal(withdrawn.outcome, 'needs-human');
      assert.equal(withdrawn.evidence?.stopReason, 'blocked');
      assert.equal(captures, capturesBefore);
      assert.deepEqual(ledger.rows(), rowsBefore);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Browser recipe handoff failed');
    } finally {
      FakeWc.hook = previous;
      bridge.stop();
    }
  },
}];
