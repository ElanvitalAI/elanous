// COS-RX-OVERDUE-ESCALATE-REST-U1 — Overdue rx judge-greens with no owner response escalates along the ladder.
// C1: rx judge-greens 기한 지남 · 주인 무응답 (overdue judge-greens RX with no owner response triggers escalation across COS prescription ledger, elan-ledger op sweep, core4 board/council, and pipeline council).
// E1: the piece of COS-RX-OVERDUE-ESCALATE already delivered (in-deadline RX produces 0 escalations) stays pinned.
// U1: synthetic overdue judge-greens RX input at the real entry points against fake devices in ctx.universeRoot.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { boardCard, core4Council, foldBoard, type BoardInputs, type BodyFact } from '../../../coordination/board.js';
import { loadCore4Policy, readBoardChecked, writeBoard } from '../../../coordination/board-live.js';
import { loadTerrainInputs } from '../../../coordination/terrain-live.js';
import { loadElanLedgerPolicy, readRx, run as runLedger } from '../../../kit/elan-ledger/index.js';
import { observePrescription, openPrescription, prescriptionFile, readPrescriptions } from '../../../kit/mail-door/cos-prescriptions.js';
import { MINUTE, parseCouncilPolicy, prescribe, reviewRx, type CouncilState, type SignalVerdict, type StageRow } from '../../../kit/pipeline-council/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const COUNCIL_POLICY_PATH = join(REPO, 'graphs', 'policies', 'pipeline-council.yaml');

function loadShippedCouncilPolicy() {
  const { policy, errors } = parseCouncilPolicy(parseYaml(readFileSync(COUNCIL_POLICY_PATH, 'utf8')));
  if (!policy || errors.length) throw new Error(`pipeline-council policy invalid: ${errors.join('; ')}`);
  return policy;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-RX-OVERDUE-ESCALATE-REST-U1',
    title: 'Overdue rx judge-greens with no owner response escalates along the ladder',
    async run(ctx) {
      const seedOffsetMs = ctx.seed * 60_000;
      const baseMs = Date.parse('2026-12-26T00:00:00.000Z') + seedOffsetMs;
      const openedAt = new Date(baseMs);
      const dueAt = new Date(baseMs + 3_600_000);
      const beforeEdge = new Date(dueAt.getTime() - 1);
      const pastEdge = new Date(dueAt.getTime() + 1);
      const rxId = 'judge-greens';

      // 1. COS prescription ledger (observePrescription): in-deadline → 0 escalations; overdue judge-greens with no owner fulfillment → JUDGE-BUTLER → TC → OP (no duplicate OP cards)
      const cosRoot = join(ctx.universeRoot, `cos-rx-u1-s${ctx.seed}`);
      const mail = new MsgStore(join(cosRoot, 'messages.db'));
      try {
        const file = prescriptionFile(cosRoot);
        openPrescription(file, {
          id: rxId,
          owner: 'JUDGE-BUTLER',
          deputy: 'TC',
          dueAt: dueAt.toISOString(),
          verify: 'greens_per_hour >= 10',
        }, openedAt);

        // E1 pinned: in-deadline produces 0 escalations
        const obsBefore = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, beforeEdge, mail);
        const obsAtDue = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, dueAt, mail);
        const inDeadlineMails = mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>;
        if (obsBefore.status !== 'open' || obsBefore.missed !== 0 || obsAtDue.status !== 'open' || obsAtDue.missed !== 0 || inDeadlineMails.length !== 0) {
          return simWorldFailure(
            'in-deadline judge-greens RX escalated',
            `expected status=open missed=0 mails=0; got before=${obsBefore.missed} atDue=${obsAtDue.missed} mails=${inDeadlineMails.length}`,
          );
        }

        // C1: overdue judge-greens with no owner response escalates along JUDGE-BUTLER → TC → OP without duplicate OP cards
        const esc1 = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, pastEdge, mail);
        const esc2 = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, new Date(dueAt.getTime() + 60_000), mail);
        const esc3 = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, new Date(dueAt.getTime() + 120_000), mail);
        const esc4 = observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, new Date(dueAt.getTime() + 180_000), mail);
        const escRecipients = (mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>).map(r => r.recipient);

        ctx.recorder.event('cos.rx.judge-greens.overdue', {
          seed: ctx.seed,
          missed: [esc1.missed, esc2.missed, esc3.missed, esc4.missed],
          recipients: escRecipients,
        });

        if (
          esc1.missed !== 1 || esc1.status !== 'ongoing'
          || esc2.missed !== 2 || esc2.status !== 'handed'
          || esc3.missed !== 3 || esc3.status !== 'handed'
          || esc4.missed !== 3
          || escRecipients.join(',') !== 'REVIEW-LOOP,TC,OP'
          || readPrescriptions(file).length !== 1
        ) {
          return simWorldFailure(
            'overdue judge-greens COS RX did not escalate along ladder',
            `expected REVIEW-LOOP,TC,OP with missed 1/2/3/3; got ${escRecipients.join(',')} missed=${esc1.missed}/${esc2.missed}/${esc3.missed}/${esc4.missed}`,
          );
        }

        // A malformed observation must be rejected by the shipped validation, not by an incidental TypeError.
        let malformedResult = 'no error';
        try {
          observePrescription(file, rxId, { fulfilled: false, result: undefined as unknown as string }, pastEdge, mail);
        } catch (error) {
          malformedResult = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
        if (malformedResult !== 'Error: Prescription observation requires a result') {
          return simWorldFailure('malformed prescription observation', `expected Error: Prescription observation requires a result; observed ${malformedResult}`);
        }

        // Failure is not a success: invalid clock and corrupted deadline must throw
        let invalidClockThrew = false;
        try {
          observePrescription(file, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, new Date('not-a-date'), mail);
        } catch {
          invalidClockThrew = true;
        }
        if (!invalidClockThrew) return simWorldFailure('invalid clock accepted', 'expected invalid clock to throw');

        const badFile = prescriptionFile(join(ctx.universeRoot, `cos-rx-u1-bad-s${ctx.seed}`));
        mkdirSync(join(ctx.universeRoot, `cos-rx-u1-bad-s${ctx.seed}`, 'cos'), { recursive: true });
        appendFileSync(badFile, `${JSON.stringify({ id: rxId, owner: 'JUDGE-BUTLER', deputy: 'TC', dueAt: 'not-a-date', verify: 'greens_per_hour >= 10', status: 'open', missed: 0, at: openedAt.toISOString() })}\n`);
        let invalidDueThrew = false;
        try {
          observePrescription(badFile, rxId, { fulfilled: false, result: 'greens_per_hour = 0' }, dueAt, mail);
        } catch {
          invalidDueThrew = true;
        }
        if (!invalidDueThrew) return simWorldFailure('corrupted deadline accepted', 'expected corrupted dueAt row to throw');
      } finally {
        mail.close();
      }

      // 2. Elan-ledger op family sweep on judge-greens: overdue with greens_per_hour=0 → handoff TC → handoff OP → escalated (idempotent on replay)
      const ledgerPolicy = loadElanLedgerPolicy();
      const handoffStepMs = (ledgerPolicy.rx.handoffDueMin * 60_000) + 1;
      const sweepRoot = join(ctx.universeRoot, `cos-sweep-u1-s${ctx.seed}`);
      const sweepFile = prescriptionFile(sweepRoot);
      openPrescription(sweepFile, {
        id: rxId,
        owner: 'JUDGE-BUTLER',
        deputy: 'TC',
        dueAt: dueAt.toISOString(),
        verify: 'greens_per_hour >= 10',
      }, openedAt);
      const sweepAt = (at: Date) => runLedger({
        universeRoot: sweepRoot,
        family: 'op',
        now: at,
        triage: [],
        read: key => (key === 'greens_per_hour' ? 0 : null),
      });
      const sweepBefore = await sweepAt(dueAt);
      if (sweepBefore.steps.length !== 0) {
        return simWorldFailure('in-deadline elan-ledger sweep escalated', `expected 0 steps at dueAt; got ${sweepBefore.steps.length}`);
      }
      const sweep1 = await sweepAt(pastEdge);
      const sweep1Replay = await sweepAt(pastEdge);
      const [row1] = readRx(sweepFile);
      if (sweep1.steps.length !== 1 || sweep1Replay.steps.length !== 0 || row1?.actor !== 'TC' || row1?.step !== 1 || row1?.status !== 'handoff') {
        return simWorldFailure(
          'overdue judge-greens elan-ledger step 1 failed',
          `expected 1 handoff to TC and 0 on replay; got steps=${sweep1.steps.length}/${sweep1Replay.steps.length} actor=${row1?.actor} status=${row1?.status}`,
        );
      }
      const t2 = new Date(pastEdge.getTime() + handoffStepMs);
      const sweep2 = await sweepAt(t2);
      const [row2] = readRx(sweepFile);
      if (sweep2.steps.length !== 1 || row2?.actor !== 'OP' || row2?.step !== 2 || row2?.status !== 'handoff') {
        return simWorldFailure(
          'overdue judge-greens elan-ledger step 2 failed',
          `expected 1 handoff to OP; got steps=${sweep2.steps.length} actor=${row2?.actor} status=${row2?.status}`,
        );
      }
      const t3 = new Date(t2.getTime() + handoffStepMs);
      const sweep3 = await sweepAt(t3);
      const [row3] = readRx(sweepFile);
      if (sweep3.steps.length !== 1 || row3?.status !== 'escalated') {
        return simWorldFailure(
          'overdue judge-greens elan-ledger final escalation failed',
          `expected status=escalated; got steps=${sweep3.steps.length} status=${row3?.status}`,
        );
      }

      // The outside council state is synthetic; read and judge it through the same
      // whole-board entry used by `eln fed board`, rather than fabricating BoardInputs.
      const liveRoot = join(ctx.universeRoot, `cos-live-u1-s${ctx.seed}`);
      const liveCouncil = join(liveRoot, 'cos', 'council');
      mkdirSync(liveCouncil, { recursive: true });
      writeFileSync(join(liveCouncil, 'state.json'), JSON.stringify({ rx: [
        // The board re-check uses its own wall clock; an epoch due date keeps this
        // synthetic overdue row stable on every host while `pastEdge` stays the
        // scenario's injected first-read clock.
        { id: rxId, stage: 'judge', owner: 'JUDGE-BUTLER', holder: 'REVIEW-LOOP', due: '1970-01-01T00:00:00.000Z', status: 'open' },
        { id: 'land-ready', stage: 'land', owner: 'TRAIN-MANAGER', holder: 'TRAIN-MANAGER', due: '9999-12-31T00:00:00.000Z', status: 'open' },
      ] }));
      // A fresh synthetic body keeps the in-deadline control from escalating for
      // the independent missing-body reason on the entry's mandatory re-read.
      const trainBody = join(liveRoot, 'loop-agents', 'train-manager');
      mkdirSync(trainBody, { recursive: true });
      writeFileSync(join(trainBody, 'last-tick.json'), '{}');
      const judgeBody = join(liveRoot, 'loop-agents', 'review-loop');
      mkdirSync(judgeBody, { recursive: true });
      writeFileSync(join(judgeBody, 'last-tick.json'), '{}');
      const live = await readBoardChecked({ stateRoot: liveRoot, seatState: join(liveRoot, 'seat-state'), now: pastEdge });
      const source = live.board.sources.find(s => s.id === 'council-rx');
      const liveRx = live.board.rx.find(r => r.id === rxId);
      const liveEsc = live.tick.escalations.filter(e => e.evidence.includes(`rx:${rxId}`));
      if (!source?.ok || !liveRx?.overdue || liveRx.ownerAlive !== true
        || !live.board.contradictions.some(c => c.kind === 'rx-overdue' && c.evidence.includes(`rx:${rxId}`))
        || liveEsc.length !== 1 || liveEsc[0]?.organ !== 'TC' || liveEsc[0]?.to !== 'TC'
        || live.tick.escalations.some(e => e.evidence.includes('rx:land-ready'))) {
        return simWorldFailure('live board overdue judge-greens escalation failed', JSON.stringify({ source, liveRx, liveEsc }));
      }

      // 3. Core4 board fold + council: overdue judge-greens with silent/no-response owner → rx-overdue + rx-owner-no-body + escalation to TC
      const core4Policy = loadCore4Policy();
      const makeBoard = (at: Date, ownerAlive: boolean): BoardInputs => ({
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
        rx: [{ id: rxId, stage: 'judge', owner: 'JUDGE-BUTLER', holder: 'JUDGE-BUTLER', due: dueAt.toISOString(), status: 'open', from: 'COS-council' }],
        bodies: [{ actor: 'JUDGE-BUTLER', kind: 'loop', alive: ownerAlive, lastTickAt: ownerAlive ? at.toISOString() : openedAt.toISOString(), deputy: 'TC', up: 'OP' }],
        kpi: null,
      });

      const boardInDeadline = foldBoard(makeBoard(dueAt, true));
      const tickInDeadline = core4Council(boardInDeadline, core4Policy, []);
      if (boardInDeadline.rx[0]?.overdue !== false || tickInDeadline.escalations.length !== 0) {
        return simWorldFailure('in-deadline core4 board escalated', `expected 0 escalations at dueAt; got ${tickInDeadline.escalations.length}`);
      }

      const boardOverdueSilent = foldBoard(makeBoard(pastEdge, false));
      const tickOverdueSilent = core4Council(boardOverdueSilent, core4Policy, ['rx-owner-no-body:judge-greens']);
      if (
        boardOverdueSilent.rx[0]?.overdue !== true
        || boardOverdueSilent.rx[0]?.ownerAlive !== false
        || !boardOverdueSilent.contradictions.some(c => c.kind === 'rx-overdue' && c.evidence.includes('rx:judge-greens'))
        || !boardOverdueSilent.contradictions.some(c => c.kind === 'rx-owner-no-body' && c.evidence.includes('rx:judge-greens'))
        || tickOverdueSilent.escalations.length !== 1
        || tickOverdueSilent.escalations[0]?.to !== 'TC'
        || tickOverdueSilent.escalations[0]?.organ !== 'TC'
      ) {
        return simWorldFailure(
          'overdue silent judge-greens core4 board escalation failed',
          `expected 1 escalation to TC with rx-overdue and rx-owner-no-body; got ${JSON.stringify(tickOverdueSilent.escalations)}`,
        );
      }

      // 4. Pipeline council reviewRx: overdue greens_per_hour on judge stage climbs JUDGE-BUTLER → COS → OP → DIRECTOR
      const councilPolicy = loadShippedCouncilPolicy();
      const judgeStage: StageRow = { id: 'judge', label: '판정', owner: 'JUDGE-BUTLER', state: 'red', red: ['greens_per_hour'], unmeasured: [], prescription: null };
      const redVerdict: SignalVerdict = { id: 'greens_per_hour', stage: 'judge', domain: '판정', red: true, values: [0, 10], depth: 10 };
      const prescribed = prescribe({ rx: [], notices: {} } as CouncilState, councilPolicy, judgeStage, 'greens_per_hour', [redVerdict], [], openedAt.getTime());
      if (!prescribed.opened) {
        return simWorldFailure('council prescribe judge-greens failed', 'expected an open council Rx');
      }
      const councilDue1 = Date.parse(prescribed.opened.due);
      const step1 = reviewRx(prescribed.state, councilPolicy, [redVerdict], councilDue1, { 'JUDGE-BUTLER': 'TC' });
      const step1Actions = step1.actions.map(a => `${a.kind}:${a.to}`);
      if (step1.state.rx[0]?.step !== 1 || step1.state.rx[0]?.holder !== 'COS' || !step1Actions.includes('mail:COS') || !step1Actions.includes('nudge:JUDGE-BUTLER') || !step1Actions.includes('nudge:TC')) {
        return simWorldFailure(
          'pipeline council judge-greens step 1 failed',
          `expected step=1 holder=COS with mail:COS,nudge:JUDGE-BUTLER,nudge:TC; got step=${step1.state.rx[0]?.step} actions=${step1Actions.join(',')}`,
        );
      }
      const councilDue2 = Date.parse(step1.state.rx[0]!.due);
      const step2 = reviewRx(step1.state, councilPolicy, [redVerdict], councilDue2, { 'JUDGE-BUTLER': 'TC' });
      if (step2.state.rx[0]?.step !== 2 || step2.state.rx[0]?.holder !== 'OP' || !step2.actions.some(a => a.kind === 'op-card' && a.to === 'OP')) {
        return simWorldFailure(
          'pipeline council judge-greens step 2 failed',
          `expected step=2 holder=OP op-card; got step=${step2.state.rx[0]?.step} actions=${JSON.stringify(step2.actions)}`,
        );
      }
      const councilDue3 = Date.parse(step2.state.rx[0]!.due);
      const step3 = reviewRx(step2.state, councilPolicy, [redVerdict], councilDue3, { 'JUDGE-BUTLER': 'TC' });
      if (step3.state.rx[0]?.step !== 3 || step3.state.rx[0]?.holder !== 'DIRECTOR' || step3.state.rx[0]?.status !== 'escalated' || !step3.actions.some(a => a.kind === 'joint-p0' && a.to === 'DIRECTOR')) {
        return simWorldFailure(
          'pipeline council judge-greens step 3 failed',
          `expected step=3 holder=DIRECTOR joint-p0; got step=${step3.state.rx[0]?.step} actions=${JSON.stringify(step3.actions)}`,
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
      return additionalScenarios[0]!.run(ctx);
    },
  },
];

const NOW = new Date('2026-12-26T01:00:00.000Z');
const PAST_DUE = new Date(NOW.getTime() - 15 * MINUTE).toISOString();
const FUTURE_DUE = new Date(NOW.getTime() + 45 * MINUTE).toISOString();

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome =>
  simWorldFailure(reason, typeof diff === 'string' ? diff : JSON.stringify(diff).slice(0, 2000));

function loadCouncilPolicy() {
  return loadTerrainInputs(REPO, null).council;
}

function makeBodies(at: string): BodyFact[] {
  return [
    { actor: 'JUDGE-BUTLER', kind: 'loop', alive: true, lastTickAt: at, deputy: 'TRAIN-MANAGER', up: 'TC' },
    { actor: 'TRAIN-MANAGER', kind: 'loop', alive: true, lastTickAt: at, deputy: 'GATE-DESK', up: 'TC' },
    { actor: 'COS', kind: 'loop', alive: true, lastTickAt: at, deputy: 'OP', up: 'OP' },
  ];
}

function makeBoardInputs(dueJudge: string, dueLand: string): BoardInputs {
  return {
    at: NOW.toISOString(),
    windowMin: 120,
    supplier: 'GUARDIAN',
    sources: [
      { id: 'council-rx', ok: true, at: NOW.toISOString(), ref: 'cos/council/state.json' },
      { id: 'bodies', ok: true, at: NOW.toISOString(), ref: 'liaison-map' },
    ],
    terrain: null,
    pressure: null,
    stageSlots: null,
    desk: null,
    leases: null,
    spot: null,
    laneRooms: null,
    hostLedger: null,
    registry: null,
    rx: [
      { id: 'judge-greens', stage: 'judge', owner: 'JUDGE-BUTLER', holder: 'JUDGE-BUTLER', due: dueJudge, status: 'open', from: 'COS-council' },
      { id: 'land-ready', stage: 'land', owner: 'TRAIN-MANAGER', holder: 'TRAIN-MANAGER', due: dueLand, status: 'open', from: 'COS-council' },
    ],
    bodies: makeBodies(NOW.toISOString()),
    kpi: { landsPerHour: 30, greensPerHour: 2 },
  };
}

const additionalScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-RX-OVERDUE-ESCALATE-REST-U1',
    title: 'COS escalates overdue rx judge-greens when deadline passes with no owner response',
    async run(ctx) {
      const core4Policy = loadCore4Policy();
      const councilPolicy = loadCouncilPolicy();
      const boardRoot = join(ctx.universeRoot, 'board');
      mkdirSync(boardRoot, { recursive: true });

      // ── C1 / U1: rx judge-greens deadline passed, owner alive but no response -> rx-overdue + core4 escalation
      const board = foldBoard(makeBoardInputs(PAST_DUE, FUTURE_DUE));
      const rxJudge = board.rx.find(r => r.id === 'judge-greens');
      const rxLand = board.rx.find(r => r.id === 'land-ready');
      if (!rxJudge || rxJudge.overdue !== true) {
        return fail('rx judge-greens must be marked overdue when due < now', rxJudge);
      }
      if (!rxLand || rxLand.overdue !== false) {
        return fail('E1: non-overdue rx land-ready must stay overdue=false', rxLand);
      }

      const overdueContradictions = board.contradictions.filter(c => c.kind === 'rx-overdue');
      if (overdueContradictions.length !== 1 || overdueContradictions[0]!.owner !== 'COS' || overdueContradictions[0]!.stage !== 'judge' || !overdueContradictions[0]!.evidence.includes('rx:judge-greens')) {
        return fail('expected exactly 1 rx-overdue contradiction for judge-greens owned by COS', overdueContradictions);
      }

      const tick = core4Council(board, core4Policy, []);
      const rxEsc = tick.escalations.filter(e => e.evidence.includes('rx:judge-greens'));
      if (rxEsc.length !== 1 || rxEsc[0]!.kind !== 'sub-blocked' || rxEsc[0]!.organ !== 'TC' || rxEsc[0]!.to !== 'TC' || !rxEsc[0]!.why.includes('기한 지남')) {
        return fail('expected core4 sub-blocked escalation for overdue rx judge-greens', rxEsc);
      }
      if (tick.escalations.some(e => e.evidence.includes('rx:land-ready'))) {
        return fail('E1: non-overdue rx land-ready must not be escalated', tick.escalations);
      }

      const cosCard = boardCard(board, tick, 'COS');
      const tcCard = boardCard(board, tick, 'TC');
      if (!cosCard.rows.some(r => r.kind === 'rx-overdue' && r.evidence.includes('rx:judge-greens'))) {
        return fail('COS board card must contain rx-overdue row for judge-greens', cosCard.rows);
      }
      if (!tcCard.escalations.some(e => e.evidence.includes('rx:judge-greens'))) {
        return fail('TC board card must contain sub-blocked escalation for judge-greens', tcCard.escalations);
      }

      // Persist board + cards in ctx.universeRoot and verify repeated fold is idempotent
      const written = writeBoard(boardRoot, { board, tick, confirmed: [], transient: [] }, { COS: 'steward-mail', TC: 'tc-super-agent' });
      if (written.cards.length !== 2) return fail('expected 2 written board cards', written);
      const persistedCos = JSON.parse(readFileSync(written.cards[0]!, 'utf8'));
      const persistedTc = JSON.parse(readFileSync(written.cards[1]!, 'utf8'));
      if (!persistedCos.rows.some((r: { kind: string; evidence: string[] }) => r.kind === 'rx-overdue' && r.evidence.includes('rx:judge-greens'))) {
        return fail('persisted COS card must contain the overdue row', persistedCos);
      }
      if (!persistedTc.escalations.some((e: { evidence: string[] }) => e.evidence.includes('rx:judge-greens'))) {
        return fail('persisted TC card must contain the overdue escalation', persistedTc);
      }
      const boardRepeat = foldBoard(makeBoardInputs(PAST_DUE, FUTURE_DUE));
      if (boardRepeat.id !== board.id || boardRepeat.contradictions.filter(c => c.kind === 'rx-overdue').length !== 1) {
        return fail('repeated foldBoard must be idempotent', { a: board.id, b: boardRepeat.id });
      }

      // ── Pipeline council reviewRx ladder: judge-greens overdue with no owner resolution climbs owner -> COS -> OP -> DIRECTOR
      const t0 = NOW.getTime() - councilPolicy.meeting.due_min * MINUTE;
      const judgeStage: StageRow = { id: 'judge', label: '판정', owner: 'JUDGE-BUTLER', state: 'red', red: ['greens_per_hour'], unmeasured: [], prescription: null };
      const redVerdict: SignalVerdict = { id: 'greens_per_hour', stage: 'judge', domain: '판정', red: true, values: [2], depth: 8 };
      let state: CouncilState = { rx: [], notices: {} };
      const opened = prescribe(state, councilPolicy, judgeStage, 'greens_per_hour', [redVerdict], [], t0);
      if (!opened.opened || opened.opened.holder !== 'JUDGE-BUTLER') {
        return fail('prescribe must open judge greens_per_hour Rx on JUDGE-BUTLER', opened);
      }
      state = opened.state;

      // Before deadline: no escalation
      const beforeDue = reviewRx(state, councilPolicy, [redVerdict], t0 + 10 * MINUTE, { 'JUDGE-BUTLER': 'TRAIN-MANAGER' });
      if (beforeDue.actions.length !== 0 || beforeDue.state.rx[0]!.step !== 0) {
        return fail('before deadline passes, reviewRx must not escalate', beforeDue);
      }

      // At deadline (owner has not resolved): step 1 -> COS + nudge owner + nudge deputy
      const step1 = reviewRx(state, councilPolicy, [redVerdict], NOW.getTime(), { 'JUDGE-BUTLER': 'TRAIN-MANAGER' });
      const rx1 = step1.state.rx[0]!;
      if (rx1.step !== 1 || rx1.holder !== 'COS' || !step1.actions.some(a => a.kind === 'mail' && a.to === 'COS') || !step1.actions.some(a => a.kind === 'nudge' && a.to === 'JUDGE-BUTLER')) {
        return fail('at deadline, reviewRx must escalate judge-greens to COS and nudge owner', { rx1, actions: step1.actions });
      }

      // Idempotency: re-running reviewRx immediately at same timestamp does not double-escalate
      const step1Again = reviewRx(step1.state, councilPolicy, [redVerdict], NOW.getTime(), { 'JUDGE-BUTLER': 'TRAIN-MANAGER' });
      if (step1Again.actions.length !== 0 || step1Again.state.rx[0]!.step !== 1) {
        return fail('repeated reviewRx at same timestamp must not double-escalate', step1Again);
      }

      // Next due: step 2 -> OP card; next due: step 3 -> DIRECTOR (status: escalated)
      const step2 = reviewRx(step1.state, councilPolicy, [redVerdict], NOW.getTime() + councilPolicy.meeting.due_min * MINUTE, { 'JUDGE-BUTLER': 'TRAIN-MANAGER' });
      if (step2.state.rx[0]!.step !== 2 || step2.state.rx[0]!.holder !== 'OP' || !step2.actions.some(a => a.kind === 'op-card' && a.to === 'OP')) {
        return fail('second overdue window must escalate to OP card', step2);
      }
      const step3 = reviewRx(step2.state, councilPolicy, [redVerdict], NOW.getTime() + 2 * councilPolicy.meeting.due_min * MINUTE, { 'JUDGE-BUTLER': 'TRAIN-MANAGER' });
      if (step3.state.rx[0]!.step !== 3 || step3.state.rx[0]!.holder !== 'DIRECTOR' || step3.state.rx[0]!.status !== 'escalated' || !step3.actions.some(a => a.kind === 'joint-p0' && a.to === 'DIRECTOR')) {
        return fail('third overdue window must escalate to DIRECTOR (status: escalated)', step3);
      }

      // Write final council state artifact inside universeRoot
      const councilDir = join(ctx.universeRoot, 'cos/council');
      mkdirSync(councilDir, { recursive: true });
      writeFileSync(join(councilDir, 'state.json'), JSON.stringify(step3.state));

      ctx.recorder.event('rx-overdue-escalated', {
        boardId: board.id,
        overdueCount: overdueContradictions.length,
        escalatedTo: [rxEsc[0]!.to, step1.state.rx[0]!.holder, step2.state.rx[0]!.holder, step3.state.rx[0]!.holder],
      });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
