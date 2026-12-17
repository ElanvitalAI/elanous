import { isDeepStrictEqual } from 'node:util';
import { liveThroughputTargets } from '../../../kit/stage-slots/live.js';
import { runFederation, type FederationInput } from '../../elan-sim/federation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-FED-MULTI-ELAN',
  title: 'BRD pulls drive DSP assignments and train landings in one shared world',
  async run(ctx) {
    const start = '2026-12-12T00:00:00Z';
    const input: FederationInput = {
      universeRoot: ctx.universeRoot, start, ticks: 5, tickMin: 5,
      priorLandings: Array.from({ length: 48 }, (_, i) => Date.parse(start) - (i + 1) * 30_000),
      hands: ['HAND-1', 'HAND-2'].map(seat => ({ seat, state: 'idle' })),
      next: ['FED-A', 'FED-B'].map(id => ({ id, title: id, priority: 'P1', status: 'yellow', paths: [] })),
    };
    const target = liveThroughputTargets().landsPerHour;
    const flow = await runFederation(input);
    const edge = await runFederation({
      ...input,
      dspLintFault: { from: '$policies.working_hands_ratio_min', to: '$policies.working_hands_ratio_min_undeclared' },
      openPrs: [{ number: 71, head: 'b'.repeat(40), state: 'open', baseRef: 'main',
        owner: 'HAND-3', gate: 'passed', files: ['src/existing.ts'] }],
    });
    const mail = (rows: typeof flow) => rows.flatMap(r => r.delivered.map(m => [r.tick, m.id, m.from, m.to]));
    ctx.recorder.event('federation.ticks', { target, flow, edge });
    const observed = {
      target, pulls: flow.map(r => r.moves), assignments: flow.map(r => r.assignments),
      mail: mail(flow), queue: flow.map(r => r.train), landed: flow.map(r => r.landed),
      rate: flow.map(r => r.landsPerHour), stopped: edge.map(r => r.stopped),
      brd: edge.map(r => r.brd), edgePulls: edge.flatMap(r => r.moves),
      edgeAssignments: edge.flatMap(r => r.assignments), edgeLandings: edge.map(r => r.landed),
      edgeMail: mail(edge), alerts: edge.flatMap(r => r.delivered.filter(m => m.body.startsWith('incident agent-yaml-refused:dsp:'))).length,
    };
    const expected = {
      target: 50, pulls: [['FED-A', 'FED-B'], [], [], [], []],
      assignments: [[], ['assign:FED-A@HAND-1', 'assign:FED-B@HAND-2'], [], [], []],
      mail: [[2, 1, 'BRD', 'DSP'], [3, 2, 'BRD', 'DSP'], [3, 3, 'DSP', 'HAND-1'], [3, 4, 'DSP', 'HAND-2']],
      queue: [[], [], [1, 2], [], []], landed: [[], [], [1, 2], [], []], rate: [48, 48, 50, 50, 50],
      stopped: [true, true, true, true, true], brd: [true, true, true, true, true],
      edgePulls: ['FED-A', 'FED-B'], edgeAssignments: [], edgeLandings: [[71], [], [], [], []],
      edgeMail: [[2, 1, 'BRD', 'DSP'], [2, 2, 'DSP', 'TC'], [3, 3, 'BRD', 'DSP']], alerts: 1,
    };
    if (!isDeepStrictEqual(observed, expected)) return { ok: false, diff: JSON.stringify({ expected, observed }) };
    return { ok: true };
  },
}];
