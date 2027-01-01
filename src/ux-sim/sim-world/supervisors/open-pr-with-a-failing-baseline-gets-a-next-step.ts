// OPEN-PR-WITH-A-FAILING-BASELINE-GETS-A-NEXT-STEP — C1, C2, E1, E2, E3, U1 proof scene.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import {
  loadIncidentPolicy,
  raise,
  readIncidents,
  reconcilePrHead,
  tick,
  type IncidentIo,
} from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const NOW = Date.UTC(2026, 11, 31, 20, 38, 0);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPEN-PR-WITH-A-FAILING-BASELINE-GETS-A-NEXT-STEP',
    title: 'An open PR whose focused tests fail gets a next step and a new deadline, or routes to the capable seat',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'open-pr-baseline-'));
      const noRepairRoot = mkdtempSync(join(ctx.universeRoot, 'open-pr-norepair-'));
      const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
      let clock = NOW;
      try {
        const { policy, error } = loadIncidentPolicy();
        if (!policy) throw Error(`incident policy: ${error}`);
        const sent: { to: string; dedupeKey: string; body: string }[] = [];
        const baseLive = liveIncidentIo(
          root,
          (key, to, body, meta) => {
            sent.push({ to, dedupeKey: key, body });
            return postIncidentMail(store, { key, from: 'LAND-GRAPH', to, body, ...(meta ? { meta } : {}) });
          },
          { now: () => new Date(clock) },
        );
        if (!baseLive) throw Error('liveIncidentIo unavailable');

        let repairStarts = 0;
        const openPrs = new Set([59639, 59640, 59642]);
        const io: IncidentIo = {
          ...baseLive,
          facts: {
            hostGone: () => null,
            kpiOk: () => null,
            readbackMet: () => null,
            prClosed: (pr) => (openPrs.has(pr) ? false : null),
          },
          startNextStep: (_inc, rule) => {
            repairStarts += 1;
            return { who: rule.stepOwner, kind: rule.step, deadlineAt: new Date(clock + rule.stepClockMin * 60_000).toISOString() };
          },
        };

        // Raise open PR incidents at t0:
        // #59639 (U1 primary: repair starts, no new head, second deadline passes)
        // #59640 (U1 beside it: gets a new head that passes)
        // #59642 (E1/E2: gets a new head that still fails)
        for (const [pr, head, author] of [
          [59639, '537877e68633', 'HAND-10'],
          [59640, 'aaaa1111bbbb', 'HAND-11'],
          [59642, '111122223333', 'HAND-13'],
        ] as const) {
          const r = raise(
            io,
            {
              key: `pr-${pr}-baseline-failing-focused`,
              owner: 'OP',
              severity: 'P1',
              detail: `#${pr}@${head} baseline-failing-focused`,
              by: 'LAND-GRAPH',
              actionRequired: true,
              refs: [`#${pr}`, head],
              evidence: { pr, head, author },
            },
            new Date(clock),
          );
          if (r.outcome !== 'opened') return simWorldFailure('incident not opened', JSON.stringify(r));
        }

        // C1 branch 2: when no repair starts, message goes to the seat that can do it (AUTHOR).
        const noRepairSent: { to: string; dedupeKey: string }[] = [];
        const ioNoRepair: IncidentIo = {
          stateRoot: noRepairRoot,
          policy,
          notify: (n) => {
            noRepairSent.push({ to: n.to, dedupeKey: n.dedupeKey });
          },
          facts: {
            hostGone: () => null,
            kpiOk: () => null,
            readbackMet: () => null,
            prClosed: (pr) => (pr === 59641 ? false : null),
          },
          startNextStep: () => null,
        };
        raise(
          ioNoRepair,
          {
            key: 'pr-59641-baseline-failing-focused',
            owner: 'TRAIN-MANAGER',
            severity: 'P1',
            detail: '#59641@cccc2222dddd baseline-failing-focused',
            by: 'LAND-GRAPH',
            actionRequired: true,
            refs: ['#59641', 'cccc2222dddd'],
            evidence: { pr: 59641, head: 'cccc2222dddd', author: 'HAND-12' },
          },
          new Date(clock),
        );

        // t1: First deadline passes (61 min). Run two rounds at once (E3).
        clock = NOW + 61 * 60_000;
        const sentBeforeT1 = sent.length;
        const tick1a = tick(io, new Date(clock));
        const tick1b = tick(io, new Date(clock));
        const tickNoRepair = tick(ioNoRepair, new Date(clock));

        const sentAtT1For59639 = sent.slice(sentBeforeT1).filter((m) => m.dedupeKey.includes('pr-59639-baseline-failing-focused'));
        const inc59639AtT1 = readIncidents(io).find((i) => i.key === 'pr-59639-baseline-failing-focused');
        const inc59641AtT1 = readIncidents(ioNoRepair).find((i) => i.key === 'pr-59641-baseline-failing-focused');

        // C2: Before the new deadline, COS capacity supervisor must NOT report it as missed.
        const capBeforeNewDue = runCapacitySupervisor(root, 'card', clock + 1000);
        const cosFailuresBeforeNewDue = failures(root).filter((f) => f.by === 'COS');

        // Between t1 and t2:
        // - #59640 gets a new head that passes (E2 + U1)
        // - #59642 gets a new head that still fails (E1 + E2)
        clock = NOW + 75 * 60_000;
        const res59640 = reconcilePrHead(
          io,
          { key: 'pr-59640-baseline-failing-focused', head: 'eeee3333ffff', passed: true, by: 'PREGATE' },
          new Date(clock),
        );
        const res59642 = reconcilePrHead(
          io,
          { key: 'pr-59642-baseline-failing-focused', head: '444455556666', passed: false, by: 'PREGATE' },
          new Date(clock),
        );
        const inc59640AfterHead = readIncidents(io).find((i) => i.key === 'pr-59640-baseline-failing-focused');
        const inc59642AfterHead = readIncidents(io).find((i) => i.key === 'pr-59642-baseline-failing-focused');

        // t2: Second deadline passes without a new head for #59639 (61 + 60 + 1 = 122 min).
        clock = NOW + 122 * 60_000;
        const repairStartsBeforeT2 = repairStarts;
        const tick2 = tick(io, new Date(clock));
        const inc59639AtT2 = readIncidents(io).find((i) => i.key === 'pr-59639-baseline-failing-focused');

        ctx.recorder.event('open-pr-baseline-next-step', {
          t1ClimbedA: tick1a.climbed,
          t1ClimbedB: tick1b.climbed,
          t1NoRepairClimbed: tickNoRepair.climbed,
          sentAtT1For59639Count: sentAtT1For59639.length,
          inc59639AtT1State: inc59639AtT1?.state,
          inc59639AtT1Step: inc59639AtT1?.meta.runningStep,
          inc59641AtT1Holder: inc59641AtT1?.meta.holder,
          noRepairTo: noRepairSent.at(-1)?.to,
          capBeforeNewDue,
          cosFailuresBeforeNewDueCount: cosFailuresBeforeNewDue.length,
          res59640Outcome: res59640.outcome,
          inc59640State: inc59640AfterHead?.state,
          res59642Outcome: res59642.outcome,
          inc59642State: inc59642AfterHead?.state,
          inc59642ResolvedInHistory: inc59642AfterHead?.history.some((h) => h.state === 'resolved'),
          inc59642RunningStep: inc59642AfterHead?.meta.runningStep,
          t2Climbed: tick2.climbed,
          repairStartsDeltaAtT2: repairStarts - repairStartsBeforeT2,
          inc59639AtT2Holder: inc59639AtT2?.meta.holder,
          inc59639AtT2RunningStep: inc59639AtT2?.meta.runningStep,
        });

        const ok =
          // C1: running step with who & new deadline, or message to capable seat (AUTHOR)
          inc59639AtT1?.state === 'acting' &&
          inc59639AtT1.meta.runningStep?.kind === 'repair' &&
          inc59639AtT1.meta.runningStep?.who === 'RUN-DOCTOR' &&
          Date.parse(inc59639AtT1.meta.deadlineAt) > NOW + 61 * 60_000 &&
          inc59641AtT1?.meta.holder === 'HAND-12' &&
          noRepairSent.some((m) => m.to === 'HAND-12') &&
          // E3: two rounds at once make one step and one message
          tick1b.climbed.length === 0 &&
          sentAtT1For59639.length === 1 &&
          // C2: not reported as missed before new deadline; after second deadline without new head, goes to next seat & no repeat step
          capBeforeNewDue.missing === 0 &&
          capBeforeNewDue.cards === 0 &&
          cosFailuresBeforeNewDue.length === 0 &&
          inc59639AtT2?.meta.holder !== 'RUN-DOCTOR' &&
          inc59639AtT2?.meta.runningStep === null &&
          repairStarts === repairStartsBeforeT2 &&
          // E1 & E2 & U1: passing new head resolves; failing new head ends old step & never writes resolved
          res59640.outcome === 'resolved' &&
          inc59640AfterHead?.state === 'resolved' &&
          res59642.outcome === 'reset' &&
          inc59642AfterHead?.state === 'detected' &&
          inc59642AfterHead?.meta.head === '444455556666' &&
          inc59642AfterHead?.meta.runningStep === null &&
          !inc59642AfterHead?.history.some((h) => h.state === 'resolved');

        if (!ok) {
          return simWorldFailure('OPEN-PR-WITH-A-FAILING-BASELINE-GETS-A-NEXT-STEP failed', JSON.stringify({
            inc59639AtT1,
            inc59641AtT1,
            capBeforeNewDue,
            cosFailuresBeforeNewDueCount: cosFailuresBeforeNewDue.length,
            res59640Outcome: res59640.outcome,
            res59642Outcome: res59642.outcome,
            inc59639AtT2,
          }));
        }
        return { ok: true };
      } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(noRepairRoot, { recursive: true, force: true });
      }
    },
  },
];
