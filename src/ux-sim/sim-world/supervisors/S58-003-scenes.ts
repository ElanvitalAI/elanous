import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { fileBugCard, type PlaytestDriver, type PlaytestStep } from '../../../browser-shared/browser-playtest.js';
import * as shell from '../../../platform/win-powershell-child.cjs';
import { simWorldScenarios as judgeScenes } from './JUDGE-RECEIPT-HEAD-FETCH.js';
import { simWorldScenarios as playScenes } from '../desktop/rtcu-weave-play-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenes: SimWorldScenario[] = [
  {
    id: 'unused-read-policy-export', title: 'The shell uses its policy without exposing its reader',
    async run(ctx) {
      const exports = Object.keys(shell);
      const declaration = readFileSync(new URL('../../../platform/win-powershell-child.d.cts', import.meta.url), 'utf8');
      const calls: string[] = [];
      shell.spawnWindowsPowerShell((file, args) => { calls.push(file, ...args); }, 'Get-Location', {}, undefined,
        { fs: { readFileSync() { throw new Error('missing'); }, existsSync() { return false; } }, probe: () => ({ status: 1 }) });
      const observed = { exported: exports.includes('readPolicy'), declared: /export\s+(?:declare\s+)?(?:function|const)\s+readPolicy\b/.test(declaration), invoked: calls.length > 0 && /powershell\.exe$/i.test(calls[0]!) && calls.includes('-NoProfile') };
      ctx.recorder.event('shell.policy', observed);
      return !observed.exported && !observed.declared && observed.invoked ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'shell policy reader is exposed or shell did not run');
    },
  },
  { ...judgeScenes[0]!, id: 'off-home-real-red', title: 'Inherited scene failure is not hidden by a passing home receipt' },
  {
    id: 'rtcu-weave-play-node-wiring', title: 'The canvas adds a screen action and Play runs recorded actions',
    async run(ctx) {
      const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
      const React = requirePwa('react');
      const renderer = requirePwa('react-test-renderer');
      const canvasPath = '../../../../apps/pwa/src/components/editor/GraphCanvasEditor.tsx';
      const modelPath = '../../../../apps/pwa/src/components/editor/graph-canvas-model.ts';
      const { GraphCanvasEditor } = await import(canvasPath);
      const { emptyGraph } = await import(modelPath);
      const globals = globalThis as Record<string, unknown>;
      const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame', 'SVGElement'];
      const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globals, key)]));
      const noop = () => {};
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      globals.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
      globals.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      globals.SVGElement = class {};
      globals.window = { setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), cancelAnimationFrame: (id: number) => clearTimeout(id), addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
      const createNodeMock = () => ({ closest: () => null, querySelector: () => null, querySelectorAll: () => [], contains: () => false, getRootNode: () => null, focus: noop, blur: noop, scrollTo: noop, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }), clientWidth: 1000, clientHeight: 600, offsetWidth: 1000, offsetHeight: 600, style: {} });
      let root: any;
      let current: any;
      try {
        const palette = [{ graph: 'harness', kind: 'capability', plugin: null, description: '', schema: {}, core: true }];
        await renderer.act(async () => { root = renderer.create(React.createElement(GraphCanvasEditor, { palette, client: null, initialGraph: emptyGraph('screen-scene'), onChange: (value: unknown) => { current = value; } }), { createNodeMock }); });
        const cards = root.root.findAllByProps({ 'data-el': 'weave.palette.screen-action' });
        if (cards.length !== 1) return simWorldFailure(JSON.stringify({ cards: cards.length }), 'screen action is absent from the canvas palette');
        await renderer.act(async () => { cards[0].props.onClick(); });
        const nodes = current?.graph.nodes ?? [];
        const added = nodes.find((node: any) => node.kind === 'capability' && node.extra?.requires === 'computer-use.run@1');
        ctx.recorder.event('canvas.screen-action', { nodes });
        if (!added) return simWorldFailure(JSON.stringify({ nodes }), 'the palette did not add a computer-use node');
        const yaml = readFileSync(new URL('../../../graph-v2/play/fixtures/weave-screen-action.yaml', import.meta.url), 'utf8');
        const recordings = parseScreenRecordings(readFileSync(new URL('../../../graph-v2/play/fixtures/weave-screen-action.screen.json', import.meta.url), 'utf8'));
        const played = await playWeave({ yaml, root: join(ctx.universeRoot, `wiring-${ctx.engine}-${ctx.seed}`), screenRecordings: recordings });
        if (!played.ok) return simWorldFailure(JSON.stringify({ error: played.error }), 'recorded Play failed');
        const panelPath = '../../../../apps/pwa/src/components/editor/WeavePlayPanel.tsx';
        const { WeavePlayOutputs } = await import(panelPath);
        await renderer.act(async () => { root.unmount(); root = renderer.create(React.createElement(WeavePlayOutputs, { outputs: played.play.outputs })); });
        const badges = root.root.findAllByProps({ 'data-el': 'weave.play.output.screen-action.badge' });
        const live = root.root.findAllByProps({ 'data-el': 'weave.play.output.screen-action.live' });
        const panel = { badges: badges.map((b: any) => b.props['data-badge']), locked: live.map((b: any) => b.props.disabled) };
        ctx.recorder.event('play.screen-panel', panel);
        if (!panel.badges.length || panel.badges.some((badge: string) => badge !== 'plan-preview') || panel.locked.length !== panel.badges.length || panel.locked.some((locked: boolean) => !locked)) return simWorldFailure(JSON.stringify(panel), 'Play outputs did not reach the panel with the live gate locked');
      } finally {
        if (root) await renderer.act(async () => root.unmount());
        await Bun.sleep(850);
        for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; }
      }
      return playScenes[0]!.run(ctx);
    },
  },
  { ...playScenes[0]!, id: 'rtcu-weave-play-node-e2e', title: 'Recorded screen actions run through Weave Play' },
  {
    id: 'recipe-step-cap-card', title: 'An overlong recipe produces a cap card without running steps',
    async run(ctx) {
      const origin = 'http://127.0.0.1';
      const steps: PlaytestStep[] = [{ kind: 'open', url: origin }, { kind: 'click', selector: '#first' }, { kind: 'click', selector: '#second' }, { kind: 'click', selector: '#third' }];
      const calls: string[] = [];
      const driver: PlaytestDriver = { async reset() { calls.push('reset'); }, async step(s) { calls.push(s.kind); }, async view() { calls.push('view'); return { url: origin, title: '', text: '' }; } };
      const card = await fileBugCard(driver, { title: 'Recipe exceeds limit', steps, expect: { kind: 'title-is', value: 'Ready' } }, { origins: [origin], maxSteps: 2 });
      ctx.recorder.event('recipe.cap', { card, calls });
      return !('refused' in card) && card.status === 'cap-reached' && card.actual.includes('상한 도달 · step 3/4') && calls.length === 0
        ? { ok: true } : simWorldFailure(JSON.stringify({ card, calls }), 'recipe cap did not stop the run with a cap card');
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [...scenes, {
  id: 'S58-003-SCENES', title: 'Walk the available repaired finding scenes',
  async run(ctx) {
    for (const scene of scenes) {
      const result = await scene.run(ctx);
      if (!result.ok) return simWorldFailure(JSON.stringify({ scene: scene.id, diff: result.diff }), result.reason);
    }
    return { ok: true };
  },
}];
