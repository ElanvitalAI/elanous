// GOAL-POST-LAND-CORE-59418-PROOF — Verify restored salvagePush (both GREEN states, pregate-skipped/missing draft reasons) and shipGoalText checks in promise-kept-fleet-pr-open-ready.ts
import { join } from 'node:path';
import { salvagePush, type SalvagePushOps } from '../../../worker/capsule-salvage-push.js';
import { simWorldScenarios as promiseKeptScenarios } from '../fleet/promise-kept-fleet-pr-open-ready.js';
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-59418-PROOF',
    title: 'Restore salvagePush and shipGoalText regression checks in promise-kept-fleet-pr-open-ready',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const captured: Array<Record<string, unknown>> = [];
      const recorder: SimWorldRecorder = {
        ...ctx.recorder,
        event(kind, data) {
          if (kind === 'fleet.promise-kept-pr-open-ready' && data) captured.push({ ...data });
          if (kind !== 'simkit.metric') ctx.recorder.event(kind, data);
        },
        step: (node, round) => ctx.recorder.step(node, round),
        seam: (name, input, output) => ctx.recorder.seam(name, input, output),
        wrapSeams: (seams) => ctx.recorder.wrapSeams(seams),
        wrapClaimStore: (store) => ctx.recorder.wrapClaimStore(store),
        finalize: (verdict) => ctx.recorder.finalize(verdict),
      };

      const result = await promiseKeptScenarios[0]!.run({
        ...ctx,
        universeRoot: join(root, 'promise-kept'),
        recorder,
      });

      const ev = captured.at(-1);
      const c1Ok = Boolean(
        result.ok === true &&
        ev?.implementTemplateOpensReadyOk === true &&
        ev?.c1GreenReadyAndUnverifiedDraftOk === true &&
        ev?.multiReadyOk === true &&
        ev?.draftReasonOk === true &&
        ev?.shipRewriteOk === true,
      );
      const e1Ok = Boolean(
        ev?.allExistingFleetChecksOk === true &&
        ev?.hqOk === true,
      );
      const u1Ok = Boolean(ev !== undefined && ev.multiReadyOk === true && ev.draftReasonOk === true && ev.shipRewriteOk === true);

      ctx.recorder.event('post-land-core-59418.proof', { c1Ok, e1Ok, u1Ok, ev });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: [c1Ok, e1Ok, u1Ok].filter(Boolean).length });

      if (!c1Ok) return simWorldFailure('c1-restored-checks-missing-or-failed', JSON.stringify({ result, ev }));
      if (!e1Ok) return simWorldFailure('e1-existing-checks-failed', JSON.stringify({ result, ev }));
      if (!u1Ok) return simWorldFailure('u1-synthetic-checks-not-recorded', JSON.stringify({ ev }));

    // E1: no changes after the base must not create a PR or report a push.
    let requested = false;
    const ops: SalvagePushOps = {
      git(args) {
        if (args[0] === 'rev-list') return '0\n';
        return '';
      },
      openDraftPr() { requested = true; return 'https://example.invalid/pull/1'; },
    };
    const noChangeResult = salvagePush({ id: 'no-change', goal: 'No changes', baseSha: 'base',
      end: { state: 'done', turns: 1, sessionId: 'sim', reply: 'done', reason: 'done without artifact' },
      policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule:' }, ops });
    if (requested !== false || noChangeResult.pushed !== false || noChangeResult.prUrl !== null || noChangeResult.line !== 'nothing to salvage')
      return simWorldFailure('no-change-mismatch', JSON.stringify({ requested, result: noChangeResult }));

      return { ok: true };
    },
  },
];
