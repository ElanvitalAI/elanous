import { playWeave } from '../../../graph-v2/play/play.js';
import { parseAssumptions } from '../../simkit/assumptions.js';
import type { SimWorldScenario } from '../types.js';

const yaml = `apiVersion: elanous.dev/graph/v2
graph: { id: weave-play-grid-devices, version: 1.0.0, layer: flow, purpose: Exercise spot interruption and replacement }
loop:
  root: workflow
  stage: live
  trigger: { events: [spot.reclaim] }
entry: work
nodes:
  - { id: work, type: extract, requires: extract.item@1, max_visits: 2, with: { device: primary } }
edges:
  - { from: work, on: outcome, map: { rework: work, ok: done, fail: failed } }
terminal: [done, failed]
`;

const assumptions = parseAssumptions(`apiVersion: elanous.dev/simkit-assumptions/v1
graph: weave-play-grid-devices
default: interruption
sets:
  - name: interruption
    grid:
      primary: { kind: spot, state: up, preset: SPOT-EDGE-A }
      replacement: { kind: pod, state: up }
`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-GRID-DEVICES',
  title: 'A synthetic spot interruption in the test universe reworks the node on a replacement Pod',
  async run(ctx) {
    const input = { yaml, root: ctx.universeRoot, assumptions };
    const result = await playWeave(input);
    if (!result.ok) return { ok: false, diff: result.error };
    const refused = await playWeave({ ...input, yaml: yaml.replace('device: primary', 'device: missing') });
    const grid = result.play.grid;
    const events = grid?.events ?? [];
    const actual = {
      status: result.play.status,
      terminal: result.detail.lastNode,
      outcomes: result.play.steps.flatMap(step => step.type === 'node-exit' && step.node === 'work' ? [step.outcome] : []),
      deviceEvents: events.map(event => [event.phase, event.device, event.kind]),
      dispatched: result.detail.calls.map(call => [call.nodeId, call.ok]),
      leases: grid?.activeLeases,
      cost: result.play.costUsd,
      refusal: refused.ok ? null : refused.error,
    };
    const expected = {
      status: 'done',
      terminal: 'done',
      outcomes: ['rework', 'ok'],
      deviceEvents: [
        ['leased', 'primary', 'spot'], ['warning', 'primary', 'spot'],
        ['reclaimed', 'primary', 'spot'], ['released', 'primary', 'spot'],
        ['leased', 'replacement', 'pod'], ['released', 'replacement', 'pod'],
      ],
      dispatched: [['work', true]],
      leases: 0,
      cost: 0,
      refusal: 'unknown-grid-device: work requests missing',
    };
    ctx.recorder.event('graph.weave-play-grid-devices', { actual, events });
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ actual, expected }) };
  },
}];
