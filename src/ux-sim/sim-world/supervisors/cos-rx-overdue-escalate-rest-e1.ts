// COS-RX-OVERDUE-ESCALATE-REST-E1 — COS RX within deadline produces zero escalations.
// C1: 기한 안 rx → 상향 0 (in-deadline RX across COS prescription ledger, elan-ledger op sweep, core4 board, and pipeline council produces 0 escalations).
// E1: the piece of COS-RX-OVERDUE-ESCALATE already delivered (overdue RX escalates along its ladder without duplicate cards) stays pinned.
// U1: synthetic in-deadline and overdue RX inputs driven through the real entry points against fake devices in ctx.universeRoot.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { core4Council, foldBoard, type BoardInputs } from '../../../coordination/board.js';
import { loadCore4Policy } from '../../../coordination/board-live.js';
import { readRx, run as runLedger } from '../../../kit/elan-ledger/index.js';
import { observePrescription, openPrescription, prescriptionFile, readPrescriptions } from '../../../kit/mail-door/cos-prescriptions.js';
import { parseCouncilPolicy, prescribe, reviewRx, type CouncilState, type SignalVerdict, type StageRow } from '../../../kit/pipeline-council/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const COUNCIL_POLICY_PATH = join(REPO, 'graphs', 'policies', 'pipeline-council.yaml');

function loadShippedCouncilPolicy() {
  const { policy, errors } = parseCouncilPolicy(parseYaml(readFileSync(COUNCIL_POLICY_PATH, 'utf8')));
  if (!policy || errors.length) throw new Error(`pipeline-council policy invalid: ${errors.join('; ')}`);
  return policy;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-RX-OVERDUE-ESCALATE-REST-E1',
    title: 'COS RX within deadline produces zero escalations',
    async run(ctx) {
      const seedOffsetMs = ctx.seed * 60_000;
      const baseMs = Date.parse('2026-12-25T00:00:00.000Z') + seedOffsetMs;
      const openedAt = new Date(baseMs);
      const dueAt = new Date(baseMs + 3_600_000);
      const beforeMid = new Date(baseMs + 1_800_000);
      const beforeEdge = new Date(dueAt.getTime() - 1);
      const pastEdge = new Date(dueAt.getTime() + 1);
      const rxId = `COS-RX-E1-S${ctx.seed}`;

      // 1. COS prescription ledger (observePrescription): in-deadline (before & exact dueAt) → 0 escalations; overdue → pinned ladder
      const cosRoot = join(ctx.universeRoot, `cos-rx-s${ctx.seed}`);
      const mail = new MsgStore(join(cosRoot, 'messages.db'));
      try {
        const file = prescriptionFile(cosRoot);
        openPrescription(file, {
          id: rxId,
          owner: 'TRAIN-MANAGER',
          deputy: 'TC',
          dueAt: dueAt.toISOString(),
          verify: 'lands_per_hour >= 10',
        }, openedAt);

        const obsMid = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, beforeMid, mail);
        const obsBefore = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, beforeEdge, mail);
        const obsAtDue = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, dueAt, mail);
        const obsAtDueRepeat = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, dueAt, mail);
        const inDeadlineMails = mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>;

        ctx.recorder.event('cos.rx.in-deadline', {
          seed: ctx.seed,
          midMissed: obsMid.missed,
          beforeMissed: obsBefore.missed,
          atDueMissed: obsAtDue.missed,
          atDueRepeatMissed: obsAtDueRepeat.missed,
          mailCount: inDeadlineMails.length,
        });

        if (
          obsMid.status !== 'open' || obsMid.missed !== 0
          || obsBefore.status !== 'open' || obsBefore.missed !== 0
          || obsAtDue.status !== 'open' || obsAtDue.missed !== 0
          || obsAtDueRepeat.status !== 'open' || obsAtDueRepeat.missed !== 0
          || inDeadlineMails.length !== 0
          || readPrescriptions(file).length !== 1
        ) {
          return simWorldFailure(
            'in-deadline COS RX escalated',
            `expected status=open missed=0 mails=0 at mid/before/exact dueAt; got mid=${obsMid.missed} before=${obsBefore.missed} atDue=${obsAtDue.missed} repeat=${obsAtDueRepeat.missed} mails=${inDeadlineMails.length}`,
          );
        }

        // Failure is not a success: invalid clock and corrupted deadline must throw, never post or pass as 0
        let invalidClockThrew = false;
        try {
          observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, new Date('not-a-date'), mail);
        } catch {
          invalidClockThrew = true;
        }
        if (!invalidClockThrew) {
          return simWorldFailure('invalid clock accepted', 'expected invalid clock to throw');
        }
        const badFile = prescriptionFile(join(ctx.universeRoot, `cos-rx-bad-s${ctx.seed}`));
        mkdirSync(join(ctx.universeRoot, `cos-rx-bad-s${ctx.seed}`, 'cos'), { recursive: true });
        appendFileSync(badFile, `${JSON.stringify({ id: 'BAD-DUE', owner: 'TRAIN-MANAGER', deputy: 'TC', dueAt: 'not-a-date', verify: 'lands_per_hour >= 10', status: 'open', missed: 0, at: openedAt.toISOString() })}\n`);
        let invalidDueThrew = false;
        try {
          observePrescription(badFile, 'BAD-DUE', { fulfilled: false, result: 'lands_per_hour = 0' }, dueAt, mail);
        } catch {
          invalidDueThrew = true;
        }
        if (!invalidDueThrew) {
          return simWorldFailure('corrupted deadline accepted', 'expected corrupted dueAt row to throw');
        }

        // E1: already-delivered overdue escalation stays pinned once past dueAt
        const esc1 = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, pastEdge, mail);
        const esc2 = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, new Date(dueAt.getTime() + 60_000), mail);
        const esc3 = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, new Date(dueAt.getTime() + 120_000), mail);
        const esc4 = observePrescription(file, rxId, { fulfilled: false, result: 'lands_per_hour = 0' }, new Date(dueAt.getTime() + 180_000), mail);
        const escRecipients = (mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>).map(r => r.recipient);

        if (
          esc1.missed !== 1 || esc1.status !== 'ongoing'
          || esc2.missed !== 2 || esc2.status !== 'handed'
          || esc3.missed !== 3 || esc3.status !== 'handed'
          || esc4.missed !== 3
          || escRecipients.join(',') !== 'TRAIN-MANAGER,TC,OP'
        ) {
          return simWorldFailure(
            'overdue COS RX escalation regressed',
            `expected TRAIN-MANAGER,TC,OP with missed 1/2/3/3; got ${escRecipients.join(',')} missed=${esc1.missed}/${esc2.missed}/${esc3.missed}/${esc4.missed}`,
          );
        }
      } finally {
        mail.close();
      }

      // 2. Elan-ledger op family sweep on cos/prescriptions.jsonl: in-deadline → 0 steps; overdue → 1 handoff (idempotent on replay)
      const sweepRoot = join(ctx.universeRoot, `cos-sweep-s${ctx.seed}`);
      const sweepFile = prescriptionFile(sweepRoot);
      openPrescription(sweepFile, {
        id: `${rxId}-SWEEP`,
        owner: 'TRAIN-MANAGER',
        deputy: 'TC',
        dueAt: dueAt.toISOString(),
        verify: 'lands_per_hour >= 10',
      }, openedAt);
      const sweepAt = (at: Date) => runLedger({
        universeRoot: sweepRoot,
        family: 'op',
        now: at,
        triage: [],
        read: key => (key === 'lands_per_hour' ? 0 : null),
      });
      const sweepBefore = await sweepAt(beforeEdge);
      const sweepBoundary = await sweepAt(dueAt);
      const [beforeStored] = readRx(sweepFile);
      if (sweepBefore.steps.length !== 0 || sweepBoundary.steps.length !== 0 || beforeStored?.step !== 0 || beforeStored?.status !== 'open') {
        return simWorldFailure(
          'in-deadline elan-ledger op sweep escalated',
          `expected 0 steps and open status at before/due; got before=${sweepBefore.steps.length} due=${sweepBoundary.steps.length} status=${beforeStored?.status}`,
        );
      }
      const sweepOverdue = await sweepAt(pastEdge);
      const sweepReplay = await sweepAt(pastEdge);
      const [afterStored] = readRx(sweepFile);
      if (sweepOverdue.steps.length !== 1 || sweepReplay.steps.length !== 0 || afterStored?.actor !== 'TC' || afterStored?.step !== 1 || afterStored?.status !== 'handoff') {
        return simWorldFailure(
          'overdue elan-ledger op sweep regressed',
          `expected 1 handoff to TC and 0 on replay; got steps=${sweepOverdue.steps.length}/${sweepReplay.steps.length} actor=${afterStored?.actor} status=${afterStored?.status}`,
        );
      }

      // 3. Core4 board fold + council: in-deadline RX → overdue=false, 0 rx-overdue, 0 escalations; overdue RX → 1 escalation
      const core4Policy = loadCore4Policy();
      const baseBoard = (at: Date, due: Date): BoardInputs => ({
        at: at.toISOString(),
        windowMin: 120,
        supplier: 'GUARDIAN',
        sources: [{ id: 'council-rx', ok: true, at: at.toISOString(), ref: 'cos/council/state.json' }],
        terrain: null,
        pressure: null,
        stageSlots: null,
        desk: null,
        leases: null,
        spot: null,
        laneRooms: null,
        hostLedger: null,
        registry: null,
        rx: [{ id: `${rxId}-BOARD`, stage: 'pregate', owner: 'GATE-DESK', holder: 'GATE-DESK', due: due.toISOString(), status: 'open', from: 'cos' }],
        bodies: [{ actor: 'GATE-DESK', kind: 'loop', alive: true, lastTickAt: at.toISOString(), deputy: null, up: 'TC' }],
        kpi: null,
      });
      const boardBefore = foldBoard(baseBoard(beforeEdge, dueAt));
      const tickBefore = core4Council(boardBefore, core4Policy, []);
      const boardAtDue = foldBoard(baseBoard(dueAt, dueAt));
      const tickAtDue = core4Council(boardAtDue, core4Policy, []);
      if (
        boardBefore.rx[0]?.overdue !== false || boardBefore.contradictions.some(c => c.kind === 'rx-overdue') || tickBefore.escalations.length !== 0
        || boardAtDue.rx[0]?.overdue !== false || boardAtDue.contradictions.some(c => c.kind === 'rx-overdue') || tickAtDue.escalations.length !== 0
      ) {
        return simWorldFailure(
          'in-deadline core4 board RX escalated',
          `expected overdue=false and 0 escalations; got before=${tickBefore.escalations.length} atDue=${tickAtDue.escalations.length}`,
        );
      }
      const boardOverdue = foldBoard(baseBoard(pastEdge, dueAt));
      const tickOverdue = core4Council(boardOverdue, core4Policy, []);
      if (
        boardOverdue.rx[0]?.overdue !== true
        || !boardOverdue.contradictions.some(c => c.kind === 'rx-overdue')
        || tickOverdue.escalations.length !== 1
        || tickOverdue.escalations[0]?.to !== 'TC'
      ) {
        return simWorldFailure(
          'overdue core4 board RX escalation regressed',
          `expected 1 escalation to TC; got ${JSON.stringify(tickOverdue.escalations)}`,
        );
      }

      // 4. Pipeline council reviewRx: in-deadline RX → 0 actions, 0 escalations; at due → climbs to COS
      const councilPolicy = loadShippedCouncilPolicy();
      const claimStage: StageRow = { id: 'claim', label: 'claim', owner: 'DSP', state: 'red', red: ['assign_starvation'], unmeasured: [], prescription: null };
      const redVerdict: SignalVerdict = { id: 'assign_starvation', stage: 'claim', domain: 'claim', red: true, values: [500, 4], depth: 10 };
      const prescribed = prescribe({ rx: [], notices: {} } as CouncilState, councilPolicy, claimStage, 'assign_starvation', [redVerdict], [], openedAt.getTime());
      if (!prescribed.opened) {
        return simWorldFailure('council prescribe failed', 'expected an open council Rx');
      }
      const councilDueMs = Date.parse(prescribed.opened.due);
      const councilInDeadline = reviewRx(prescribed.state, councilPolicy, [redVerdict], councilDueMs - 1, { DSP: 'BRD' });
      if (
        councilInDeadline.actions.length !== 0
        || councilInDeadline.autopsy.length !== 0
        || councilInDeadline.state.rx[0]?.step !== 0
        || councilInDeadline.state.rx[0]?.holder !== 'DSP'
        || councilInDeadline.state.rx[0]?.status !== 'open'
      ) {
        return simWorldFailure(
          'in-deadline pipeline council RX escalated',
          `expected 0 actions and step=0 before due; got actions=${councilInDeadline.actions.length} step=${councilInDeadline.state.rx[0]?.step}`,
        );
      }
      const councilAtDue = reviewRx(councilInDeadline.state, councilPolicy, [redVerdict], councilDueMs, { DSP: 'BRD' });
      const councilActionKinds = councilAtDue.actions.map(a => `${a.kind}:${a.to}`);
      if (councilAtDue.state.rx[0]?.step !== 1 || councilAtDue.state.rx[0]?.holder !== 'COS' || !councilActionKinds.includes('mail:COS') || !councilActionKinds.includes('nudge:DSP')) {
        return simWorldFailure(
          'overdue pipeline council RX climb regressed',
          `expected step=1 holder=COS with mail:COS and nudge:DSP; got step=${councilAtDue.state.rx[0]?.step} actions=${councilActionKinds.join(',')}`,
        );
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: 0,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
