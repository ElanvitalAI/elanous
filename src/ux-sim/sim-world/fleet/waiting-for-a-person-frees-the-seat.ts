import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { answerGoalPersonWait, readLedger, runConductorNode, saveLedger, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { makeDeps, makeGoal } from './person-wait-frees-seat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-FOR-A-PERSON-FREES-THE-SEAT',
  title: 'A waiting body gives its fleet seat back',
  async run(ctx) {
    const failures: string[] = [];
    for (const name of ['restart', 'duplicate', 'shared-server'] as const) {
      const dir = join(ctx.universeRoot, name);
      mkdirSync(dir, { recursive: true });
      const nowMs = Date.UTC(2026, 11, 25);
      const at = new Date(nowMs).toISOString();
      const state = { hosts: ['spot-paid-1'], launched: [] as Array<{ host: string; batchId: string; goals: Array<{ id: string; base?: string; goal: string }> }>, releasedPaid: [] as string[], nowMs };
      const d = { ...makeDeps(dir, state), checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())) };
      d.ports.fetchCheckpoints = () => ({ ok: true, refs: [{ goal: 'GOAL-1', head: '1'.repeat(40), base: 'a'.repeat(40), reason: 'waiting for person' }] });
      const goal = makeGoal('GOAL-1', 'placed', at, { host: 'spot-paid-1', batch: 'b-1' });
      goal.goal = `The person chooses the deployment region.\n\n${goal.goal}`;
      const ledger: Ledger = {
        goals: { 'GOAL-1': goal },
        batches: { 'b-1': { id: 'b-1', host: 'spot-paid-1', market: 'spot', goals: ['GOAL-1'], at, state: 'placed', account: 'sim-acct', executionPath: 'capsule', hostClass: 'spot' } },
        pregates: {}, hostHolds: {},
        lent: { s1: { seat: 's1', host: 'spot-paid-1', residence: 'r-spot-1', captain: 'GOAL-1', batch: 'b-1', places: 1, epoch: 1, at, until: nowMs + 600_000, end: nowMs + 1_200_000 } },
        lentEpoch: 1,
      };
      if (name === 'shared-server') {
        ledger.goals['GOAL-2'] = makeGoal('GOAL-2', 'placed', at, { host: 'spot-paid-1', batch: 'b-2' });
        ledger.batches['b-2'] = { id: 'b-2', host: 'spot-paid-1', market: 'spot', goals: ['GOAL-2'], at, state: 'placed', account: 'sim-acct', executionPath: 'capsule', hostClass: 'spot' };
      }
      saveLedger(d, ledger);
      d.ports.readBatch = (_host, batch) => batch === 'b-1' ? JSON.stringify({ slots: 1, envelopes: [{ id: 'GOAL-1', state: 'blocked',
        summary: 'incomplete blocked · blocked on decision: The person chooses the deployment region.' }] }) : '';
      await runConductorNode('harvest', d);
      const after = readLedger(d);
      const waiting = after.goals['GOAL-1']?.status === 'waiting-person' && after.batches['b-1']?.state === 'harvested' && !after.goals['GOAL-1']?.batch && !after.lent?.s1;
      const released = state.releasedPaid.includes('spot-paid-1:waiting-person:GOAL-1');
      if (name === 'shared-server') {
        const pass = waiting && !released && after.goals['GOAL-2']?.status === 'placed';
        const observed = `waiting=${waiting}, released=${released}, other=${after.goals['GOAL-2']?.status}`;
        ctx.recorder.event(name, { expected: 'waiting=true, released=false, other=placed', observed });
        if (!pass) failures.push(`${name}: ${observed}`);
        continue;
      }
      const restarted = { hosts: ['spot-paid-2'], launched: [] as typeof state.launched, releasedPaid: [] as string[], nowMs: nowMs + 5000 };
      const restartedDeps = () => makeDeps(dir, restarted);
      const answer = await answerGoalPersonWait(restartedDeps(), 'GOAL-1', 'eu-west');
      const duplicate = name === 'duplicate' ? await answerGoalPersonWait(restartedDeps(), 'GOAL-1', 'eu-west') : null;
      const read = await runConductorNode('read', restartedDeps());
      const place = await runConductorNode('place', restartedDeps());
      await runConductorNode('read', restartedDeps());
      await runConductorNode('place', restartedDeps());
      const starts = restarted.launched.filter(batch => batch.goals.some(goal => goal.id === 'GOAL-1')).length;
      const pass = waiting && released && answer.ok && (duplicate === null || !duplicate.ok) && starts === 1;
      const observed = `waiting=${waiting}, released=${released}, answer=${answer.ok}, duplicate=${duplicate?.ok ?? 'n/a'}, starts=${starts}, read=${JSON.stringify(read)}, place=${JSON.stringify(place)}, status=${readLedger(restartedDeps()).goals['GOAL-1']?.status}`;
      ctx.recorder.event(name, { expected: 'waiting=true, released=true, answer=true, duplicate=false or n/a, starts=1', observed });
      if (!pass) failures.push(`${name}: ${observed}`);
    }
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];
