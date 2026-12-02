// GRAPH-JOURNEY-LAYER (0.4.12):
// Verifies long-running app lifecycle journey (build -> approval -> publish -> timer check ->
// operate event -> revision branch -> re-build -> approval -> publish -> complete) across
// multiple child graph runs, sessions, waits (approval/timer/event), resumes, and timeline view.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { JourneyLedger, type JourneySpec } from './journey-layer.js';

const APP_LIFECYCLE_JOURNEY: JourneySpec = {
  journeyId: 'app-build-publish-operate-revise',
  title: '앱 만들기 → 공개 → 운영 → 개정 여정',
  entryStage: 'build',
  stages: [
    {
      stageId: 'build',
      label: '앱 빌드 그래프 실행',
      kind: 'graph_run',
      graphRef: 'plugins/elanous-app-build/graph/app-build.yaml',
      transitions: { ok: 'publish_approval' },
    },
    {
      stageId: 'publish_approval',
      label: '소유자 게시 승인',
      kind: 'wait_approval',
      approvalPrompt: '앱을 공개하시겠습니까?',
      transitions: { approved: 'publish', rejected: 'build' },
    },
    {
      stageId: 'publish',
      label: '앱 공개 배포',
      kind: 'graph_run',
      graphRef: 'graphs/apps/publish.yaml',
      transitions: { ok: 'soak_timer' },
    },
    {
      stageId: 'soak_timer',
      label: '초기 운영 안정화 대기',
      kind: 'wait_timer',
      waitDelayMs: 60_000,
      transitions: { timer_fired: 'operate_feedback' },
    },
    {
      stageId: 'operate_feedback',
      label: '운영 이벤트 / 사용자 개정 요청 대기',
      kind: 'wait_event',
      waitEventType: 'app.revision.requested',
      transitions: { event: 'human_triage' },
    },
    {
      stageId: 'human_triage',
      label: '개정 여부 판단',
      kind: 'human_step',
      transitions: { revise: 'build', complete: 'done' },
    },
    {
      stageId: 'done',
      label: '여정 완료',
      kind: 'terminal',
      transitions: {},
    },
  ],
};

describe('GRAPH-JOURNEY-LAYER (0.4.12): multi-run journey orchestration, waits, branching & timeline', () => {
  test('executes build -> approval -> publish -> timer -> event -> revise branch -> complete with durable timeline', async () => {
    const db = new Database(':memory:');
    try {
      const ledger = new JourneyLedger(db);
      const t0 = Date.parse('2026-12-01T10:00:00Z');
      let runSeq = 0;

      const execGraph = (stage: { stageId: string }) => {
        runSeq++;
        return {
          outcome: 'ok',
          runId: `run-${stage.stageId}-${runSeq}`,
          sessionId: `sess-${runSeq}`,
          summary: `${stage.stageId} succeeded`,
        };
      };

      const started = ledger.startJourney(APP_LIFECYCLE_JOURNEY, {
        instanceId: 'jrn-shop-1',
        actor: 'owner-1',
        nowMs: t0,
      });
      expect(started.currentStage).toBe('build');

      // 1. Build graph run -> moves to publish_approval -> enters wait_approval
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 1_000 });
      const waitingApproval = await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        runGraphStage: execGraph,
        actor: 'system',
        nowMs: t0 + 2_000,
      });
      expect(waitingApproval.status).toBe('waiting');
      expect(waitingApproval.waitingKind).toBe('approval');

      // 2. Owner approves -> runs publish graph -> enters soak_timer
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'approval',
        decision: 'approved',
        actor: 'owner-1',
        summary: 'looks good',
        nowMs: t0 + 3_000,
      });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 4_000 });
      const waitingTimer = await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        runGraphStage: execGraph,
        actor: 'system',
        nowMs: t0 + 5_000,
      });
      expect(waitingTimer.waitingKind).toBe('timer');

      // Early timer fire is rejected fail-closed
      expect(() =>
        ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { kind: 'timer', actor: 'clock', nowMs: t0 + 10_000 }),
      ).toThrow('timer not due yet');

      // 3. Timer fires on time -> enters wait_event
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { kind: 'timer', actor: 'clock', nowMs: t0 + 65_000 });
      const waitingEvent = await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        runGraphStage: execGraph,
        actor: 'system',
        nowMs: t0 + 66_000,
      });
      expect(waitingEvent.waitingKind).toBe('event');

      // Wrong event type is rejected fail-closed
      expect(() =>
        ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
          kind: 'event',
          eventType: 'unrelated.event',
          actor: 'webhook',
          summary: 'noise',
          nowMs: t0 + 70_000,
        }),
      ).toThrow('does not match expected');

      // 4. Revision event arrives -> human chooses 'revise' -> loops back to build (revisionCount=1)
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'event',
        eventType: 'app.revision.requested',
        actor: 'member-2',
        summary: 'update hero copy',
        nowMs: t0 + 71_000,
      });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 72_000 });
      const revised = ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'human_step',
        outcome: 'revise',
        actor: 'owner-1',
        summary: 'start v2 revision',
        nowMs: t0 + 73_000,
      });
      expect(revised.currentStage).toBe('build');
      expect(revised.revisionCount).toBe(1);

      // 5. Second cycle completes -> human selects 'complete' -> terminal 'done'
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 74_000 });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 75_000 });
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'approval',
        decision: 'approved',
        actor: 'owner-1',
        summary: 'approve v2',
        nowMs: t0 + 76_000,
      });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 77_000 });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 78_000 });
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { kind: 'timer', actor: 'clock', nowMs: t0 + 140_000 });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 141_000 });
      ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'event',
        eventType: 'app.revision.requested',
        actor: 'member-2',
        summary: 'final signoff',
        nowMs: t0 + 142_000,
      });
      await ledger.stepJourney('jrn-shop-1', APP_LIFECYCLE_JOURNEY, { runGraphStage: execGraph, actor: 'system', nowMs: t0 + 143_000 });
      const finished = ledger.resumeFromWait('jrn-shop-1', APP_LIFECYCLE_JOURNEY, {
        kind: 'human_step',
        outcome: 'complete',
        actor: 'owner-1',
        summary: 'archive journey',
        nowMs: t0 + 144_000,
      });

      expect(finished.status).toBe('completed');
      expect(finished.currentStage).toBe('done');

      const timeline = ledger.buildTimelineView('jrn-shop-1');
      expect(timeline.schemaVersion).toBe('graph-journey-timeline@1');
      expect(timeline.linkedRunIds).toEqual(['run-build-1', 'run-publish-2', 'run-build-3', 'run-publish-4']);
      expect(timeline.linkedSessionIds).toEqual(['sess-1', 'sess-2', 'sess-3', 'sess-4']);
      expect(timeline.branchHistory.some((b) => b.fromStage === 'human_triage' && b.toStage === 'build')).toBe(true);
      expect(timeline.branchHistory.at(-1)?.toStage).toBe('done');
      expect(timeline.digestSha256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      db.close();
    }
  });
});
