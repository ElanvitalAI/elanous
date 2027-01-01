// 12-31: a start too long for Linux was refused by every spot. 23 asked goals were ended as «failed» after three such refusals, and each server that
// refused counted as «already tried». The shipped conductor steps and policy, fake servers and a clock.
import { nodeAutopsy, walkConductorGraph, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TOO_LONG = 'mission startup shell failed (126): /bin/bash: Argument list too long';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-START-NOT-TAKEN-IS-NO-END', title: 'A start the servers did not take neither ends an asked goal nor uses up its servers',
  async run(ctx) {
    const seen: Record<string, unknown> = {};
    for (const [name, detail] of [['server', TOO_LONG], ['goal', 'the base commit is not there']] as const) {
      const w = world(ctx.universeRoot, name, { goals: [{ ...goal('G', 'verified'), askRunId: 'run-a' } as GoalRow], batches: [], hosts: ['h1', 'h2', 'h3', 'h4'] });
      let refuse = true, starts = 0; const base = w.d('x').ports;
      const ports = { ...base, launch: (...a: Parameters<ConductorPorts['launch']>) => { starts++; return refuse ? { ok: false, detail } : base.launch(...a); } } as ConductorPorts;
      for (let n = 1; n <= 6; n++) await walkConductorGraph({ ...w.d(`${name}-${n}`, n), ports });
      const after = w.goals().G!, asked = starts; refuse = false;
      await walkConductorGraph({ ...w.d(`${name}-late`, 120), ports });
      seen[name] = { after: after.status, attempts: after.attempts, waits: !!after.startWait, asked, late: w.goals().G!.status };
    }
    // It ran on h1 and ended without a cause; h2 only refused its start. h2 is still «another server».
    const w = world(ctx.universeRoot, 'other-server', { goals: [{ ...goal('G', 'autopsy', 'B1'), files: undefined, triedHosts: ['h1', 'h2'], summary: 'body stopped\nlast line' } as GoalRow],
      batches: [{ ...batchRow('B1', ['G']), state: 'harvested' }, { ...batchRow('B0', ['G'], 'h2'), state: 'refused' }], hosts: ['h1', 'h2'] });
    nodeAutopsy(w.d('first'));
    for (let n = 1; n <= 3; n++) await walkConductorGraph(w.d(`round-${n}`, n * 420));
    seen.other = { cls: w.goals().G!.cls ?? null, launched: w.seen.launched };
    ctx.recorder.event('not-taken', seen);
    const s = seen.server as { after: string; attempts: number; waits: boolean; asked: number; late: string }, g = seen.goal as typeof s;
    if (s.after !== 'verified' || s.attempts !== 0 || !s.waits || s.late !== 'placed') return simWorldFailure(`a start the server did not take leaves the goal waiting, then it goes on: observed ${JSON.stringify(s)}`);
    if (g.after !== 'failed') return simWorldFailure(`a goal refused three times for itself still answers its asker: observed ${JSON.stringify(g)}`);
    if (w.seen.launched[0] !== 'h2:G') return simWorldFailure(`a server that only refused the start is still another server: observed ${JSON.stringify(seen.other)}`);
    return { ok: true };
  },
}];
