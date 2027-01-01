// RTCU-WEAVE-PLAY-NODE (0.4.18 · 내부 문서 `REALTIME-COMPUTER-USE` §3e) — the weave «화면 행동» node under ▶ Play.
//
// The scene enters through the daemon's Play engine (`playWeave`) on a test-universe weave whose nodes require
// `computer-use.run@1`. The sim world replays a recorded brain through the real RTCU-CAPABILITY-ADAPTER provider (dry-run ·
// tokens 0 · no OS client). Everything asserted is read back from the returned PlayResult, the Play detail and the
// runner's own run ledger — never from a fixture projection:
//   C1/U1 outputs = the recorded command lines (terminal) ⊕ the observed frame (design thumbnail), «계획 미리보기» ·
//         costUsd 0 · live LLM 0 · `freefall_act` 0 · ledger evidence mode dry-run.
//   E1   no recording → pending (needs-human) · partial Play (`from`) · live target_app swap (set vars) · live universe
//         refused · a recording with injected input is refused before replay.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { playDir, playWeave, type PlayWeaveOutcome } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings, SCREEN_ACTION_CONTRACT } from '../../../graph-v2/play/screen-recording.js';
import type { PlayOutput } from '../../../nexus/api/weave-play-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const screen = (o: PlayOutput) => o.contract === SCREEN_ACTION_CONTRACT;
const badge = (o: PlayOutput) => o.kind === 'json' ? String((JSON.parse(o.body) as { badge?: unknown }).badge) : 'plan-preview';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-WEAVE-PLAY-NODE',
  title: 'Weave screen-action node: ▶ Play replays a recorded dry-run through the adapter — plan preview, 0원, input 0',
  async run(ctx) {
    const yaml = readFileSync(join(FIX, 'weave-screen-action.yaml'), 'utf8');
    const recordings = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    const doc = parseYaml(yaml) as { graph: { id: string }; nodes: { id: string; requires?: string; with: { target_app: string } }[] };
    const nodes = doc.nodes.filter(n => n.requires === SCREEN_ACTION_CONTRACT);
    const [first, second] = nodes;
    if (!first || !second) return simWorldFailure(`screen-action nodes: ${nodes.length}`, 'fixture weave needs two screen-action nodes');
    const root = join(ctx.universeRoot, `rtcu-weave-${ctx.engine}-${ctx.seed}`);
    const unused = recordings.find(r => !nodes.some(n => n.with.target_app === r.targetApp))!;
    const play = (extra: Partial<Parameters<typeof playWeave>[0]> = {}): Promise<PlayWeaveOutcome> =>
      playWeave({ yaml, root, screenRecordings: recordings, by: 'sim-scene', ...extra });

    // C1 — exercise the shipped palette model and editor, including the actual click handler.
    const { screenActionCard, addScreenActionNode, screenActionBadges, liveRunGate } = pwa('./src/components/editor/weave-play-model.ts');
    const { emptyGraph } = pwa('./src/components/editor/graph-canvas-model.ts');
    const card = screenActionCard([{ kind: 'capability' }]);
    assert.equal(screenActionCard([]), null, 'screen-action card absent without capability');
    assert.deepEqual({ label: card?.label, kind: card?.kind, requires: card?.requires },
      { label: '화면 행동', kind: 'capability', requires: SCREEN_ACTION_CONTRACT }, 'screen-action palette card');
    const added = addScreenActionNode(emptyGraph('scene'), card);
    assert.deepEqual(added.graph.nodes.map((n: any) => ({ kind: n.kind, extra: n.extra })),
      [{ kind: 'capability', extra: { requires: SCREEN_ACTION_CONTRACT, input: { goal: '', target_app: '' } } }], 'screen-action insertion');
    const { createElement } = pwa('react');
    const { act, create } = pwa('react-test-renderer');
    const { GraphCanvasEditor } = pwa('./src/components/editor/GraphCanvasEditor.tsx');
    const globals = globalThis as Record<string, any>;
    const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame'];
    const previous = Object.fromEntries(keys.map(key => [key, globals[key]]));
    const noop = () => {};
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
    globals.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    globals.window ??= { requestAnimationFrame: globals.requestAnimationFrame, cancelAnimationFrame: clearTimeout, addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
    let editor: any;
    try {
      await act(async () => { editor = create(createElement(GraphCanvasEditor, { palette: [{ kind: 'capability' }], client: { getRunGraphs: async () => ({ graphs: [] }) }, initialGraph: emptyGraph('scene') })); });
      const buttons = editor.root.findAllByProps({ 'data-el': 'weave.palette.screen-action' });
      assert.equal(buttons.length, 1, 'rendered screen-action palette button');
      assert.equal(buttons[0].props.disabled, false, 'screen-action palette button enabled');
      await act(async () => { buttons[0].props.onClick(); });
      assert.ok(editor.root.findAllByType('button').some((b: any) => b.children.includes('저장') && !b.props.disabled), 'screen-action click makes graph saveable');
    } finally {
      if (editor) await act(async () => editor.unmount());
      for (const key of keys) { if (previous[key] === undefined) delete globals[key]; else globals[key] = previous[key]; }
    }

    // U1 — the whole weave through the Play engine.
    const whole = await play();
    if (!whole.ok) return simWorldFailure(String(whole.error), `play refused: ${whole.error}`);
    const outputs = whole.play.outputs.filter(screen);
    const runFile = join(playDir(root, whole.play.playId), 'state', 'graph-runs', whole.play.graphId, `${whole.play.runId}.json`);
    const ledgerRows = (JSON.parse(readFileSync(runFile, 'utf8')) as { nodes: { nodeId: string; output?: unknown }[] }).nodes
      .filter(r => nodes.some(n => n.id === r.nodeId)).map(r => JSON.parse(typeof r.output === 'string' ? r.output : '{}') as { outcome?: string; evidence?: { mode?: string; lines?: string[] } });
    const widget = {
      playId: whole.play.playId, runId: whole.play.runId, status: whole.play.status, costUsd: whole.play.costUsd, live: whole.play.llmCalls.live,
      acts: whole.detail.screenInputs, outputs: outputs.map(o => `${o.node}:${o.kind}`),
      lines: outputs.filter(o => o.kind === 'terminal').map(o => o.body),
      thumbs: outputs.filter(o => o.kind === 'design').map(o => o.body.slice(0, o.body.indexOf(',') + 1)),
      ledgerModes: ledgerRows.map(r => r.evidence?.mode), answers: whole.detail.calls.filter(c => c.key === SCREEN_ACTION_CONTRACT).map(c => c.answer),
    };
    ctx.recorder.event('weave.play.result-widget', widget);
    ctx.recorder.event('rtcu.weave.input-injection', { count: whole.detail.screenInputs });
    const expectLines = ['click 120 48 # Display\nclick 300 210 # Resolution', 'key cmd+s # Save'];
    const expectThumb = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const expectThumbs = [expectThumb, expectThumb];
    const u1 = whole.play.status === 'done' && whole.play.costUsd === 0 && whole.play.llmCalls.live === 0 && whole.detail.screenInputs === 0
      && JSON.stringify(widget.lines) === JSON.stringify(expectLines)
      && JSON.stringify(outputs.filter(o => o.kind === 'design').map(o => o.body)) === JSON.stringify(expectThumbs)
      && outputs.length === 4 && outputs.every(o => o.title.includes('계획 미리보기'))
      && widget.ledgerModes.every(m => m === 'dry-run') && widget.ledgerModes.length === nodes.length
      && JSON.stringify(ledgerRows.map(r => r.evidence?.lines?.join('\n'))) === JSON.stringify(expectLines)
      && widget.answers.every(a => a === 'replay') && widget.answers.length === nodes.length;
    if (!u1) return simWorldFailure(JSON.stringify(widget), 'Play outputs are not the recorded dry-run plan with 0원 and input 0');

    const previewBadges = screenActionBadges(whole.play);
    assert.deepEqual(previewBadges, Object.fromEntries(nodes.map(n => [n.id, 'plan-preview'])), 'Play node preview badges');
    const { renderToStaticMarkup } = pwa('react-dom/server');
    const { WeavePlayOutputs } = pwa('./src/components/editor/WeavePlayPanel.tsx');
    const { JSDOM } = pwa('jsdom');
    const rendered = JSDOM.fragment(renderToStaticMarkup(createElement(WeavePlayOutputs, { outputs: whole.play.outputs })));
    const renderedBadges = [...rendered.querySelectorAll('[data-el="weave.play.output.screen-action.badge"]')] as Element[];
    const renderedLive = [...rendered.querySelectorAll('[data-el="weave.play.output.screen-action.live"]')] as Element[];
    assert.ok(renderedBadges.length > 0, 'rendered preview badge expected, observed none');
    assert.ok(renderedBadges.every(e => e.getAttribute('data-badge') === 'plan-preview' && e.textContent === '계획 미리보기' && e.getAttribute('title') === '증명으로 세지 않음'), 'rendered badge must say plan preview, not evidence');
    assert.equal(renderedLive.length, renderedBadges.length, 'one live gate per badge');
    for (const e of renderedLive) {
      assert.equal(e.hasAttribute('disabled'), true, `rendered live button disabled: expected true, observed ${e.hasAttribute('disabled')}`);
      assert.equal(e.getAttribute('title'), '사람 승인 전 잠김', 'rendered live button approval reason');
    }
    for (const b of ['plan-preview', 'pending', 'refused']) assert.equal(liveRunGate(b).locked, true, `live gate ${b} must be locked`);

    // E1 — synthetic edges, each through the same Play engine.
    const pending = await play({ screenRecordings: recordings.filter(r => r.targetApp !== first.with.target_app) });
    const partial = await play({ from: second.id });
    const swapped = await play({ set: 'swap', assumptions: { apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: doc.graph.id, default: 'swap',
      sets: [{ name: 'swap', vars: { [first.id]: { target_app: unused.targetApp } } }] } });
    const live = await play({ universe: 'live' });
    const tampered = await play({ screenRecordings: recordings.map(r => r.targetApp === first.with.target_app ? { ...r, inputsInjected: unused.lines.length } : r) });
    if (pending.ok) {
      assert.equal(screenActionBadges(pending.play)[first.id], 'pending', 'missing recording node badge');
      const pendingView = JSDOM.fragment(renderToStaticMarkup(createElement(WeavePlayOutputs, { outputs: pending.play.outputs })));
      const pendingBadge = pendingView.querySelector('[data-el="weave.play.output.screen-action.badge"]');
      const pendingLive = pendingView.querySelector('[data-el="weave.play.output.screen-action.live"]');
      assert.equal(pendingBadge?.getAttribute('data-badge'), 'pending', 'rendered missing-recording badge');
      assert.equal(pendingBadge?.textContent, '녹화 없음', 'rendered missing-recording label');
      assert.equal(pendingLive?.hasAttribute('disabled'), true, 'rendered pending live gate locked');
    }
    const edges = {
      pending: pending.ok ? [pending.play.status, ...pending.play.outputs.filter(screen).map(badge)] : pending.error,
      pendingNodes: pending.ok ? pending.play.outputs.filter(screen).map(o => o.node) : [],
      partial: partial.ok ? [...new Set(partial.play.outputs.filter(screen).map(o => o.node))] : partial.error,
      swapped: swapped.ok ? swapped.play.outputs.find(o => o.node === first.id && o.kind === 'terminal')?.body : swapped.error,
      liveRefused: !live.ok,
      tampered: tampered.ok ? [tampered.play.status, ...tampered.play.outputs.filter(screen).map(badge)] : tampered.error,
    };
    ctx.recorder.event('weave.play.edges', edges);
    if (JSON.stringify(edges.pending) !== JSON.stringify(['needs-human', 'pending'])
      || JSON.stringify(edges.pendingNodes) !== JSON.stringify(['open-settings'])
      || JSON.stringify(edges.partial) !== JSON.stringify(['note-save'])
      || edges.swapped !== 'click 40 20 # Address bar' || !edges.liveRefused
      || JSON.stringify(edges.tampered) !== JSON.stringify(['failed', 'refused']))
      return simWorldFailure(JSON.stringify(edges), 'edge contract broken');
    return { ok: true };
  },
}];
