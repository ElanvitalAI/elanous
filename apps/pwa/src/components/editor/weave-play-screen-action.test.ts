// RTCU-WEAVE-PLAY-NODE — the palette card drops a node the daemon's sim Play answers with a recorded plan preview.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playWeave } from '../../../../../src/graph-v2/play/play';
import { parseScreenRecordings } from '../../../../../src/graph-v2/play/screen-recording';
import { addNode, emptyGraph, setTerminal, connect, toYaml } from './graph-canvas-model';
import {
  addScreenActionNode, isScreenActionNode, liveRunGate, screenActionBadgeOf, screenActionBadges, screenActionCard, SCREEN_ACTION_CAPABILITY, SCREEN_ACTION_LABEL,
} from './weave-play-model';

const recordings = parseScreenRecordings(readFileSync(join(import.meta.dir, '../../../../../src/graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const fresh = () => { const r = mkdtempSync(join(tmpdir(), 'weave-screen-pwa-')); roots.push(r); return r; };

/** A canvas weave: the «화면 행동» card → `done`, with the card's target app filled in. */
function canvasWeave(targetApp: string) {
  const card = screenActionCard([{ kind: 'agent' }, { kind: 'capability' }])!;
  const dropped = addScreenActionNode(emptyGraph('canvas-screen'), card);
  const filled = { ...dropped.graph, nodes: dropped.graph.nodes.map(n => n.id === dropped.id ? { ...n, extra: { ...n.extra, input: { goal: 'Open display settings', target_app: targetApp } } } : n) };
  const end = addNode(filled, { kind: 'observe', id: 'done' });
  return { id: dropped.id, yaml: toYaml(setTerminal(connect(end.graph, dropped.id, 'done', 'done'), 'done', true)), graph: end.graph };
}

describe('RTCU-WEAVE-PLAY-NODE canvas', () => {
  test('C1: the palette card is the existing capability kind requiring computer-use — no new kind', () => {
    expect(screenActionCard([{ kind: 'agent' }])).toBeNull();
    const card = screenActionCard([{ kind: 'capability' }])!;
    expect(card).toMatchObject({ label: SCREEN_ACTION_LABEL, kind: 'capability', requires: SCREEN_ACTION_CAPABILITY });
    const { graph, id } = canvasWeave('FixtureSettings');
    const node = graph.nodes.find(n => n.id === id)!;
    expect(isScreenActionNode(node)).toBe(true);
    expect(node).toMatchObject({ kind: 'capability', recipe: 'none', extra: { requires: SCREEN_ACTION_CAPABILITY } });
  });

  test('C1: ▶ on the canvas text → the daemon Play outputs carry the plan preview badge · live locked', async () => {
    const { yaml, id } = canvasWeave('FixtureSettings');
    const out = await playWeave({ yaml, root: fresh(), screenRecordings: recordings });
    if (!out.ok) throw new Error(out.error);
    expect(screenActionBadges(out.play)).toEqual({ [id]: 'plan-preview' });
    expect(out.play.outputs.filter(o => screenActionBadgeOf(o)).map(o => o.kind)).toEqual(['terminal', 'design']);
    expect(liveRunGate('plan-preview')).toEqual({ locked: true, reason: '사람 승인 전 잠김' });
  });

  test('E1: a target app with no recording → pending badge · live locked', async () => {
    const { yaml, id } = canvasWeave('UnrecordedApp');
    const out = await playWeave({ yaml, root: fresh(), screenRecordings: recordings });
    if (!out.ok) throw new Error(out.error);
    expect(screenActionBadges(out.play)).toEqual({ [id]: 'pending' });
    expect(liveRunGate('pending').locked).toBe(true);
  });

  test('an output of another contract has no screen badge', () => {
    expect(screenActionBadgeOf({ kind: 'terminal', node: 'n', title: 't', body: 'b' })).toBeNull();
    expect(screenActionBadgeOf({ kind: 'json', node: 'n', contract: SCREEN_ACTION_CAPABILITY, title: 't', body: '{' })).toBe('refused');
  });
});
