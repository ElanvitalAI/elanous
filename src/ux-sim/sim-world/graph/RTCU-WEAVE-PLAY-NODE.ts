// RTCU-WEAVE-PLAY-NODE (0.4.23 · 내부 문서 `REALTIME-COMPUTER-USE` §3e) — the weave «Screen Action» node under ▶ Play.
//
// The scene enters through the two real doors a person uses: the weave palette (`screenActionCard` →
// `addScreenActionNode`, the canvas model) and the daemon's Play engine (`playWeave`) on a board in the test universe
// (`ctx.universeRoot`). The sim world replays a recorded brain through the real RTCU-CAPABILITY-ADAPTER provider
// (dry-run · tokens 0 · no OS client). Everything is read back from the PlayResult, the Play detail and the runner's own
// run ledger, then compared with independent literals:
//   C1  palette card = capability `computer-use.run@1` · outputs = recorded command lines ⊕ frame thumbnails, titled
//       «계획 미리보기» · costUsd 0 · live LLM 0 · `freefall_act` 0 · ledger evidence mode dry-run.
//   E1  no recording → pending badge · node-only Play (`from`) · replay after swapping target_app (live variable) ·
//       live run button locked until approval · live universe refused · a recording with injected input is refused.
//   U1  one test-board Play → result-widget event ⊕ input injection 0 read back from the run ledger.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  addNode, connect, emptyGraph, setTerminal, toYaml,
} from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import {
  addScreenActionNode, isScreenActionNode, liveRunGate, screenActionBadges, screenActionCard,
  SCREEN_ACTION_CAPABILITY as PALETTE_CAPABILITY,
} from '../../../../apps/pwa/src/components/editor/weave-play-model.js';
import { playDir, playWeave, type PlayWeaveOutcome } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings, SCREEN_ACTION_CONTRACT } from '../../../graph-v2/play/screen-recording.js';
import type { PlayOutput } from '../../../nexus/api/weave-play-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const screen = (o: PlayOutput) => o.contract === SCREEN_ACTION_CONTRACT;
const badge = (o: PlayOutput) => o.kind === 'json' ? String((JSON.parse(o.body) as { badge?: unknown }).badge) : 'plan-preview';

// Independent literals — never read back from the product.
const CAPABILITY = 'computer-use.run@1';
const EXPECT_LINES = ['click 120 48 # Display\nclick 300 210 # Resolution', 'key cmd+s # Save'];
const EXPECT_THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RTCU-WEAVE-PLAY-NODE',
  title: 'Weave Screen Action node: Play combines upstream dry-run with recorded replay — plan preview, 0 tokens, 0 input',
  async run(ctx) {
    const yaml = readFileSync(join(FIX, 'weave-screen-action.yaml'), 'utf8');
    const recordings = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    const doc = parseYaml(yaml) as { graph: { id: string }; nodes: { id: string; requires?: string; with: { target_app: string } }[] };
    const nodes = doc.nodes.filter(n => n.requires === CAPABILITY);
    const [first, second] = nodes;
    if (!first || !second) return simWorldFailure(`screen-action nodes: ${nodes.length}`, 'fixture weave needs two screen-action nodes');
    const root = join(ctx.universeRoot, `rtcu-weave-${ctx.engine}-${ctx.seed}`);
    const unused = recordings.find(r => !nodes.some(n => n.with.target_app === r.targetApp));
    if (!unused) return simWorldFailure('no spare recording', 'fixture needs a recording no node uses (live-variable swap)');
    const play = (extra: Partial<Parameters<typeof playWeave>[0]> = {}): Promise<PlayWeaveOutcome> =>
      playWeave({ yaml, root, screenRecordings: recordings, by: 'sim-scene', ...extra });

    // Give each recording a distinct synthetic command: a fixture echo or a shadow path cannot satisfy both nodes.
    const injected = recordings.map(r => r.targetApp === first.with.target_app
      ? { ...r, lines: ['click 11 12 # synthetic settings', 'key x # synthetic settings'] }
      : r.targetApp === second.with.target_app ? { ...r, lines: ['click 21 22 # synthetic notes'] } : r);
    const injectedPlay = await play({ screenRecordings: injected });
    const expectedInjected = ['click 11 12 # synthetic settings\nkey x # synthetic settings', 'click 21 22 # synthetic notes'];
    const actualInjected = injectedPlay.ok ? injectedPlay.play.outputs.filter(o => screen(o) && o.kind === 'terminal').map(o => o.body) : [];
    // C1 — every synthetic event is reflected by the real Play entry point, in node order.
    if (JSON.stringify(actualInjected) !== JSON.stringify(expectedInjected)) {
      const failure = `C1 synthetic commands expected ${JSON.stringify(expectedInjected)}, observed ${JSON.stringify(actualInjected)}.`;
      return simWorldFailure(failure, failure);
    }
    // U1 — independently require the real adapter's replay answers, rather than a generic echo/stub.
    const replayAnswers = injectedPlay.ok ? injectedPlay.detail.calls.filter(c => c.key === CAPABILITY).map(c => [c.nodeId, c.answer]) : [];
    const expectedAnswers = [[first.id, 'replay'], [second.id, 'replay']];
    if (JSON.stringify(replayAnswers) !== JSON.stringify(expectedAnswers)) {
      const failure = `U1 Play adapter answers expected ${JSON.stringify(expectedAnswers)}, observed ${JSON.stringify(replayAnswers)}.`;
      return simWorldFailure(failure, failure);
    }
    // E1 — the closest wrong recording has a different target, so the first node must wait for a human.
    const wrongTarget = await play({ screenRecordings: injected.map(r => r.targetApp === first.with.target_app ? { ...r, targetApp: 'wrong-target' } : r) });
    const wrongResult = wrongTarget.ok ? [wrongTarget.play.status, ...wrongTarget.play.outputs.filter(screen).map(badge)] : [wrongTarget.error];
    if (JSON.stringify(wrongResult) !== JSON.stringify(['needs-human', 'pending'])) {
      const failure = `E1 unmatched target expected ["needs-human","pending"], observed ${JSON.stringify(wrongResult)}.`;
      return simWorldFailure(failure, failure);
    }

    // C1 — the palette: one «Screen Action» card over the existing capability kind, capability computer-use.
    const card = screenActionCard([{ kind: 'agent' }, { kind: 'capability' }]);
    const noCard = screenActionCard([{ kind: 'agent' }]);
    const dropped = card ? addScreenActionNode(emptyGraph('canvas-screen'), card) : null;
    const droppedNode = dropped?.graph.nodes.find(n => n.id === dropped.id);
    const palette = {
      card: card ? { kind: card.kind, requires: card.requires } : null, noCard, requires: droppedNode?.extra?.requires,
      isScreenAction: droppedNode ? isScreenActionNode(droppedNode) : false,
    };
    ctx.recorder.event('weave.palette.card', palette);
    if (!card || noCard !== null || PALETTE_CAPABILITY !== CAPABILITY || card.kind !== 'capability' || card.requires !== CAPABILITY
      || droppedNode?.extra?.requires !== CAPABILITY || !palette.isScreenAction)
      return simWorldFailure(JSON.stringify(palette), 'palette must offer a Screen Action card = capability computer-use.run@1');

    // C1 — a board authored from that card plays as a plan preview on the canvas side too.
    const filled = { ...dropped!.graph, nodes: dropped!.graph.nodes.map(n => n.id === dropped!.id
      ? { ...n, extra: { ...n.extra, input: { goal: 'Open display settings', target_app: first.with.target_app } } } : n) };
    const end = addNode(filled, { kind: 'observe', id: 'done' });
    const canvasYaml = toYaml(setTerminal(connect(end.graph, dropped!.id, 'done', 'done'), 'done', true));
    const canvasPlay = await playWeave({ yaml: canvasYaml, root: join(ctx.universeRoot, `rtcu-canvas-${ctx.engine}-${ctx.seed}`), screenRecordings: recordings, by: 'sim-scene' });
    if (!canvasPlay.ok) return simWorldFailure(String(canvasPlay.error), `canvas play refused: ${canvasPlay.error}`);
    const canvasBadges = screenActionBadges(canvasPlay.play);
    const canvasLines = canvasPlay.play.outputs.filter(o => screen(o) && o.kind === 'terminal').map(o => o.body);
    const gate = liveRunGate('plan-preview');
    ctx.recorder.event('weave.canvas.play', { badges: canvasBadges, lines: canvasLines, gate });
    if (JSON.stringify(canvasBadges) !== JSON.stringify({ [dropped!.id]: 'plan-preview' })
      || JSON.stringify(canvasLines) !== JSON.stringify([EXPECT_LINES[0]]) || !gate.locked)
      return simWorldFailure(JSON.stringify({ canvasBadges, canvasLines, gate }), 'canvas-authored Screen Action must play as a locked plan preview');

    // U1 — the whole test board through the Play engine.
    const whole = await play();
    if (!whole.ok) return simWorldFailure(String(whole.error), `play refused: ${whole.error}`);
    const outputs = whole.play.outputs.filter(screen);
    const runFile = join(playDir(root, whole.play.playId), 'state', 'graph-runs', whole.play.graphId, `${whole.play.runId}.json`);
    const ledgerRows = (JSON.parse(readFileSync(runFile, 'utf8')) as { nodes: { nodeId: string; output?: unknown }[] }).nodes
      .filter(r => nodes.some(n => n.id === r.nodeId))
      .map(r => JSON.parse(typeof r.output === 'string' ? r.output : '{}') as { outcome?: string; evidence?: { mode?: string; lines?: string[] } });
    const widget = {
      playId: whole.play.playId, runId: whole.play.runId, status: whole.play.status, costUsd: whole.play.costUsd, live: whole.play.llmCalls.live,
      acts: whole.detail.screenInputs, outputs: outputs.map(o => `${o.node}:${o.kind}`),
      lines: outputs.filter(o => o.kind === 'terminal').map(o => o.body),
      thumbs: outputs.filter(o => o.kind === 'design').map(o => o.body),
      ledgerModes: ledgerRows.map(r => r.evidence?.mode), ledgerLines: ledgerRows.map(r => r.evidence?.lines?.join('\n')),
      answers: whole.detail.calls.filter(c => c.key === CAPABILITY).map(c => c.answer),
    };
    ctx.recorder.event('weave.play.result-widget', widget);
    ctx.recorder.event('rtcu.weave.input-injection', { count: whole.detail.screenInputs });
    const u1 = widget.status === 'done' && widget.costUsd === 0 && widget.live === 0 && widget.acts === 0
      && JSON.stringify(widget.lines) === JSON.stringify(EXPECT_LINES)
      && JSON.stringify(widget.thumbs) === JSON.stringify([EXPECT_THUMB, EXPECT_THUMB])
      && outputs.length === 4 && outputs.every(o => o.title.includes('계획 미리보기'))
      && widget.ledgerModes.length === 2 && widget.ledgerModes.every(m => m === 'dry-run')
      && JSON.stringify(widget.ledgerLines) === JSON.stringify(EXPECT_LINES)
      && widget.answers.length === 2 && widget.answers.every(a => a === 'replay');
    if (!u1) return simWorldFailure(JSON.stringify(widget), 'Play outputs are not the recorded dry-run plan with 0 tokens and input 0');

    // E1 — synthetic edges, each through the same Play engine.
    const pending = await play({ screenRecordings: recordings.filter(r => r.targetApp !== first.with.target_app) });
    const partial = await play({ from: second.id });
    const swapped = await play({ set: 'swap', assumptions: { apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: doc.graph.id, default: 'swap',
      sets: [{ name: 'swap', vars: { [first.id]: { target_app: unused.targetApp } } }] } });
    const live = await play({ universe: 'live' });
    const tampered = await play({ screenRecordings: recordings.map(r => r.targetApp === first.with.target_app ? { ...r, inputsInjected: unused.lines.length } : r) });
    const edges = {
      pending: pending.ok ? [pending.play.status, ...pending.play.outputs.filter(screen).map(badge)] : pending.error,
      pendingBadges: pending.ok ? screenActionBadges(pending.play) : {},
      pendingGate: liveRunGate('pending'),
      partial: partial.ok ? [...new Set(partial.play.outputs.filter(screen).map(o => o.node))] : partial.error,
      swapped: swapped.ok ? swapped.play.outputs.find(o => o.node === first.id && o.kind === 'terminal')?.body : swapped.error,
      liveRefused: !live.ok,
      tampered: tampered.ok ? [tampered.play.status, ...tampered.play.outputs.filter(screen).map(badge)] : tampered.error,
    };
    ctx.recorder.event('weave.play.edges', edges);
    if (JSON.stringify(edges.pending) !== JSON.stringify(['needs-human', 'pending'])
      || JSON.stringify(edges.pendingBadges) !== JSON.stringify({ 'open-settings': 'pending' })
      || !edges.pendingGate.locked
      || JSON.stringify(edges.partial) !== JSON.stringify(['note-save'])
      || edges.swapped !== 'click 40 20 # Address bar' || !edges.liveRefused
      || JSON.stringify(edges.tampered) !== JSON.stringify(['failed', 'refused']))
      return simWorldFailure(JSON.stringify(edges), 'edge contract broken');
    return { ok: true };
  },
}];
