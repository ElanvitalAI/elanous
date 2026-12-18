import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { world } from './review-loop.js';

export async function proveStallBudget(ctx: SimWorldScenarioContext) {
  const pr = 44001; // synthetic review-loop fixture
  const w = world(ctx, { prs: [pr], cap: 1, codex: 'L0', claude: true, grok: true,
    outcome: (_pr, _reviewer, attempt) => {
      if (attempt === 4) return { kind: 'overload' };
      if (attempt === 5) return { kind: 'cap' };
      return { kind: 'stall' };
    } });
  const snapshots = [];
  // The child stays alive indefinitely. Offer more ticks than the three timeouts allow.
  for (const minute of [0, 16, 21, 37, 42, 58, 63, 79, 144]) {
    await w.tick(minute);
    snapshots.push([w.spawned.length, w.stopped.length, w.held.size, w.incidents.length]);
  }
  const before = w.state();
  w.push(pr, 'b'.repeat(40));
  await w.tick(150);
  const nextHead = w.state().runs[0]?.head;
  await w.tick(155); // overload
  await w.tick(160);
  await w.tick(165); // waiver-needed refusal
  const after = w.state();
  const observed = { snapshots, incidents: w.incidents, retries: before.retries, nextHead,
    starts: w.spawned.length, stalls: after.stalls, refused: after.capHeld?.['44001@bbbbbbbbbbbb']?.why,
    overload: Object.values(after.overload).map(row => row.streak) };
  ctx.recorder.event('review-stall-budget', observed);
  const expected = {
    snapshots: [[1,0,1,0], [1,1,0,0], [2,1,1,0], [2,2,0,0], [3,2,1,0], [3,3,0,0], [3,3,0,1], [3,3,0,1], [3,3,0,1]],
    incidents: [{ key: 'review-loop:stalled:44001@0000abe1abab', owner: 'OP' }], retries: {}, nextHead: 'b'.repeat(40),
    starts: 5, stalls: { '44001@0000abe1abab': 3 }, refused: 'waiver-needed · review-cap-exceeded', overload: [1],
  };
  return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true as const }
    : simWorldFailure('unexpected stall budget or owner route', JSON.stringify(observed));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-STALL-INFINITE-RETRY-PROOF',
  title: 'Per-head review stalls trigger one supervisor incident',
  run: proveStallBudget,
}];
