// Partial replay: per-cell lookup failures in the real BRD refill lever.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brdReadyRefillLever, liveBrdRefillPorts, refillPlan } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { judgeSub } from '../../../kit/elan-organ/subcoord-watch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-BRD-SUBCOORD-IDLE-2612302229',
  title: 'BRD refill isolates a locked predecessor',
  async run(ctx) {
    // source: 내부 문서 `TC-SUPER-ELAN` — replay the cell's reported KPI and two idle ticks.
    const tick = { ageMin: 1, kpiOk: false, kpiLine: 'placeable_roster_depth 1 칸 (target ≥ 40)', acted: 0 };
    const first = judgeSub('BRD', tick, {}, 30, 0, 2);
    const second = judgeSub('BRD', tick, {}, 30, 1, 2);
    if (first.findings.some(f => f.kind === 'idle') || !second.findings.some(f => f.kind === 'idle'))
      return simWorldFailure('two inactive BRD ticks', 'idle finding must occur on the second tick');
    let locked = true;
    const writes: string[] = [];
    const reads: string[] = [];
    const dir = join(ctx.universeRoot, 'brd-refill'); mkdirSync(dir, { recursive: true });
    const makePorts = () => ({
      ...liveBrdRefillPorts(ctx.universeRoot),
      cells: () => [{ id: 'BLOCKED', version: '0.4.34', predecessors: ['LOCKED'] }, { id: 'OTHER', version: '0.4.34', predecessors: ['LANDED'] }],
      statusOf: (id: string) => { reads.push(id); if (id === 'LOCKED' && locked) throw new Error('database is locked'); return 'yellow'; },
      landedOf: () => 42,
      writeUndo: (rows: Parameters<ReturnType<typeof liveBrdRefillPorts>['writeUndo']>[0]) => { const p = join(dir, 'undo.json'); writeFileSync(p, JSON.stringify(rows)); return p; },
      setPredecessors: (id: string) => { writes.push(id); },
    });
    // The original planner was fail-fast: without a failure collector the real planner still uses that behavior.
    let failFastError = '';
    try { refillPlan(makePorts()); } catch (error) { failFastError = error instanceof Error ? error.message : String(error); }
    if (failFastError !== 'database is locked' || reads.join(',') !== 'LOCKED' || writes.length !== 0)
      return simWorldFailure('unrepaired fail-fast planner stops the line', JSON.stringify({ failFastError, reads, writes }));
    reads.length = 0;
    const makeLever = () => brdReadyRefillLever(makePorts());
    const now = new Date('2026-12-31T02:29:00.000Z');
    const result = makeLever()({ id: 'rx' } as never, now);
    if (reads.join(',') !== 'LOCKED,LANDED' || writes.join(',') !== 'OTHER' || !result.why.includes('database is locked'))
      return simWorldFailure('locked cell isolation', JSON.stringify({ reads, writes, result }));
    locked = false; // the external database recovers; nobody removes the hold
    // source: graphs/policies/rx-levers.yaml stop.rest_min = 60; check just before and at expiry.
    const waiting = makeLever()({ id: 'rx' } as never, new Date('2026-12-31T03:28:59.999Z'));
    if (writes.includes('BLOCKED') || !waiting.why.includes('database is locked')) return simWorldFailure('hold persists and retains failure', JSON.stringify({ writes, waiting }));
    makeLever()({ id: 'rx' } as never, new Date('2026-12-31T03:29:00.000Z'));
    if (!writes.includes('BLOCKED')) return simWorldFailure('hold expires automatically', JSON.stringify(writes));
    ctx.recorder.event('refill', { writes, failure: result.why });
    return { ok: true };
  },
}];
