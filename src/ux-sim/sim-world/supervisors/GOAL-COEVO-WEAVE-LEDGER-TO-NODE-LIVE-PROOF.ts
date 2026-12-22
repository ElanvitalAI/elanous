import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { browserWindowRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import type { ScreenHand } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COEVO-WEAVE-LEDGER-TO-NODE-LIVE-PROOF',
  title: 'One live screen run opens its own Weave node from the browser menu',
  async run(ctx) {
    const { electron, win, dialogs } = browserWindowRig({ home: ctx.universeRoot, dialogResponse: 0 });
    let copied = '';
    electron.clipboard.writeText = text => { copied = text; };
    let actions = 0;
    let hand: ScreenHand | undefined = {
      allowedApps: ['FixtureScreen'],
      capture: async () => ({ app: 'FixtureScreen', width: 1, height: 1, pixels: new Uint8Array(4), regions: [] }),
      perform: async () => { actions++; return 'done'; },
    };
    const pane = new BrowserPane(win, electron, () => {}, ctx.universeRoot, undefined,
      { has: async () => ({ username: false, password: false }), read: async () => ({}) },
      undefined, undefined, undefined, undefined, undefined, () => hand);
    try {
      assert.equal(pane.menuTemplate().some(item => item.label?.startsWith('Screen run ')), false);
      const result = await pane.bridgeStep('recipe', { runId: 'live-screen', recipe: JSON.stringify({
        name: 'screen-review', questions: { ready: { type: 'noul' } },
        steps: [{ layer: 'screen', target: 'send-button' }],
      }) });
      assert.equal(result.outcome, 'done');
      assert.equal(actions, 1);
      const run = pane.menuTemplate().find(item => item.label === 'Screen run live-screen');
      const nodes = run?.submenu?.find(item => item.label === 'Make Weave')?.submenu;
      assert.equal(nodes?.length, 1);
      nodes![0].click!();
      await Promise.resolve();
      const opened = dialogs.at(-1) as { message: string; detail?: string };
      assert.match(opened.message, /^Weave node step-/);
      assert.match(opened.detail!, /Screen run: live-screen/);
      const graph = parse(copied);
      assert.equal(graph.nodes.length, 1);
      assert.equal(graph.nodes[0].type, 'hitl');
      assert.equal(graph.nodes[0].hitl.options[1].default, true);
      assert.equal(actions, 1, 'Opening a proposal must not replay screen input');
      ctx.recorder.event('screen.weave.node-opened', { runId: 'live-screen', node: graph.nodes[0].id, actions });
      // A later empty/refused run must not keep offering the previous run's node.
      hand = undefined;
      await pane.bridgeStep('recipe', { runId: 'empty-screen', recipe: JSON.stringify({
        name: 'screen-review', questions: { ready: { type: 'noul' } }, steps: [{ layer: 'screen', target: 'send-button' }],
      }) });
      const empty = pane.menuTemplate().find(item => item.label === 'Screen run empty-screen');
      assert.equal(empty?.submenu?.some(item => item.label === 'Make Weave'), false);
      assert.equal(empty?.submenu?.[0].enabled, false);
      return { ok: true };
    } finally { pane.stopBridge(); pane.hide(); }
  },
}];
