import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as tcJudgeButler } from './TC-SUBTARGET-PHASE-JUDGE-BUTLER.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46911-PROOF',
  title: 'LAND-REPAIR-46911: TC-SUBTARGET-PHASE-JUDGE-BUTLER carries diff on failure and tickLand gates/lands repaired head',
  async run(ctx) {
    // C1: Happy path of the repaired TC-SUBTARGET-PHASE-JUDGE-BUTLER scene is green.
    const happyRoot = join(ctx.universeRoot, 'c1-happy');
    mkdirSync(happyRoot, { recursive: true });
    const happy = await tcJudgeButler[0]!.run({ ...ctx, universeRoot: happyRoot });
    if (!happy.ok) {
      return simWorldFailure(JSON.stringify(happy), 'C1: repaired TC-SUBTARGET-PHASE-JUDGE-BUTLER happy path must be green');
    }

    // C1 (contract): When TC-SUBTARGET-PHASE-JUDGE-BUTLER hits a failure branch, it must return
    // simWorldFailure(diff, reason) with a non-empty string diff (the TS2322 fix in #48377).
    const failRoot = join(ctx.universeRoot, 'c1-fail');
    const prePhaseRoot = join(failRoot, 'judge-phase');
    mkdirSync(prePhaseRoot, { recursive: true });
    const policy = livePhasePolicy();
    const standing = standingTargets();
    const preSet = decideSet(
      { phase: 'ACCEL', green: 30, budgets: {}, by: 'OP', why: 'trigger standing target mismatch' },
      policy,
      standing,
      liveCaps(policy),
      new Date('2026-12-17T04:04:00Z'),
    );
    if (!preSet.ok) {
      return simWorldFailure(JSON.stringify(preSet), 'C1: failed to construct pre-seeded ACCEL phase');
    }
    appendRow(prePhaseRoot, preSet.row);
    const failureOutcome = await tcJudgeButler[0]!.run({ ...ctx, universeRoot: failRoot });
    if (
      failureOutcome.ok
      || typeof failureOutcome.diff !== 'string'
      || failureOutcome.diff.length === 0
      || failureOutcome.reason !== 'standing target mismatch'
    ) {
      return simWorldFailure(
        JSON.stringify(failureOutcome),
        'C1: TC-SUBTARGET-PHASE-JUDGE-BUTLER failure must carry non-empty diff via simWorldFailure',
      );
    }

    // E1 & U1: Drive the real tickLand entry point for PR #46911.
    const pr: PrInfo = {
      number: 46911,
      head: 'b'.repeat(40),
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'Repair pregate RED on PR #46911',
      author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/TC-SUBTARGET-PHASE-JUDGE-BUTLER.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      head: pr.head,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-46911-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];
    const runTick = async (name: string, receipt: Receipt | null, fail = 0) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-23T00:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: () => ({ pass: fail > 0 ? 0 : 1, fail }),
        security: () => [],
        land: async () => {
          attempts.push(name);
          return { rc: 0, text: '' };
        },
        post: () => {},
        record: () => {},
      });
      if (result.error) throw new Error(result.error);
      const decision = result.decisions.find(d => d.pr === pr.number && d.head === pr.head);
      const ledgerRow = readLedger(stateRoot)
        .reverse()
        .find(r => r.pr === pr.number && r.head === pr.head && (r.event === 'refused' || r.event === 'landed'));
      return { decision, ledgerRow };
    };

    // E1: Merged/repaired head still conflicts or turns red on main's new definitions -> refused, not landed.
    const conflict = await runTick('e1-conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const failing = await runTick('e1-failing', green, 1);
    const mismatch = await runTick('e1-mismatch', { ...green, head: 'a'.repeat(40) });
    if (
      conflict.decision?.cls !== 'merge-conflict'
      || failing.decision?.cls !== 'baseline-failing-focused'
      || mismatch.decision?.action !== 'wait'
      || mismatch.decision?.cls !== 'no-receipt'
    ) {
      return simWorldFailure(
        JSON.stringify({ conflict, failing, mismatch }),
        'E1: conflict, failing focused, or mismatched head must not land',
      );
    }

    // U1: A land tick reads #46911's repaired head with a green same-head receipt -> landed.
    const repaired = await runTick('u1-repaired', green, 0);
    ctx.recorder.event('land.repair.46911', {
      happy,
      failureOutcome,
      conflict: conflict.decision,
      failing: failing.decision,
      mismatch: mismatch.decision,
      repaired: repaired.ledgerRow,
      attempts,
    });
    if (repaired.ledgerRow?.event !== 'landed' || attempts.join(',') !== 'u1-repaired') {
      return simWorldFailure(
        JSON.stringify({ repaired, attempts }),
        'U1: land tick with green same-head receipt must land repaired head',
      );
    }

    return { ok: true };
  },
}];
