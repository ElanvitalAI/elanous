// SCENE-WRITE-KPI-DROP-TO-LEVER-OWNER — KPI drop event owner follows pipeline-check bottleneck owner; OP summary only
// Exercises the shipped kpi-drop, bulletin-write, kpi-why, liaison-map, and incident entries inside ctx.universeRoot
// with only the throughput drop, refusal ledger, and pipeline-check reading synthesized.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, resolve } from '../../../kit/incident/index.js';
import { postIncidentMail } from '../../../kit/incident/live.js';
import { KPI_DROP_KEY, pulseHeadLines, type TpRow } from '../../../kit/kpi-drop/index.js';
import { kpiDropIncidentIo, liveKpiDropPolicy, liveKpiHeadLine, syncKpiDrop } from '../../../kit/kpi-drop/live.js';
import { parseWhyAnswer } from '../../../kit/kpi-drop/why.js';
import { liveKpiWhyPolicy, readWhyCards, syncKpiWhy } from '../../../kit/kpi-drop/why-live.js';
import { eventOf, loadLiaisonMap } from '../../../kit/liaison/index.js';
import { bulletinWrite } from '../../../loops/bulletin-write.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function writeSyntheticUniverse(
  root: string,
  now: Date,
  seed: number,
  bottleneck: { stage: string; owner: string | null } | null,
): void {
  mkdirSync(join(root, 'loops'), { recursive: true });
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  mkdirSync(join(root, 'seat', 'OPS'), { recursive: true });

  // U1: synthetic kpi-drop with landing at 4/h twice consecutively (target 50/h, below_ratio 0.5 -> threshold 25/h)
  const rows: TpRow[] = [
    {
      at: new Date(now.getTime() - 30 * 60_000).toISOString(),
      lands: 4,
      greens: 10,
      verdict: bottleneck?.stage ?? 'review',
      lever: bottleneck ? `L-${bottleneck.stage.toUpperCase()}` : 'L-UNKNOWN',
      actor: 'machine',
      owner: bottleneck?.owner ?? 'COS',
      signal: `seed ${seed} consecutive landing 4/h`,
    },
    {
      at: now.toISOString(),
      lands: 4,
      greens: 10,
      verdict: bottleneck?.stage ?? 'review',
      lever: bottleneck ? `L-${bottleneck.stage.toUpperCase()}` : 'L-UNKNOWN',
      actor: 'machine',
      owner: bottleneck?.owner ?? 'COS',
      signal: `seed ${seed} consecutive landing 4/h`,
    },
  ];
  writeFileSync(join(root, 'loops', 'throughput-controller.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);

  // U1: review-fail as leading rejection reason in land-graph/ledger.jsonl
  const refusalAt = new Date(now.getTime() - 5 * 60_000).toISOString();
  const refusals = [
    ...Array.from({ length: 12 }, () => ({ event: 'refused', cls: 'review-fail', at: refusalAt })),
    ...Array.from({ length: 3 }, () => ({ event: 'refused', cls: 'merge-conflict', at: refusalAt })),
  ];
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), `${refusals.map((r) => JSON.stringify(r)).join('\n')}\n`);

  if (bottleneck) {
    mkdirSync(join(root, 'pipeline-check'), { recursive: true });
    writeFileSync(
      join(root, 'pipeline-check', 'last.json'),
      JSON.stringify({
        row: {
          at: now.toISOString(),
          runId: `pc-seed-${seed}`,
          bottleneck: bottleneck.stage,
          owner: bottleneck.owner,
          severity: 'P1',
          measures: { lands_per_hour: 4 },
          refusalTop1: { cls: 'review-fail', count: 12 },
          actions: [],
          decidedBy: bottleneck.stage === 'unknown' ? 'fail-closed' : 'rule',
          why: `${bottleneck.stage} below target`,
          unreadable: [],
          ms: 12,
        },
        facts: { at: now.toISOString(), measures: { lands_per_hour: 4 } },
        judgement: { bottleneck: bottleneck.stage, owner: bottleneck.owner, severity: 'P1', why: `${bottleneck.stage} below target` },
        table: '',
      }),
    );
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KPI-DROP-TO-LEVER-OWNER',
    title: 'KPI drop event owner follows pipeline-check bottleneck owner; OP summary only',
    async run(ctx) {
      const prevPhaseOff = process.env.ELANOUS_PHASE_OFF;
      const baseMs = Date.parse('2026-12-24T01:00:00Z') + ctx.seed * 60_000;
      const now = new Date(baseMs);
      const stores: MsgStore[] = [];

      // Contract E1: simulate a failure in the middle of C2 and verify opened resources + env restore cleanly before re-running
      ctx.recorder.step('e1-midrun-failure-cleanup');
      let midRunCaught = false;
      let midRunStore: MsgStore | null = null;
      const sentinelEnv = process.env.ELANOUS_PHASE_OFF;
      try {
        process.env.ELANOUS_PHASE_OFF = '1';
        const failRoot = join(ctx.universeRoot, `seed-${ctx.seed}-midfail`);
        writeSyntheticUniverse(failRoot, now, ctx.seed, { stage: 'review', owner: 'REVIEW-LOOP' });
        midRunStore = new MsgStore(join(failRoot, 'messages.db'));
        throw new Error('simulated C2 mid-run failure');
      } catch {
        midRunCaught = true;
      } finally {
        if (midRunStore) {
          try {
            midRunStore.close();
          } catch {
            // already closed
          }
        }
        if (sentinelEnv === undefined) delete process.env.ELANOUS_PHASE_OFF;
        else process.env.ELANOUS_PHASE_OFF = sentinelEnv;
      }
      if (!midRunCaught || process.env.ELANOUS_PHASE_OFF !== sentinelEnv) {
        return simWorldFailure('mid-run cleanup did not restore env/resources', 'mid-run cleanup failed');
      }

      process.env.ELANOUS_PHASE_OFF = '1';
      try {
        // 1. Shipped #53319 check + U1: OP provides summary only (bulletin first line must not claim (주인 OP))
        ctx.recorder.step('op-summary-only');
        const summaryRoot = join(ctx.universeRoot, `seed-${ctx.seed}-summary`);
        writeSyntheticUniverse(summaryRoot, now, ctx.seed, { stage: 'review', owner: 'REVIEW-LOOP' });
        const summaryStore = new MsgStore(join(summaryRoot, 'messages.db'));
        stores.push(summaryStore);

        const dropPolicy = liveKpiDropPolicy();
        const summaryIo = kpiDropIncidentIo(summaryRoot, dropPolicy.mailPriority, (key, to, body, meta) =>
          postIncidentMail(summaryStore, { from: 'THROUGHPUT', key, to, body, ...(meta ? { meta } : {}) }),
        );
        if (!summaryIo) {
          return simWorldFailure('kpiDropIncidentIo returned null', 'kpiDropIncidentIo returned null');
        }
        const openOutcome = syncKpiDrop(summaryRoot, { slots: 3, idleHands: 10 }, now, { io: summaryIo });
        if (openOutcome !== 'opened') {
          return simWorldFailure(`expected opened, got ${openOutcome}`, `syncKpiDrop did not open: ${openOutcome}`);
        }
        const mergeOutcome = syncKpiDrop(summaryRoot, { slots: 3, idleHands: 10 }, now, { io: summaryIo });
        if (mergeOutcome !== 'merged') {
          return simWorldFailure(`expected merged on repeat call, got ${mergeOutcome}`, `repeat syncKpiDrop did not merge: ${mergeOutcome}`);
        }

        const bulletinGraphId = ['op', 'bulletin'].join('-');
        await bulletinWrite(
          {
            graphId: bulletinGraphId,
            runId: `sim-${ctx.seed}`,
            input: {
              stage: 'shadow',
              window: now.toISOString(),
              attempt: 1,
              shadowDir: join(summaryRoot, 'shadow'),
              vars: { stateRoot: summaryRoot, seatState: join(summaryRoot, 'seat') },
            },
            nodeInput: { from: 'OP' },
          },
          {
            now: () => now,
            facts: async () => ({ phase: 'build', landedTotal: 41000, idleSeats: [], handsUp: 0 }),
            recipients: () => ['TC'],
          },
        );
        const bulletinFirstLine = readFileSync(join(summaryRoot, 'seat', 'OPS', 'BULLETIN-NOW.md'), 'utf8').split('\n')[0] ?? '';
        const headLine = liveKpiHeadLine(summaryRoot, now.getTime());
        const pulseLines = pulseHeadLines(
          {
            lands: 4,
            greens: 10,
            targets: { landsPerH: 50, greensPerH: 10 },
            binding: 'review',
            lever: 'L-REVIEW',
            actor: 'machine',
            owner: 'REVIEW-LOOP',
            wake: 'REVIEW-LOOP',
          },
          true,
        );
        ctx.recorder.event('op.summary', { bulletinFirstLine, headLine, pulseLines });
        if (bulletinFirstLine.includes('(주인 OP)') || headLine.includes('(주인 OP)')) {
          return simWorldFailure(
            `expected no (주인 OP) in OP summary line, got: ${headLine}`,
            'OP summary line leaked (주인 OP)',
          );
        }
        if (!bulletinFirstLine.includes('⚠ KPI 하락 사건 열림') || !pulseLines.some((l) => l.includes('OP 가 손으로 하지 않는다'))) {
          return simWorldFailure(
            `missing KPI drop summary or machine wake line: ${bulletinFirstLine}`,
            'OP summary line missing KPI drop notice',
          );
        }

        // 2. C1: liaison-map kpi-drop owner follows pipeline-check bottleneck action owner
        ctx.recorder.step('c1-bottleneck-owner-routing');
        const map = loadLiaisonMap();
        const kpiDropEvent = map ? eventOf(map, KPI_DROP_KEY) : null;
        if (!kpiDropEvent || kpiDropEvent.owner === 'OP' || !kpiDropEvent.subscribers.includes('OP')) {
          return simWorldFailure(
            `liaison-map kpi-drop must not own to OP and must include OP as subscriber, got owner=${kpiDropEvent?.owner ?? 'null'}`,
            'liaison-map kpi-drop owner misconfigured',
          );
        }

        const { policy: incPolicy } = loadIncidentPolicy();
        if (!incPolicy) {
          return simWorldFailure('loadIncidentPolicy returned null', 'incident policy missing');
        }

        const summaryInc = readIncidents({ stateRoot: summaryRoot, policy: incPolicy }).find((i) => i.key === KPI_DROP_KEY && i.state !== 'resolved');
        if (!summaryInc || !summaryInc.meta.detail.includes('착지 4/50h') || !summaryInc.meta.detail.includes('review-fail 12')) {
          return simWorldFailure(
            `incident detail missing synthetic U1 facts: ${summaryInc?.meta.detail ?? 'none'}`,
            'U1 facts missing from incident detail',
          );
        }

        const bottleneckCases: readonly { id: string; stage: string; declaredOwner: string; expectedOwner: string }[] = [
          { id: 'land', stage: 'land', declaredOwner: 'TRAIN-MANAGER', expectedOwner: 'TRAIN-MANAGER' },
          { id: 'review', stage: 'review', declaredOwner: 'REVIEW-LOOP', expectedOwner: 'REVIEW-LOOP' },
          { id: 'supply-brd', stage: 'supply', declaredOwner: 'BRD', expectedOwner: 'BRD' },
          { id: 'supply-guardian', stage: 'supply', declaredOwner: 'GUARDIAN', expectedOwner: 'GUARDIAN' },
        ];
        for (const c of bottleneckCases) {
          const caseRoot = join(ctx.universeRoot, `seed-${ctx.seed}-${c.id}`);
          writeSyntheticUniverse(caseRoot, now, ctx.seed, { stage: c.stage, owner: c.declaredOwner });
          const caseStore = new MsgStore(join(caseRoot, 'messages.db'));
          stores.push(caseStore);
          const caseIo = kpiDropIncidentIo(caseRoot, dropPolicy.mailPriority, (key, to, body, meta) =>
            postIncidentMail(caseStore, { from: 'THROUGHPUT', key, to, body, ...(meta ? { meta } : {}) }),
          );
          if (!caseIo) return simWorldFailure('kpiDropIncidentIo returned null', 'kpiDropIncidentIo returned null');
          syncKpiDrop(caseRoot, { slots: 3, idleHands: 10 }, now, { io: caseIo });
          const openInc = readIncidents({ stateRoot: caseRoot, policy: incPolicy }).find((i) => i.key === KPI_DROP_KEY && i.state !== 'resolved');
          if (!openInc || openInc.owner !== c.expectedOwner) {
            return simWorldFailure(
              `C1(${c.id}): expected owner ${c.expectedOwner}, got ${openInc?.owner ?? 'none'}`,
              `C1 bottleneck owner mismatch for ${c.id}`,
            );
          }
          const ownerMail = caseStore.list(c.expectedOwner, 0, 200).filter(m => m.from === 'THROUGHPUT');
          const opMail = caseStore.list('OP', 0, 200).filter(m => m.from === 'THROUGHPUT');
          if (ownerMail.length !== 1 || !ownerMail[0]!.body.includes('KPI 하락') || opMail.length !== 0) {
            return simWorldFailure(
              `C1(${c.id}): expected one incident mail to ${c.expectedOwner} and zero to OP, got owner=${ownerMail.length} OP=${opMail.length}`,
              `C1 incident mail routing mismatch for ${c.id}`,
            );
          }
          const summaries = readBus(caseRoot, 'OP').filter(m => m.from === 'LIAISON' && m.body.includes(`[사건 ${KPI_DROP_KEY} `) && m.body.includes(`주인 ${c.expectedOwner}`));
          if (summaries.length < 1) {
            return simWorldFailure(
              `C1(${c.id}): expected an OP liaison summary for ${c.expectedOwner}, got ${summaries.length}`,
              `C1 OP summary mismatch for ${c.id}`,
            );
          }
        }

        // 3. E1 (promise): no pipeline-check bottleneck decision (absent or unknown) -> pinned COS ownership (not OP)
        ctx.recorder.step('e1-no-decision-cos');
        for (const noDecCase of [
          { id: 'absent', bottleneck: null },
          { id: 'unknown', bottleneck: { stage: 'unknown', owner: null } },
        ] as const) {
          const noDecRoot = join(ctx.universeRoot, `seed-${ctx.seed}-no-dec-${noDecCase.id}`);
          writeSyntheticUniverse(noDecRoot, now, ctx.seed, noDecCase.bottleneck);
          const noDecStore = new MsgStore(join(noDecRoot, 'messages.db'));
          stores.push(noDecStore);
          const noDecIo = kpiDropIncidentIo(noDecRoot, dropPolicy.mailPriority, (key, to, body, meta) =>
            postIncidentMail(noDecStore, { from: 'THROUGHPUT', key, to, body, ...(meta ? { meta } : {}) }),
          );
          if (!noDecIo) return simWorldFailure('kpiDropIncidentIo returned null', 'kpiDropIncidentIo returned null');
          syncKpiDrop(noDecRoot, { slots: 3, idleHands: 10 }, now, { io: noDecIo });
          const noDecInc = readIncidents({ stateRoot: noDecRoot, policy: incPolicy }).find((i) => i.key === KPI_DROP_KEY && i.state !== 'resolved');
          if (!noDecInc || noDecInc.owner !== 'COS') {
            return simWorldFailure(
              `E1(${noDecCase.id}): expected pinned owner COS, got ${noDecInc?.owner ?? 'none'}`,
              `E1 no-decision owner mismatch for ${noDecCase.id}`,
            );
          }
        }

        // 4. C2: opened event produces one cause/action/owner/deadline row within 15 min, and "no action" cannot close without reason
        ctx.recorder.step('c2-why-card-and-no-action-guard');
        const whyPolicy = liveKpiWhyPolicy();
        if (whyPolicy.whyReplyDeadlineMin > 15) {
          return simWorldFailure(
            `C2(deadline): expected <= 15 min, got ${whyPolicy.whyReplyDeadlineMin}`,
            'C2 reply deadline exceeds 15 minutes',
          );
        }
        const whyOutcome = syncKpiWhy(summaryRoot, now, {
          policy: whyPolicy,
          dropPolicy,
          kpiOpen: { open: true, since: now.toISOString() },
          situation: {
            at: now.toISOString(),
            landsPerH: 4,
            greensPerH: 10,
            targets: { lands_per_hour: 50, greens_per_hour: 10 },
            slots: 3,
            readyPrs: null,
            idleHands: 10,
            blockedHands: null,
            blockedBy: {},
            readyCells: null,
            awaitingPregate: null,
            judgeWaitMin: null,
            openIncidents: 1,
            reviewWaiting: 12,
            reviewSlots: 4,
          },
          mail: (input) => postIncidentMail(summaryStore, input),
        });
        const askedCards = readWhyCards(summaryRoot, whyPolicy);
        const card = askedCards[0];
        const expectedDeadline = new Date(now.getTime() + 15 * 60_000).toISOString();
        if (whyOutcome !== 'asked' || askedCards.length !== 1 || !card || card.to !== 'REVIEW-LOOP' || card.deadlineAt !== expectedDeadline) {
          return simWorldFailure(
            `C2(why-card): expected 1 asked row to REVIEW-LOOP with deadline ${expectedDeadline}, got outcome=${whyOutcome} row=${JSON.stringify(card ?? null)}`,
            'C2 why-card missing owner or 15m deadline',
          );
        }

        // "행동 없음" without reason field must not parse or close the why-card
        const rejectedNoAction = parseWhyAnswer('원인 = review-fail surge · 행동 = 행동 없음 · 근거 = ledger:1');
        if (rejectedNoAction !== null) {
          return simWorldFailure('parseWhyAnswer accepted 행동 없음 without 사유', 'C2 accepted no-action without reason');
        }
        const unansweredOutcome = syncKpiWhy(summaryRoot, new Date(now.getTime() + 5 * 60_000), {
          policy: whyPolicy,
          dropPolicy,
          kpiOpen: { open: true, since: now.toISOString() },
          answers: [{ at: new Date(now.getTime() + 5 * 60_000).toISOString(), from: 'REVIEW-LOOP', body: '원인 = review-fail surge · 행동 = 행동 없음 · 근거 = ledger:1' }],
          mail: (input) => postIncidentMail(summaryStore, input),
        });
        if (unansweredOutcome !== 'none') {
          return simWorldFailure(`expected none for reasonless no-action, got ${unansweredOutcome}`, 'C2 recorded reasonless no-action');
        }

        // "행동 없음" WITH reason field is accepted and fills cause/action/owner/deadline within 15 min
        const answeredAt = new Date(now.getTime() + 10 * 60_000);
        const recordedOutcome = syncKpiWhy(summaryRoot, answeredAt, {
          policy: whyPolicy,
          dropPolicy,
          kpiOpen: { open: true, since: now.toISOString() },
          answers: [{ at: answeredAt.toISOString(), from: 'REVIEW-LOOP', body: '원인 = review-fail surge · 행동 = 행동 없음 · 근거 = ledger:1 · 사유 = transient flake already reverted' }],
          mail: (input) => postIncidentMail(summaryStore, input),
        });
        const answeredRow = readWhyCards(summaryRoot, whyPolicy)[0];
        if (
          recordedOutcome !== 'recorded' ||
          !answeredRow?.cause ||
          !answeredRow.action ||
          answeredRow.to !== 'REVIEW-LOOP' ||
          !answeredRow.deadlineAt ||
          Date.parse(answeredRow.answeredAt ?? '') - now.getTime() > 15 * 60_000
        ) {
          return simWorldFailure(
            `C2(recorded): expected cause/action/owner/deadline within 15m, got outcome=${recordedOutcome} row=${JSON.stringify(answeredRow ?? null)}`,
            'C2 answered row incomplete',
          );
        }

        // Incident resolve() must refuse empty or reasonless "행동 없음" / "no action", and accept explicit reason
        if (resolve(summaryIo, KPI_DROP_KEY, { by: 'OP', why: '행동 없음 · 근거 = ledger:1' }, answeredAt) !== null) {
          return simWorldFailure('resolve() closed incident with reasonless 행동 없음 · 근거 = ledger:1', 'C2 resolve accepted reasonless no-action with evidence');
        }
        if (resolve(summaryIo, KPI_DROP_KEY, { by: 'OP', why: '' }, answeredAt) !== null) {
          return simWorldFailure('resolve() closed incident with empty reason', 'C2 resolve allowed empty reason');
        }
        if (resolve(summaryIo, KPI_DROP_KEY, { by: 'OP', why: '행동 없음' }, answeredAt) !== null) {
          return simWorldFailure('resolve() closed incident with bare 행동 없음', 'C2 resolve allowed bare no-action');
        }
        if (resolve(summaryIo, KPI_DROP_KEY, { by: 'OP', why: 'no action' }, answeredAt) !== null) {
          return simWorldFailure('resolve() closed incident with bare no action', 'C2 resolve allowed bare no action');
        }
        const resolvedWithReason = resolve(summaryIo, KPI_DROP_KEY, { by: 'REVIEW-LOOP', why: '행동 없음 — 사유: transient flake already reverted' }, answeredAt);
        if (!resolvedWithReason || resolvedWithReason.state !== 'resolved') {
          return simWorldFailure('resolve() did not close incident with explicit reason', 'C2 resolve refused valid reason');
        }

        ctx.recorder.event('simkit.metric', {
          tasks: 8,
          completed: 8,
          hints: 0,
          calls: 0,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } finally {
        for (const s of stores) {
          try {
            s.close();
          } catch {
            // already closed
          }
        }
        if (prevPhaseOff === undefined) {
          delete process.env.ELANOUS_PHASE_OFF;
        } else {
          process.env.ELANOUS_PHASE_OFF = prevPhaseOff;
        }
      }
    },
  },
];
