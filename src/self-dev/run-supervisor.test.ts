import { test, expect, describe, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { debug } from '../debug/log.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTaskCard, writeTaskCards, type TaskCard } from '../task-agent/task-hand.js';
import { rejudgeCardOnHead } from '../task-agent/rejudge-on-head.js';
import * as rejudgeOnHead from '../task-agent/rejudge-on-head.js';
import { saveSelfDevRun, loadSelfDevRun, selfDevRunsDir } from './run-store.js';
import { decideNextRun, detectBoundaryRejectLoop, superviseRun, rejudgeTerminalTaskCard, madeProgress, countLanded, countBaseCompleted, appendRound, noPrStreakKey, needsHumanRepairReason, needsHumanRepairGoal, SUPERVISOR_STOP_REASONS, mineFailurePatterns, bindPatternMineKey, patternMineLivesFromRounds, patternMineSignaturesFromDecision, type SupervisorRound, type SupervisorStopReason, type SupervisorJobResult } from './run-supervisor.js';
import { LogStore, logsDbPath, type LogStoreRow } from '../mss/logging/log-store.js';
import type { LogRecord } from '../mss/logging/record.js';
import { runLedgerPath } from '../self-implement/run-ledger.js';
import { knownGithubCaller } from '../../test/known-github-caller.js';

knownGithubCaller();

const merged = (id: string) => ({ taskId: id, feature: id, status: 'done', stage: 'merged', merged: true }) as never;
const worktreeCompleted = (id: string) => ({ taskId: id, feature: id, status: 'done', stage: 'worktree-completed' }) as never;
const mergedWithGoalPlanRevision = (goalPlanRevision: unknown) => ({
  taskId: 'a', feature: 'a', status: 'done', stage: 'merged', merged: true, goalPlanRevision,
}) as never;
const lockRace = (id: string) => ({
  taskId: id, feature: id, status: 'failed', stage: 'error',
  error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
}) as never;
const depFailed = (id: string) => ({
  taskId: id, feature: id, status: 'cancelled', error: { code: 'DEP_FAILED', message: 'dependency failed' },
}) as never;
const unconverged = (id: string) => ({ taskId: id, feature: id, status: 'done', stage: 'pr-opened' }) as never;
const decomposable = (id: string, feature = id, pieces: Array<{ id: string; feature: string; dependsOn: string[] }> = [{ id: 'part-a', feature: 'part a', dependsOn: [] }, { id: 'part-b', feature: 'part b', dependsOn: [] }]) => ({
  taskId: id, feature, status: 'done', stage: 'pr-opened',
  decomposeProposal: { pieces },
}) as never;
const repairable = (id: string) => ({
  taskId: id, feature: id, status: 'done', stage: 'pr-opened', goalCauseObserved: true,
}) as never;
const mystery = (id: string) => ({
  taskId: id, feature: id, status: 'failed', stage: 'error',
  error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
}) as unknown as SupervisorJobResult;
const mysteryWithProposal = (id: string) => ({ ...mystery(id),
  decomposeProposal: { pieces: [{ id: 'piece-a', feature: 'bounded piece a', dependsOn: [] }, { id: 'piece-b', feature: 'bounded piece b', dependsOn: [] }] },
}) as unknown as SupervisorJobResult;
const falseFailure = (id: string) => ({
  taskId: id, feature: id, status: 'failed', stage: 'merged', merged: true,
  error: { code: 'PARENT_SIGNAL_LOST', message: 'parent lost child completion signal' },
}) as unknown as SupervisorJobResult;

describe('런 슈퍼바이저 — 「끝까지 돌린다」의 판정', () => {
  test('HARNESS-BOUNDARY-REJECT-LOOP-GUARD: 같은 거부와 Bash 재호출을 잡아 재실행을 끊고 근거를 원장에 남긴다', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'supervisor-boundary-loop-'));
    const runId = '6ad7e42b-5e8f-44cc-a5ab-8315b6d6d301';
    const childRunId = 'run-solar-boundary-simulation';
    const rows: LogStoreRow[] = [];
    // Source: simulation recreates repeated tool dispatch and identical boundary rejection seen in SOLAR run-16104df2.
    const repeatedEvents = 2;
    const eventOrder: Array<{ type: 'dispatch'; tool: string; commandHash?: string } | { type: 'reject' }> = [
      { type: 'dispatch', tool: 'Bash', commandHash: 'opaque-command-hash' },
      { type: 'dispatch', tool: 'Read' },
      { type: 'reject' },
      { type: 'dispatch', tool: 'Bash', commandHash: 'opaque-command-hash' },
      { type: 'dispatch', tool: 'Read' },
      { type: 'reject' },
    ];
    // Source: this in-memory log fixture assigns unique monotonically increasing row ids.
    let rowId = 0;
    for (const event of eventOrder) {
      rowId++;
      if (event.type === 'dispatch') {
        rows.push({ id: rowId, ts: '', ts_ms: rowId, level: 'info', instance: 'test', surface: 'cli', category: 'cli.agent', event: 'tool-dispatch', session_id: 'simulation-session', trace_id: null,
          data: JSON.stringify({ runId: childRunId, tool: event.tool, ...(event.commandHash ? { commandHash: event.commandHash } : {}) }) });
      } else {
        rows.push({ id: rowId, ts: '', ts_ms: rowId, level: 'warn', instance: 'test', surface: 'harness', category: 'harness.boundary', event: 'main-tree-reject', session_id: 'simulation-session', trace_id: null,
          data: JSON.stringify({ runId: childRunId, reasonKind: 'unknown-command', commandFirstToken: 'grep', commandAction: 'grep', commandHash: 'opaque-command-hash' }) });
      }
    }
    expect(detectBoundaryRejectLoop(rows)).toMatchObject({ repeatedTool: 'Bash', repeatedRejections: repeatedEvents });
    let secondBashDispatch: LogStoreRow | undefined;
    for (const row of rows) {
      if (row.category !== 'cli.agent' || row.event !== 'tool-dispatch' || typeof row.data !== 'string') continue;
      const dispatch = JSON.parse(row.data) as { tool?: string; commandHash?: string };
      if (dispatch.tool === 'Bash' && dispatch.commandHash) secondBashDispatch = row;
    }
    expect(detectBoundaryRejectLoop(rows.filter((row) => row.id !== secondBashDispatch?.id))).toBeNull();
    let rerunCalls = 0;
    // Source: the guard must stop before dispatching any repair round.
    const expectedRerunCalls = 0;
    const priorStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateDir;
    try {
      const writer = new LogStore(logsDbPath());
      try {
        writer.insertBatch(rows.map((row) => ({
          rec: { ts: '2026-11-10T00:00:00.000Z', category: row.category, event: row.event,
            data: row.data ? JSON.parse(row.data) : null, session_id: row.session_id ?? undefined } as LogRecord & { session_id?: string },
          surface: row.surface,
        })));
      } finally { writer.close(); }
      await superviseRun({
        initial: [{ ...mysteryWithProposal('solar-child'), runId: childRunId, childRunId } as SupervisorJobResult],
        runStore: { runId, dir: join(stateDir, 'run-ledger') },
        promoteDecomposition: () => ({ reason: 'simulation-promotion', pieceCount: repeatedEvents }),
        rerun: async (previous) => { rerunCalls++; return previous; },
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        taskAgentShadow: false,
        taskAgentRejudge: false,
      });
      expect(rerunCalls).toBe(expectedRerunCalls);
      const ledgerPath = runLedgerPath(runId, join(stateDir, 'run-ledger'));
      const ledgerEntries = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> });
      expect(ledgerEntries).toContainEqual(expect.objectContaining({ event: 'supervisor.boundary-reject-loop', data: expect.objectContaining({
        reason: 'same-boundary-rejection-and-tool-call-repeated', childRunId,
        repeatedTool: 'Bash', repeatedToolCalls: repeatedEvents, repeatedRejections: repeatedEvents,
      }) }));

      const successfulDecisions: Array<{ action: string; stopReason?: SupervisorStopReason }> = [];
      await superviseRun({
        initial: [{ taskId: 'already-landed', feature: 'already-landed', status: 'done', stage: 'merged', merged: true,
          runId: childRunId, childRunId } as unknown as SupervisorJobResult],
        runStore: { runId: '416e87d4-b206-4c11-93be-45f795f53980', dir: join(stateDir, 'run-ledger') },
        rerun: async (previous) => previous,
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        taskAgentShadow: false,
        taskAgentRejudge: false,
        onDecision: ({ action, stopReason }) => successfulDecisions.push({ action, stopReason }),
      });
      expect(successfulDecisions[0]).toEqual({ action: 'stop', stopReason: 'converged' });
    } finally {
      if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = priorStateDir;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('REVIEW-ROUND-REAUTHOR: 장기 mock 리뷰는 저작 결함을 범위 축소 + FU 처방으로 분리한다', async () => {
    const results = [
      {
        taskId: 'pr-32327', feature: 'reviewed scope', status: 'done', stage: 'pr-opened', prNumber: 32327,
        rework: { trend: 'stable', signature: 'future-ops-assumption', rounds: 7 },
        reviewMustFix: ['아직 없는 운영 배선을 반드시 요구한다'],
        changedFiles: ['src/self-dev/run-supervisor.ts'], targetPaths: ['src/self-dev/run-supervisor.ts'],
      },
      {
        taskId: 'pr-32561', feature: 'reviewed boundary', status: 'done', stage: 'pr-opened', prNumber: 32561,
        rework: { trend: 'worsening', signature: 'unnecessary-goal', rounds: 7 },
        reviewMustFix: ['불필요한 목표를 새 수용선으로 요구한다'],
        changedFiles: ['src/self-dev/run-supervisor.ts'], targetPaths: ['src/self-dev/run-supervisor.ts'],
      },
      {
        taskId: 'pr-32740', feature: 'reviewed implementation', status: 'done', stage: 'pr-opened', prNumber: 32740,
        rework: { trend: 'oscillating', signature: 'missing-piece', rounds: 7 },
        reviewMustFix: ['아직 없는 부품을 필수로 요구한다', 'Fix null handling'],
        changedFiles: ['src/self-dev/run-supervisor.ts'], targetPaths: ['src/self-dev/run-supervisor.ts'],
      },
    ] as unknown as SupervisorJobResult[];
    const decision = decideNextRun({ results, history: [
      { round: 0, landed: 0, actionable: 1, mustFix: { items: [{ text: '아직 없는 운영 배선을 반드시 요구한다', taskId: 'pr-32327' }] } },
      { round: 1, landed: 0, actionable: 1 },
      { round: 2, landed: 0, actionable: 1 },
    ] });

    expect(decision.reauthor).toMatchObject({
      round: 7,
      prescription: {
        outcome: '부분 착지 + FU',
        narrowedProposal: expect.stringContaining('아직 없는 운영 배선을 반드시 요구한다'),
        partialLanding: expect.any(String),
        followUp: {
          lane: 'REVIEW-ROUND-REAUTHOR-FU', goalId: 'reauthor-fu-32327', feature: expect.any(String),
          targetPaths: ['src/self-dev/run-supervisor.ts'], completionBoundary: expect.stringContaining('완료 경계'),
          mockScenarioId: 'MS-03', mockScenario: { id: 'MS-03', injection: expect.any(String), observation: expect.any(String) },
        },
      },
    });
    for (const [taskId, text] of [
      ['pr-32327', '아직 없는 운영 배선을 반드시 요구한다'],
      ['pr-32561', '불필요한 목표를 새 수용선으로 요구한다'],
      ['pr-32740', '아직 없는 부품을 필수로 요구한다'],
    ]) {
      expect(decision.reauthor!.classifications).toContainEqual({ taskId, text, kind: 'authorship-defect', action: 'scope-reduction-fu' });
    }
    expect(decision.reauthor!.classifications).toContainEqual({
      taskId: 'pr-32740', text: 'Fix null handling', kind: 'code-defect', action: 'must-fix',
    });
    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: results,
      limits: { maxRounds: 1 },
      rerun: async (previous) => previous,
      sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
      taskAgentShadow: false,
      observe: (event, data) => observations.push({ event, data }),
    });
    const reauthorEvent = observations.find(({ event }) => event === 'review.reauthor')?.data;
    expect(reauthorEvent).toMatchObject({
      round: 7,
      prescription: {
        outcome: '부분 착지 + FU',
        followUp: { lane: 'REVIEW-ROUND-REAUTHOR-FU', goalId: 'reauthor-fu-32327', mockScenarioId: 'MS-03' },
      },
    });
    expect(reauthorEvent?.classifications).toHaveLength(4);
  });

  test('NEEDS-HUMAN-SELF-HEAL-FIRST: PR 없는 unclassified+실증 조각은 실행기가 있을 때만 한 번 분해한다', () => {
    const result = mysteryWithProposal('unknown-with-pieces');
    const first = decideNextRun({ results: [result], decompositionExecution: true });
    expect(first).toMatchObject({ action: 'relaunch', decomposable: ['unknown-with-pieces'], selfHeal: { reason: 'supervisor-unclassified-decompose', attempt: 1 } });
    expect(decideNextRun({ results: [result], decompositionExecution: true, limits: { maxRounds: 1 } }))
      .toMatchObject({ action: 'relaunch', selfHeal: { attempt: 1 } });
    expect(decideNextRun({ results: [result], decompositionExecution: true, limits: { maxRounds: 0 } }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [result] })).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    const history = appendRound([], [result], first.reviewMustFixTrend, first);
    expect(decideNextRun({ results: [result], history, decompositionExecution: true })).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [{ ...result, prNumber: 91 }], decompositionExecution: true })).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [{ ...result, prUrl: 'https://example.test/pull/91' }], decompositionExecution: true }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [result, mysteryWithProposal('second-candidate')], decompositionExecution: true }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [result, { ...result, taskId: 'provider-request', feature: 'provider-request',
      providerErrors: { category: 'request', provider: 'openrouter', count: 1 } }], decompositionExecution: true }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    for (const unsafe of [
      { ...result, providerErrors: { category: 'request', provider: 'openrouter', count: 1 } },
      { ...result, blockReason: 'parent-unlanded' },
      { ...result, blockReason: 'dependency-needs-human' },
    ] as unknown as SupervisorJobResult[]) {
      expect(decideNextRun({ results: [unsafe], decompositionExecution: true })).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    }
  });

  test('바깥 감독자는 아직 읽히지 않은 doctor reauthor handoff를 needs-human 출구보다 먼저 재발사로 소비한다', () => {
    const result = mystery('chart-reauthor-candidate');
    const reauthor = { device: 'run-doctor', stopKey: 'same-run:doctor:stop-1', observed: 'doctor reauthor accepted',
      verdict: 'acted', action: 'reauthor-from-materialized', handoff: 'reauthor', why: 'PR1 intake accepted', readStopKeys: [] };
    expect(decideNextRun({ results: [result], runChart: [reauthor] })).toMatchObject({
      action: 'relaunch', rerunnable: ['chart-reauthor-candidate'], needsHuman: [],
    });
    const consumed = { device: 'outer-supervisor', stopKey: 'same-run:outer:1', observed: 'read reauthor',
      verdict: 'relaunch', action: 'relaunch', handoff: null, why: 'consumed', readStopKeys: [reauthor.stopKey] };
    expect(decideNextRun({ results: [result], runChart: [reauthor, consumed] })).toMatchObject({
      action: 'stop', stopReason: 'needs-human',
    });
  });

  test('NEEDS-HUMAN-SELF-HEAL-FIRST: 승격 성공만 재실행하고 실패는 고정 사유로 HITL', async () => {
    const result = mysteryWithProposal('unknown-with-pieces');
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    let reruns = 0;
    const operatorDir = mkdtempSync(join(tmpdir(), 'supervisor-self-heal-'));
    const runId = 'run-supervisor-self-heal';
    try {
      saveSelfDevRun({ runId, createdAt: 1, updatedAt: 1, results: [] }, operatorDir);
      await superviseRun({ initial: [result], promoteDecomposition: () => ({ reason: 'no-piece-executor' }),
        runStore: { runId, operatorDir },
        rerun: async () => { reruns++; return [merged('unexpected')]; },
        observe: (event, data) => events.push({ event, data }), taskAgentShadow: false });
      expect(reruns).toBe(0);
      expect(loadSelfDevRun(runId, operatorDir)?.supervisorStopReason).toBe('needs-human');
      expect(events.find((e) => e.event === 'decision')?.data).toMatchObject({ action: 'stop', stopReason: 'needs-human',
        selfHealReason: 'supervisor-unclassified-decompose', selfHealAttempt: 1, decomposePromotionReason: 'no-piece-executor',
        why: expect.stringContaining('supervisor-unclassified-decompose (attempt: 1/1)'),
        needsHuman: 1, decomposable: 0, kinds: ['unclassified:needs-human'] });
      expect(events.find((e) => e.event === 'supervisor-stop.persisted')?.data).toMatchObject({ runId,
        reason: 'needs-human', selfHealReason: 'supervisor-unclassified-decompose', selfHealAttempt: 1 });
    } finally { rmSync(operatorDir, { recursive: true, force: true }); }
  });

  test('NEEDS-HUMAN-SELF-HEAL-FIRST: 불완전한 승격 영수증과 실행기 예외는 재실행 없이 HITL', async () => {
    for (const promotion of [() => ({ reason: 'one-piece', pieceCount: 1 }), () => { throw new Error('promoter failed'); }]) {
      const decisions: Array<{ action: string; stopReason?: string; needsHuman: string[]; decomposable: string[] }> = [];
      let reruns = 0;
      await superviseRun({ initial: [mysteryWithProposal('unknown-with-pieces')], promoteDecomposition: promotion,
        rerun: async (previous) => { reruns++; return previous; }, onDecision: (decision) => decisions.push(decision),
        taskAgentShadow: false });
      expect(reruns).toBe(0);
      expect(decisions[0]).toMatchObject({ action: 'stop', stopReason: 'needs-human', needsHuman: ['unknown-with-pieces'], decomposable: [] });
    }
  });

  test('NEEDS-HUMAN-SELF-HEAL-FIRST: 성공한 분해 시도는 새 taskId여도 같은 feature에 두 번 쓰지 않는다', async () => {
    const result = mysteryWithProposal('first-id');
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    let promotions = 0;
    let reruns = 0;
    await superviseRun({ initial: [result], promoteDecomposition: () => {
      promotions++;
      return { reason: 'dev-piece-execution', pieceCount: 2 };
    }, rerun: async () => {
      reruns++;
      return [{ ...mysteryWithProposal('second-id'), feature: result.feature }];
    }, observe: (event, data) => events.push({ event, data }), taskAgentShadow: false });
    expect(promotions).toBe(1);
    expect(reruns).toBe(1);
    expect(events.find((e) => e.event === 'supervisor-self-heal')?.data).toMatchObject({
      reason: 'supervisor-unclassified-decompose', attempt: 1, outcome: 'promoted', taskIds: ['first-id'] });
    expect(events.filter((e) => e.event === 'decision').map((e) => [e.data.action, e.data.stopReason]))
      .toEqual([['relaunch', null], ['stop', 'needs-human']]);
  });
  test('NEEDS-HUMAN-REASON-REPAIR: 네 사유가 각각 한 번의 수복 시도로 이어지고 실패하면 사유·시도 원문과 함께 needs-human', async () => {
    const fixtures = [
      {
        reason: 'missing-path',
        piece: { taskId: 'missing-path-piece', feature: 'missing path piece', status: 'failed', stage: 'error',
          targetPaths: ['src/gone.ts'],
          error: { code: 'ENOENT', message: "ENOENT: no such file or directory, open 'src/gone.ts'" } },
        goalText: '없는 경로를 다시 접지한다',
      },
      {
        reason: 'scope-expansion',
        piece: { taskId: 'scope-expansion-piece', feature: 'scope expansion piece', status: 'failed', stage: 'error',
          error: { code: 'SCOPE_OUTSIDE', message: 'changed files outside the goal target paths' },
          changedFiles: ['src/other/expanded.ts'], targetPaths: ['src/self-dev/run-supervisor.ts'] },
        goalText: '범위 확장을 좁힌다',
      },
      {
        reason: 'step-timeout',
        piece: { taskId: 'step-timeout-piece', feature: 'step timeout piece', status: 'failed', stage: 'timed-out',
          targetPaths: ['src/self-dev/run-supervisor.ts'],
          error: { code: 'ETIMEDOUT', message: 'review step exceeded its budget' } },
        goalText: '좁은 시험',
      },
      {
        reason: 'no-piece',
        piece: { taskId: 'no-piece-piece', feature: 'no piece piece', status: 'failed', stage: 'error',
          targetPaths: ['src/self-dev/run-supervisor.ts'],
          error: { code: 'BOOM', message: 'TypeError: undefined is not a function' } },
        goalText: '조각 없이 실패했다',
      },
    ] as const;
    for (const { reason, piece, goalText } of fixtures) {
      const runId = `run-sim-needs-human-reason-repair-20261028-${reason}`;
      const operatorDir = mkdtempSync(join(tmpdir(), 'needs-human-reason-repair-sim-'));
      const decisions: Array<{ action: string; stopReason?: string; why: string; selfHeal?: { reason: string; attempt: number } }> = [];
      const selfHeals: Array<Record<string, unknown>> = [];
      const repairGoalsSeen: Array<Record<string, string> | undefined> = [];
      let reruns = 0;
      try {
        await superviseRun({
          initial: [piece as never],
          repairGoalExecution: true,
          needsHumanReasonRepairExecution: true,
          runStore: { runId, operatorDir },
          // 수복 라운드도 같은 실패로 돌아온다 — 한 번 시도하고 멈추는지가 판정선이다.
          rerun: async (_previous, invocation) => { reruns++; repairGoalsSeen.push(invocation.repairGoals); return [piece as never]; },
          onDecision: (decision) => decisions.push(decision),
          observe: (event, data) => { if (event === 'supervisor-self-heal') selfHeals.push(data); },
          sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
          taskAgentShadow: false, taskAgentRejudge: false,
        });
        expect(reruns).toBe(1);
        expect(decisions[0]).toMatchObject({ action: 'relaunch', selfHeal: { reason: `supervisor-${reason}`, attempt: 1 } });
        expect(repairGoalsSeen[0]?.[piece.taskId]).toContain(goalText);
        expect(selfHeals).toHaveLength(1);
        expect(selfHeals[0]).toMatchObject({ runId, reason: `supervisor-${reason}`, attempt: 1,
          taskIds: [piece.taskId], outcome: 'relaunching', repairGoalTasks: [piece.taskId] });
        expect(decisions.filter((decision) => decision.action === 'stop')).toHaveLength(1);
        expect(decisions.at(-1)).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
        expect(decisions.at(-1)!.why).toContain(`supervisor-${reason} (attempt: 1/1)`);
        expect(decisions.at(-1)!.why).toContain(goalText);
      } finally {
        rmSync(operatorDir, { recursive: true, force: true });
      }
    }
  });

  test('NEEDS-HUMAN-REASON-REPAIR: 실행 범위 가드가 잰 대상 밖 변경(outsideTargetFiles)도 범위 확장 사유가 된다', () => {
    const piece = { taskId: 'scope-guard-piece', feature: 'scope guard piece', status: 'failed', stage: 'error',
      error: { code: 'BOOM', message: 'held: edits outside the declared target paths' },
      targetPaths: ['src/self-dev/run-supervisor.ts'],
      outsideTargetFiles: ['src/other/expanded.ts'] } as unknown as SupervisorJobResult;
    expect(needsHumanRepairReason(piece)).toBe('scope-expansion');
    expect(needsHumanRepairGoal(piece, 'scope-expansion')).toContain('대상 경로 밖 변경: src/other/expanded.ts');
    expect(decideNextRun({ results: [piece], repairGoalExecution: true, needsHumanReasonRepairExecution: true }))
      .toMatchObject({ action: 'relaunch', selfHeal: { reason: 'supervisor-scope-expansion', attempt: 1 } });
    expect(decideNextRun({ results: [piece], repairGoalExecution: true, needsHumanReasonRepairExecution: false }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [piece], repairGoalExecution: false, needsHumanReasonRepairExecution: true }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    expect(decideNextRun({ results: [{ ...piece, targetPaths: [] }], repairGoalExecution: true, needsHumanReasonRepairExecution: true }))
      .toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    // 대상 경로를 «모르는» changedFiles 만으로는 밖을 단정하지 않는다(지금 동작 그대로).
    expect(needsHumanRepairReason({ ...piece, outsideTargetFiles: undefined, targetPaths: undefined,
      changedFiles: ['src/other/expanded.ts'] } as unknown as SupervisorJobResult)).toBe('no-piece');
  });

  test('reason-repair 후보 경로만 있고 targetPaths가 없으면 수복하지 않는다', () => {
    const piece = { taskId: 'a', feature: 'a', status: 'failed', stage: 'error',
      changedFiles: ['src/a.ts'], reasonRepairTargetPaths: ['src/a.ts'] } as unknown as SupervisorJobResult;
    expect(needsHumanRepairReason(piece)).toBe('no-piece');
    const missingDeclaredTarget = decideNextRun({ results: [piece],
      repairGoalExecution: true, needsHumanReasonRepairExecution: true });
    expect(missingDeclaredTarget).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
    const emptyDeclaredTarget = decideNextRun({ results: [{ ...piece, targetPaths: [] }],
      repairGoalExecution: true, needsHumanReasonRepairExecution: true });
    expect(emptyDeclaredTarget).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
  });

  test('다중 needs-human 작업은 targetPaths 있는 조각만으로도 relaunch하지 않는다', () => {
    const withTarget = { taskId: 'targeted', feature: 'targeted', status: 'failed', stage: 'error',
      targetPaths: ['src/targeted.ts'], error: { code: 'BOOM', message: 'failure' } } as unknown as SupervisorJobResult;
    const withoutTarget = { ...withTarget, taskId: 'untargeted', feature: 'untargeted', targetPaths: undefined };
    expect(decideNextRun({ results: [withTarget, withoutTarget], repairGoalExecution: true,
      needsHumanReasonRepairExecution: true })).toMatchObject({ action: 'stop', stopReason: 'needs-human' });
  });

  test('NEEDS-HUMAN-REASON-REPAIR: disabled·zero-path skip 사건만 내고 rerun은 호출하지 않는다', async () => {
    const candidate = { taskId: 'reason-skip', feature: 'reason skip', status: 'failed' as const, stage: 'error' as const,
      error: { code: 'BOOM', message: 'unclassified failure' } } as unknown as SupervisorJobResult;
    const runCase = async (needsHumanReasonRepairExecution: boolean, result: SupervisorJobResult | SupervisorJobResult[] = candidate,
      needsHumanReasonRepairSkipReason?: 'disabled' | 'missing-executor') => {
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];
      let reruns = 0;
      await superviseRun({ initial: Array.isArray(result) ? result : [result], repairGoalExecution: true, needsHumanReasonRepairExecution,
        ...(needsHumanReasonRepairSkipReason === undefined ? {} : { needsHumanReasonRepairSkipReason }),
        rerun: async (previous) => { reruns++; return previous; }, taskAgentShadow: false,
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        observe: (event, data) => { if (event === 'supervisor.reason-repair-skipped') events.push({ event, data }); },
      });
      return { events, reruns };
    };
    expect(await runCase(false)).toMatchObject({ reruns: 0, events: [{ data: { taskId: 'reason-skip', reason: 'unknown' } }] });
    expect(await runCase(false, candidate, 'missing-executor')).toMatchObject({
      reruns: 0, events: [{ data: { taskId: 'reason-skip', reason: 'missing-executor' } }],
    });
    expect(await runCase(false, [candidate, { ...candidate, taskId: 'reason-skip-2' }])).toMatchObject({
      reruns: 0, events: [{ data: { taskId: 'reason-skip', reason: 'unknown' } }, { data: { taskId: 'reason-skip-2', reason: 'unknown' } }],
    });
    expect(await runCase(true, { ...candidate, targetPaths: [] })).toMatchObject({
      reruns: 0, events: [{ data: { taskId: 'reason-skip', reason: 'no-target-paths' } }],
    });
    expect(await runCase(false, { ...candidate, prNumber: 12 })).toMatchObject({ reruns: 0, events: [] });
    expect(await runCase(false, { ...candidate, blockReason: 'dependency-needs-human' })).toMatchObject({ reruns: 0, events: [] });
  });

  test('default terminal helper resolves exactly its launched TA land card and calls real rejudge entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ta-terminal-default-'));
    const statePath = join(dir, 'task-agent-actions.json');
    writeTaskCards(statePath, [
      { id: 'ta-bound', text: 'feature', createdAt: '2026-10-12T00:00:00.000Z', status: 'launched', runId: 'run-bound', taLand: true, pr: { number: 30 }, history: [] },
      { id: 'ta-other', text: 'other', createdAt: '2026-10-12T00:00:00.000Z', status: 'launched', runId: 'run-other', taLand: true, history: [] },
      { id: 'ta-no-pr', text: 'no PR', createdAt: '2026-10-12T00:00:00.000Z', status: 'launched', runId: 'run-no-pr', taLand: true, history: [] },
    ]);
    const calls: string[] = [];
    const rejudge = spyOn(rejudgeOnHead, 'rejudgeAsyncResultCard').mockImplementation(async (id, path) => { calls.push(`${id}:${path}`); return [{ card: id, pr: 30, fromHead: null, toHead: 'f'.repeat(40), step: 'regate', decision: 'would-regate', reason: 'shadow' }]; });
    try {
      await rejudgeTerminalTaskCard('run-bound', { statePath, env: {} });
      await rejudgeTerminalTaskCard('run-no-pr', { statePath, env: {} });
      await rejudgeTerminalTaskCard('run-missing', { statePath, env: {} });
      expect(calls).toEqual([`ta-bound:${statePath}`]);
    } finally { rejudge.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('TA-LAND-AFTER-REVIEW — terminal stop calls the bound-card rejudge once after the shadow move', async () => {
    const calls: string[] = [];
    const runId = 'run-ta-terminal-1';
    const operatorDir = mkdtempSync(join(tmpdir(), 'ta-terminal-rejudge-'));
    const statePath = join(operatorDir, 'task-agent-actions.json');
    const head = 'f'.repeat(40);
    const card: TaskCard = {
      id: 'ta-terminal-1', text: 'feature ask', createdAt: '2026-10-12T00:00:00.000Z', status: 'launched', runId, taLand: true,
      pr: { number: 30, url: 'https://github.com/o/r/pull/30' },
      reviewRequests: [{ pr: 30, head, at: '2026-10-12T00:01:00.000Z', resultPath: join(operatorDir, 'review.json') }],
      history: [{ at: '2026-10-12T00:02:00.000Z', event: 'live-move-result', kind: 'review', pr: 30, head, verdict: 'pass', reviewed: true, mustFix: 0, resultPath: join(operatorDir, 'review.json'), effect: 'review result captured' }],
    };
    writeTaskCards(statePath, [card]);
    try {
      await superviseRun({
        initial: [merged('ta-task')], runStore: { runId, operatorDir },
        rerun: async (previous) => previous,
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        taskAgentStatePath: statePath,
        taskAgentShadow: async () => { calls.push('shadow'); },
        taskAgentRejudge: async (id, path) => {
          calls.push(`rejudge:${id}`);
          return rejudgeCardOnHead(id, {
            liveMoves: new Set(['review', 'propose-land']),
            live: { statePath: path, repoCandidates: () => [{ source: 'host', cwd: operatorDir }], prHead: async () => ({ head, state: 'OPEN', url: 'https://github.com/o/r/pull/30' }) },
            requestRegate: async () => {},
          });
        },
      });
      expect(calls).toEqual(['shadow', 'rejudge:ta-terminal-1']);
      expect(readTaskCard('ta-terminal-1', statePath)?.history.some((event) => event.event === 'rejudge-on-head' && event.effect === 'regate-requested')).toBe(false);
    } finally { rmSync(operatorDir, { recursive: true, force: true }); }
  });

  test('terminal rejudge retries once after a transient failure', async () => {
    const runId = 'run-ta-terminal-retry';
    const operatorDir = mkdtempSync(join(tmpdir(), 'ta-terminal-retry-'));
    const statePath = join(operatorDir, 'task-agent-actions.json');
    writeTaskCards(statePath, [{ id: 'ta-terminal-retry', text: 'feature ask', createdAt: '2026-10-12T00:00:00.000Z',
      status: 'launched', runId, taLand: true, pr: { number: 30, url: 'https://github.com/o/r/pull/30' }, history: [] }]);
    let attempts = 0;
    try {
      await superviseRun({ initial: [merged('ta-task')], runStore: { runId, operatorDir },
        rerun: async (previous) => previous, sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        taskAgentStatePath: statePath, taskAgentShadow: async () => {},
        taskAgentRejudge: async () => { if (++attempts === 1) throw new Error('transient'); return [{ decision: 'would-regate', pr: 30, toHead: 'f'.repeat(40) }]; },
      });
      expect(attempts).toBe(2);
    } finally { rmSync(operatorDir, { recursive: true, force: true }); }
  });

  test('terminal rejudge retries empty and failed outcomes before logging success', async () => {
    for (const first of [[], [{ decision: 'land-rejected' }]]) {
      const runId = 'run-ta-terminal-outcome';
      const operatorDir = mkdtempSync(join(tmpdir(), 'ta-terminal-outcome-'));
      const statePath = join(operatorDir, 'task-agent-actions.json');
      writeTaskCards(statePath, [{ id: 'ta-terminal-outcome', text: 'feature ask', createdAt: '2026-10-12T00:00:00.000Z',
        status: 'launched', runId, taLand: true, pr: { number: 30, url: 'https://github.com/o/r/pull/30' }, history: [] }]);
      let attempts = 0;
      const events: string[] = [];
      const log = spyOn(debug, 'log').mockImplementation((_category, event) => { events.push(event); });
      try {
        await superviseRun({ initial: [merged('ta-task')], runStore: { runId, operatorDir },
          rerun: async (previous) => previous, sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
          taskAgentStatePath: statePath, taskAgentShadow: async () => {},
          taskAgentRejudge: async () => ++attempts === 1 ? first : [{ decision: 'would-regate', pr: 30, toHead: 'f'.repeat(40) }],
        });
        expect(attempts).toBe(2);
        expect(events.filter((event) => event === 'terminal-rejudge')).toHaveLength(1);
      } finally { log.mockRestore(); rmSync(operatorDir, { recursive: true, force: true }); }
    }
  });

  test('TA-LAND-AFTER-REVIEW phase ① — superviseRun default completion records land decision without live calls', async () => {
    const runId = 'run-ta-shadow-default';
    const operatorDir = mkdtempSync(join(tmpdir(), 'ta-terminal-shadow-'));
    const statePath = join(operatorDir, 'task-agent-actions.json');
    const head = 'f'.repeat(40);
    const reviewPath = join(operatorDir, 'review.json');
    const regatePath = join(operatorDir, 'regate.json');
    writeFileSync(reviewPath, JSON.stringify({ pr: '30', verdict: 'pass', mustFix: [], reviewed: true, headCommit: head }));
    writeFileSync(regatePath, JSON.stringify({ pr: 30, head, passed: true, status: 'passed', baseCommit: 'c'.repeat(40), failures: [] }));
    writeTaskCards(statePath, [{ id: 'ta-terminal-shadow', text: 'feature ask', createdAt: '2026-10-12T00:00:00.000Z',
      status: 'launched', runId, taLand: true, pr: { number: 30, url: 'https://github.com/o/r/pull/30' },
      reviewRequests: [{ pr: 30, head, at: '2026-10-12T00:01:00.000Z', resultPath: reviewPath }],
      regates: [{ pr: 30, head, at: '2026-10-12T00:02:00.000Z', resultPath: regatePath }], history: [] }]);
    const shadow: Array<Record<string, unknown>> = [];
    const live: string[] = [];
    const log = spyOn(debug, 'log').mockImplementation((_category, event, data) => {
      if (event === 'rejudge-shadow' && data && typeof data === 'object') shadow.push(data as Record<string, unknown>);
    });
    try {
      await superviseRun({ initial: [merged('ta-task')], runStore: { runId, operatorDir },
        rerun: async (previous) => previous, sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        taskAgentStatePath: statePath, taskAgentShadow: async () => {},
        taskAgentRejudgeExternal: {
          repoCandidates: () => [{ source: 'host', cwd: operatorDir }],
          prHead: async () => ({ head, state: 'OPEN', branch: 'feature', url: 'https://github.com/o/r/pull/30' }),
          requestReview: async () => { live.push('review'); },
          requestRegate: async () => { live.push('regate'); },
          land: async () => { live.push('land'); return { status: 0, stdout: 'merged' }; },
        },
      });
      expect(shadow).toMatchObject([{ card: 'ta-terminal-shadow', head12: head.slice(0, 12), decision: 'land' }]);
      expect(live).toEqual([]);
      expect(readTaskCard('ta-terminal-shadow', statePath)?.landAttempts).toBeUndefined();
    } finally { log.mockRestore(); rmSync(operatorDir, { recursive: true, force: true }); }
  });

  test('finished merge timeout waits for human harvest instead of no-actionable-work', () => {
    const result = { taskId: 'finished', feature: 'finished', status: 'failed' as const, stage: 'timed-out', branch: 'self-impl/finished', harvestable: true as const };
    const decision = decideNextRun({ results: [result] });
    expect(decision).toMatchObject({ action: 'stop', stopReason: 'harvestable-awaiting-human' });
    expect(decision.why).toContain(result.branch);
    expect(SUPERVISOR_STOP_REASONS).toContain('harvestable-awaiting-human');
    expect(decideNextRun({ results: [{ ...result, harvestable: undefined }] }).stopReason).not.toBe('harvestable-awaiting-human');
  });
  test('each supervision sweep resumes deferred merges without rerunning an implemented job', async () => {
    let sweeps = 0;
    let reruns = 0;
    await superviseRun({ initial: [merged('a')], rerun: async (prior) => { reruns++; return prior; },
      sweepPendingMerges: async () => { sweeps++; return { pending: 0, merged: 1 }; } });
    expect(sweeps).toBe(1);
    expect(reruns).toBe(0);
  });
  test('⭐ 북극성 실물 — 다시 건다고 답한다(사람이 볼 것은 0이었다)', () => {
    const d = decideNextRun({
      results: [merged('2'), merged('4'), lockRace('3'), depFailed('5'), depFailed('6'), unconverged('0'), unconverged('1')],
    });
    expect(d.action).toBe('relaunch');
    expect(d.rerunnable.sort()).toEqual(['3', '5', '6']);
    expect(d.reworkable.sort()).toEqual(['0', '1']);
    expect(d.decomposable).toEqual([]);
    expect(d.repairable).toEqual([]);
    expect(d.needsHuman).toEqual([]);
  });

  test('수확 자식에게 넘긴 실패만 남으면 재시작하지 않고 인계 사유와 jobId를 기록한다', async () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    const handedOff = { taskId: 'salvaged', feature: 'salvaged', status: 'failed' as const, stage: 'review-blocked', salvage: 'launched' as const };
    let reruns = 0;
    try {
      const decision = decideNextRun({ results: [handedOff] });
      expect(decision).toMatchObject({ action: 'stop', stopReason: 'handed-off-to-salvage' });
      expect(decision.why).toContain('수확 자식에게 넘겼다');
      expect(decision.rerunnable).toEqual([]);
      expect(decision.reworkable).toEqual([]);
      expect(decision.decomposable).toEqual([]);
      expect(decision.repairable).toEqual([]);
      expect(SUPERVISOR_STOP_REASONS).toContain('handed-off-to-salvage');
      expect(log).toHaveBeenCalledWith('self-dev.supervisor', 'handed-off-to-salvage', { jobId: 'salvaged' });
      const decisions: string[] = [];
      await superviseRun({
        initial: [handedOff],
        rerun: async (previous) => { reruns++; return previous; },
        onDecision: (next) => decisions.push(next.stopReason ?? 'none'),
      });
      expect(reruns).toBe(0);
      expect(decisions).toEqual(['handed-off-to-salvage']);
    } finally { log.mockRestore(); }
  });

  test('인계된 재실행·재작업·분해·수리 후보를 제외하고 남은 실패만 다시 건다', () => {
    const results = [
      { taskId: 'retry-handed', feature: 'retry-handed', status: 'failed' as const, stage: 'review-blocked', salvage: 'launched' as const },
      { taskId: 'rework-handed', feature: 'rework-handed', status: 'done' as const, stage: 'pr-opened', salvage: 'launched' as const },
      { taskId: 'split-handed', feature: 'split-handed', status: 'done' as const, stage: 'pr-opened', decomposeProposal: { pieces: [{ id: 'a', feature: 'a', dependsOn: [] }, { id: 'b', feature: 'b', dependsOn: [] }] }, salvage: 'launched' as const },
      { taskId: 'repair-handed', feature: 'repair-handed', status: 'done' as const, stage: 'pr-opened', goalCauseObserved: true as const, salvage: 'launched' as const },
      lockRace('retry-active'),
    ];
    const decision = decideNextRun({ results });
    expect(decision.action).toBe('relaunch');
    expect(decision.rerunnable).toEqual(['retry-active']);
    expect(decision.reworkable).toEqual([]);
    expect(decision.decomposable).toEqual([]);
    expect(decision.repairable).toEqual([]);
    expect(appendRound([], results)[0]?.actionable).toBe(1);
    for (const salvage of [undefined, 'parked'] as const) {
      const retry = decideNextRun({ results: [{ taskId: 'ordinary', feature: 'ordinary', status: 'failed' as const, stage: 'error', error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" }, ...(salvage ? { salvage } : {}) }] });
      expect(retry.action).toBe('relaunch');
      expect(retry.rerunnable).toEqual(['ordinary']);
    }
  });

  test('전부 착지하면 converged 로 «선다»', () => {
    const d = decideNextRun({ results: [merged('a'), merged('b')] });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('converged');
  });

  test('사람 중단과 부모 신호 적색 정지 사유는 닫힌 어휘에 예약되지만 기존 판정 흐름은 바꾸지 않는다', () => {
    const humanStopped: SupervisorStopReason = 'human-stopped';
    const parentSignalsRed: SupervisorStopReason = 'parent-signals-red';
    expect(SUPERVISOR_STOP_REASONS).toContain(humanStopped);
    expect(SUPERVISOR_STOP_REASONS).toContain(parentSignalsRed);
    expect(decideNextRun({ results: [merged('a')] })).toMatchObject({
      action: 'stop',
      stopReason: 'converged',
    });
  });

  test('생략한 merge 완결성과 review must-fix 추세는 명시적으로 unmeasured이며 기존 완주를 보존한다', () => {
    const d = decideNextRun({ results: [merged('a')] });
    expect(d.stopReason).toBe('converged');
    expect(d.deliverableMergeCompleteness).toBe('unmeasured');
    expect(d.reviewMustFixTrend).toBe('unmeasured');
  });

  test('완결 병합 증거만 merge 전용 이유로 재시작을 멈추며 부분 병합은 기존 완주 판정을 보존한다', () => {
    const incomplete = decideNextRun({ results: [merged('a')], deliverableMerge: { expected: 2, merged: 1 } });
    const complete = decideNextRun({ results: [merged('a')], deliverableMerge: { expected: 2, merged: 2 } });
    expect(incomplete.stopReason).toBe('converged');
    expect(incomplete.deliverableMergeCompleteness).toBe('incomplete');
    expect(complete.stopReason).toBe('deliverable-merged');
    expect(complete.deliverableMergeCompleteness).toBe('complete');
    expect(complete.why).toBe('산출물 전체가 이미 병합됐다 — 기대 2 · 병합 2');
  });

  test('완결 병합은 미해결 조각이 재시작 가능한 경우에도 재발사를 막고, 생략·부분 병합은 기존 동작을 보존한다', () => {
    const results = [lockRace('retry')];
    const omitted = decideNextRun({ results });
    const incomplete = decideNextRun({ results, deliverableMerge: { expected: 2, merged: 1 } });
    const complete = decideNextRun({ results, deliverableMerge: { expected: 2, merged: 2 } });
    expect(omitted).toMatchObject({ action: 'relaunch', deliverableMergeCompleteness: 'unmeasured' });
    expect(incomplete).toMatchObject({ action: 'relaunch', deliverableMergeCompleteness: 'incomplete' });
    expect(complete).toMatchObject({ action: 'stop', stopReason: 'deliverable-merged', deliverableMergeCompleteness: 'complete' });
  });

  test('review must-fix 추세는 측정값을 보존하지만 병합 전용 정지를 만들지 않는다', () => {
    const d = decideNextRun({ results: [merged('a')], reviewMustFixTrend: 'worsening' });
    expect(d.stopReason).toBe('converged');
    expect(d.reviewMustFixTrend).toBe('worsening');
  });

  test('리뷰 미실행 사유는 no-diff만 converged로, 실패와 생략은 review-unobserved로 가른다', () => {
    const results = [merged('a')];
    expect(decideNextRun({ results, reviewed: true }).stopReason).toBe('converged');
    expect(decideNextRun({ results, reviewed: false, reviewReason: 'no-diff' }).stopReason).toBe('converged');
    expect(decideNextRun({ results, reviewed: false, reviewReason: 'reviewer unavailable' }).stopReason).toBe('review-unobserved');
    expect(decideNextRun({ results, reviewed: false }).stopReason).toBe('review-unobserved');
    expect(decideNextRun({ results }).stopReason).toBe('converged');
  });

  test('⛔ 모르는 실패만 남으면 needs-human 으로 «선다» — 무한 재실행 금지', () => {
    const d = decideNextRun({ results: [merged('a'), mystery('x')] });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('needs-human');
    expect(d.needsHuman).toEqual(['x']);
  });

  test('false-failure만 남고 자동·사람 작업이 모두 0이면 no-actionable-work으로 멈춘다', () => {
    const d = decideNextRun({ results: [falseFailure('signal-lost')] });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('no-actionable-work');
    expect(d.stopReason).not.toBe('converged');
    expect(d.stopReason).not.toBe('needs-human');
    expect(d.needsHuman).toEqual([]);
    expect(d.rerunnable).toEqual([]);
    expect(d.reworkable).toEqual([]);
    expect(d.decomposable).toEqual([]);
    expect(d.repairable).toEqual([]);
    expect(d.classifications).toMatchObject([{ taskId: 'signal-lost', kind: 'false-failure', action: 'no-action' }]);
    expect(d.why).toBe('자동으로 다시 걸 수 있는 조각도 사람이 볼 것도 없다 — 미해결 분류는 완료로 재분류하지 않는다');
  });

  test('quota-only rerun candidates stop immediately with provider and count, not goal blame', () => {
    const quota = { taskId: 'q', feature: 'q', status: 'failed', stage: 'timed-out', failureClassification: 'provider-error', providerErrors: { count: 5, provider: 'grok', category: 'quota' } } as const;
    const decision = decideNextRun({ results: [quota], history: [{ round: 0, landed: 0, actionable: 1 }, { round: 1, landed: 0, actionable: 1 }] });
    expect(decision.action).toBe('stop');
    expect(decision.stopReason).toBe('provider-exhausted');
    expect(decision.why).toContain('grok');
    expect(decision.why).toContain('5');
    expect(decision.why).toContain('elanous usage');
    expect(decision.why).not.toContain('골·불변식');
    expect(decision.classifications[0]).toMatchObject({ kind: 'transient', action: 'rerun' });
    expect(decideNextRun({ results: [{ ...quota, providerErrors: { ...quota.providerErrors, category: 'other' as const } }] }).action).toBe('relaunch');
    expect(decideNextRun({ results: [quota, lockRace('other')] }).action).toBe('relaunch');
    expect(decideNextRun({ results: [quota, { ...quota, taskId: 'q2', providerErrors: undefined }] }).action).toBe('relaunch');
  });

  test('a stall whose retry candidates all timed out names step-timeout instead of blaming the goal', () => {
    const history = [{ round: 0, landed: 0, actionable: 1 }, { round: 1, landed: 0, actionable: 1 }];
    const timedOut = { taskId: 't', feature: 't', status: 'failed', stage: 'timed-out', failureClassification: 'provider-error', providerErrors: { count: 3, provider: 'grok', category: 'other' } } as const;
    const decision = decideNextRun({ results: [timedOut], history });
    expect(decision.action).toBe('stop');
    expect(decision.stopReason).toBe('step-timeout');
    expect(decision.why).toContain('단계 시간 초과');
    expect(decision.why).toContain('grok 3건');
    expect(decision.why).not.toContain('골·불변식');
    // 같은 제자리라도 시간 초과가 아닌 실패면 종전대로 no-progress.
    const gateFailed = { taskId: 'g', feature: 'g', status: 'failed', stage: 'gate-failed', failureClassification: 'provider-error' } as const;
    expect(decideNextRun({ results: [gateFailed], history }).stopReason).toBe('no-progress');
    // 섞여 있으면 이름을 대지 않는다.
    expect(decideNextRun({ results: [timedOut, gateFailed], history: [{ round: 0, landed: 0, actionable: 2 }, { round: 1, landed: 0, actionable: 2 }] }).stopReason).not.toBe('step-timeout');
  });

  test('superviseRun does not invoke rerun for quota-only failures', async () => {
    let reruns = 0;
    const decisions: string[] = [];
    await superviseRun({
      initial: [{ taskId: 'q', feature: 'q', status: 'failed', stage: 'timed-out', failureClassification: 'provider-error', providerErrors: { count: 5, provider: 'grok', category: 'quota' } }],
      rerun: async (previous) => { reruns++; return previous; },
      onDecision: (decision) => { decisions.push(decision.stopReason ?? 'none'); },
    });
    expect(reruns).toBe(0);
    expect(decisions).toEqual(['provider-exhausted']);
  });

  test('⛔ 라운드 상한에 닿으면 «상한에 닿았다»고 말한다(조용히 계속하지 않는다)', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 1, actionable: 3 },
      { round: 1, landed: 1, actionable: 2 },
      { round: 2, landed: 1, actionable: 1 },
    ];
    const d = decideNextRun({ results: [lockRace('z')], history, limits: { maxRounds: 3 } });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('max-rounds');
    expect(d.why).toContain('3');
  });

  test('⭐⛔ 퇴화 — 분해 제안이 없으면 기존 «제자리» 사유와 문면으로 선다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 2 },
      { round: 1, landed: 0, actionable: 2 },
    ];
    // 이번 라운드도 landed 0 · actionable 2 ⇒ 3연속 제자리
    const d = decideNextRun({ results: [lockRace('p'), lockRace('q')], history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('no-progress');
    expect(d.why).toBe('2라운드 연속 제자리 — base=main 기준 완료 0 · 착지 0 · 남은 조각도 안 줄었다(2). 골·불변식을 의심할 자리 · 골 개정 관측 불가 — 결과에 관측이 없다');
  });

  test('리뷰 must-fix improving 추이는 이력에 실려 제자리 정지를 막지만 stable·worsening·unmeasured는 막지 않는다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 1, reviewMustFixTrend: 'stable' },
      { round: 1, landed: 0, actionable: 1, reviewMustFixTrend: 'stable' },
    ];
    const results = [lockRace('retry')];

    const improving = decideNextRun({
      results,
      history,
      limits: { maxRounds: 9, stallRounds: 2 },
      reviewMustFixTrend: 'improving',
    });
    expect(improving.action).toBe('relaunch');
    expect(improving.stopReason).not.toBe('no-progress');
    expect(improving.reviewMustFixTrend).toBe('improving');

    for (const reviewMustFixTrend of ['stable', 'worsening', undefined] as const) {
      expect(decideNextRun({
        results,
        history,
        limits: { maxRounds: 9, stallRounds: 2 },
        ...(reviewMustFixTrend === undefined ? {} : { reviewMustFixTrend }),
      }).stopReason).toBe('no-progress');
    }
  });

  test('improving 추이가 반복되어도 기존 max-rounds 상한에서 멈춘다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 1, reviewMustFixTrend: 'improving' },
      { round: 1, landed: 0, actionable: 1, reviewMustFixTrend: 'improving' },
      { round: 2, landed: 0, actionable: 1, reviewMustFixTrend: 'improving' },
    ];
    const d = decideNextRun({
      results: [lockRace('retry')],
      history,
      limits: { maxRounds: 3, stallRounds: 2 },
      reviewMustFixTrend: 'improving',
    });

    expect(d).toMatchObject({ action: 'stop', stopReason: 'max-rounds', reviewMustFixTrend: 'improving' });
  });

  test('madeProgress는 improving만 추가 신호로 쓰며 landed와 actionable 감소를 보존한다', () => {
    const previous: SupervisorRound = { round: 0, landed: 0, actionable: 3, reviewMustFixTrend: 'stable' };
    expect(madeProgress(previous, { round: 1, landed: 0, actionable: 3, reviewMustFixTrend: 'improving' })).toBe(true);
    expect(madeProgress(previous, { round: 1, landed: 0, actionable: 3, reviewMustFixTrend: 'stable' })).toBe(false);
    expect(madeProgress(previous, { round: 1, landed: 0, actionable: 3, reviewMustFixTrend: 'worsening' })).toBe(false);
    expect(madeProgress(previous, { round: 1, landed: 0, actionable: 3, reviewMustFixTrend: 'unmeasured' })).toBe(false);
    expect(madeProgress(previous, { round: 1, landed: 1, actionable: 3, reviewMustFixTrend: 'stable' })).toBe(true);
    expect(madeProgress(previous, { round: 1, landed: 0, actionable: 2, reviewMustFixTrend: 'stable' })).toBe(true);
  });

  test('퇴화 중 두 조각 이상 분해 제안은 제자리와 구별해 목표·조각 수·조각 설명을 말한다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 1 },
      { round: 1, landed: 0, actionable: 1 },
    ];
    const d = decideNextRun({
      results: [decomposable('split', '결제 흐름', [
        { id: 'api', feature: 'API 분리', dependsOn: [] },
        { id: 'ui', feature: 'UI 분리', dependsOn: ['api'] },
      ])],
      history,
      limits: { maxRounds: 9, stallRounds: 2 },
    });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('decomposable-no-progress');
    expect(d.stopReason).not.toBe('no-progress');
    expect(d.why).toBe('2라운드 연속 제자리지만 분해 제안이 있다 — 결제 흐름을(를) 조각 2개로: API 분리 · UI 분리 · CORE(루브릭 행동 묶음 1): API 분리 · FU: UI 분리');
  });

  test('수리 조각만 있으면 taskId를 직접 보존하고 add-repair-task로 판정한다', () => {
    const d = decideNextRun({ results: [repairable('repair-a'), repairable('repair-b')] });
    expect(d.action).toBe('add-repair-task');
    expect(d.repairable).toEqual(['repair-a', 'repair-b']);
    expect(d.decomposable).toEqual([]);
    expect(d.why).toContain('수리 조각을 붙인다');
  });

  test('수리 조각은 재실행·재작업·분해와 섞여도 add-repair-task를 우선한다', () => {
    const d = decideNextRun({ results: [repairable('repair'), lockRace('retry'), unconverged('rework'), decomposable('split')] });
    expect(d.action).toBe('add-repair-task');
    expect(d.repairable).toEqual(['repair']);
    expect(d.rerunnable).toEqual(['retry']);
    expect(d.reworkable).toEqual(['rework']);
    expect(d.decomposable).toEqual(['split']);
  });

  test('수리 조각만 남아도 실제 수를 기록하고 제자리 정지 사유에 드러낸다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 2 },
      { round: 1, landed: 0, actionable: 2 },
    ];
    const results = [repairable('a'), repairable('b')];
    const d = decideNextRun({ results, history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('no-progress');
    expect(d.repairable).toEqual(['a', 'b']);
    expect(d.why).toContain('2');
    expect(appendRound(history, results)[2]).toEqual({ round: 2, landed: 0, actionable: 2, unknownTimeTaskIds: ['a', 'b'] });
    expect(madeProgress({ round: 0, landed: 0, actionable: 3 }, { round: 1, landed: 0, actionable: 1 })).toBe(true);
  });

  test('분해 조각만 있으면 taskId를 직접 보존하고 기존 relaunch를 유지한다', () => {
    const results = [decomposable('split-a'), decomposable('split-b')];
    const d = decideNextRun({ results });
    expect(d.action).toBe('relaunch');
    expect(d.decomposable).toEqual(['split-a', 'split-b']);
    expect(d.repairable).toEqual([]);
    expect(d.why).toContain('분해 2');
    expect(appendRound([], results)).toEqual([{ round: 0, landed: 0, actionable: 2, unknownTimeTaskIds: ['split-a', 'split-b'] }]);
  });

  test('rerunnable 만 있는 기존 입력의 판정과 숫자는 그대로다', () => {
    const d = decideNextRun({ results: [lockRace('a'), lockRace('b')] });
    expect(d.action).toBe('relaunch');
    expect(d.why).toContain('그대로 재실행 2');
    expect(appendRound([], [lockRace('a'), lockRace('b')])).toEqual([{ round: 0, landed: 0, actionable: 2, noPrTaskIds: ['a', 'b'], noPrFeatureKeys: ['a', 'b'], unknownTimeTaskIds: ['a', 'b'] }]);
  });

  test('⭐ 착지가 «하나라도» 있으면 제자리가 아니다 — 계속 돈다', () => {
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 2 },
      { round: 1, landed: 0, actionable: 2 },
    ];
    const d = decideNextRun({ results: [merged('ok'), lockRace('p'), lockRace('q')], history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(d.action).toBe('relaunch');
  });

  test('남은 조각이 «줄면» 진전이다', () => {
    expect(madeProgress({ round: 0, landed: 0, actionable: 5 }, { round: 1, landed: 0, actionable: 3 })).toBe(true);
    expect(madeProgress({ round: 0, landed: 0, actionable: 3 }, { round: 1, landed: 0, actionable: 3 })).toBe(false);
    expect(madeProgress(undefined, { round: 0, landed: 0, actionable: 3 })).toBe(true);
  });

  test('열린 PR(done · pr-opened · 미병합)은 2라운드여도 needs-human 이고 why 에 번호와 mergeReason 이 있다', () => {
    const openPr = {
      taskId: 'open-pr', feature: 'open-pr', status: 'done', stage: 'pr-opened', merged: false,
      prNumber: 19915, mergeReason: 'decision-signal-red',
    } as never;
    const first = decideNextRun({ results: [openPr] });
    expect(first.action).toBe('stop');
    expect(first.stopReason).toBe('needs-human');
    expect(first.why).toContain('19915');
    expect(first.why).toContain('decision-signal-red');
    expect(first.why).not.toContain('골·불변식을 의심');
    expect(first.reworkable).toEqual([]);
    const second = decideNextRun({
      results: [openPr],
      history: [{ round: 0, landed: 0, actionable: 0 }],
    });
    expect(second.stopReason).toBe('needs-human');
    expect(second.stopReason).not.toBe('no-progress');
    expect(second.stopReason).not.toBe('decomposable-no-progress');
    expect(second.why).toContain('19915');
    expect(second.why).toContain('decision-signal-red');
    expect(second.classifications.map((c) => `${c.kind}:${c.action}`)).toEqual(['awaiting-human:needs-human']);
  });
  test('ok=true 이고 자기 base 대비 커밋이 있으면 착지 0 이어도 제자리가 아니다', () => {
    const finished = (id: string) => ({
      taskId: id, feature: id, status: 'done', stage: 'committed', merged: false,
      ok: true, base: 'bench/x', commitsAheadOfBase: 2,
    }) as never;
    const stillOpen = {
      taskId: 'open', feature: 'open', status: 'done', stage: 'pr-opened', merged: false,
      ok: false, base: 'bench/x', commitsAheadOfBase: 0,
    } as never;
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, baseCompleted: 1, base: 'bench/x', actionable: 2 },
      { round: 1, landed: 0, baseCompleted: 1, base: 'bench/x', actionable: 2 },
    ];
    const results = [finished('a'), finished('b'), stillOpen];
    const next = appendRound(history, results)[2]!;
    expect(countLanded(results)).toBe(0);
    expect(countBaseCompleted(results)).toBe(2);
    expect(next).toEqual({ round: 2, landed: 0, baseCompleted: 2, base: 'bench/x', actionable: 3, unknownTimeTaskIds: ['a', 'b', 'open'] });
    expect(madeProgress(history[1], next)).toBe(true);
    const decision = decideNextRun({ results, history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(decision.stopReason).not.toBe('no-progress');
    expect(decision.action).toBe('relaunch');
  });

  test('ok=true 여도 base 대비 커밋이 0 이면 지금처럼 제자리다', () => {
    const empty = (id: string) => ({
      taskId: id, feature: id, status: 'done', stage: 'committed', merged: false,
      ok: true, base: 'bench/x', commitsAheadOfBase: 0,
    }) as never;
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, baseCompleted: 0, base: 'bench/x', actionable: 1 },
      { round: 1, landed: 0, baseCompleted: 0, base: 'bench/x', actionable: 1 },
    ];
    const results = [empty('a'), lockRace('stuck')];
    const decision = decideNextRun({ results, history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(countBaseCompleted(results)).toBe(0);
    expect(decision.stopReason).toBe('no-progress');
    expect(decision.why).toContain('base=bench/x 기준 완료 0 · 착지 0');
    expect(madeProgress(history[1], appendRound(history, results)[2]!)).toBe(false);
  });

  test('커밋이 있어도 ok 가 아니면 완료로 세지 않는다', () => {
    const unfinished = (id: string) => ({
      taskId: id, feature: id, status: 'failed', stage: 'gate-failed',
      ok: false, base: 'bench/x', commitsAheadOfBase: 2,
    }) as never;
    const history: SupervisorRound[] = [
      { round: 0, landed: 0, actionable: 1 },
      { round: 1, landed: 0, actionable: 1 },
    ];
    const results = [unfinished('a')];
    expect(countBaseCompleted(results)).toBe(0);
    expect(appendRound(history, results)[2]).toEqual({ round: 2, landed: 0, baseCompleted: 0, base: 'bench/x', actionable: 1, noPrTaskIds: ['a'], noPrFeatureKeys: ['a'], unknownTimeTaskIds: ['a'] });
    const decision = decideNextRun({ results, history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(decision.stopReason).toBe('no-progress');
    expect(decision.why).toContain('base=bench/x 기준 완료 0 · 착지 0');
  });

  test('worktree-only 완료는 병합 없이 라운드 진전이며 남은 실패는 다시 건다', () => {
    const first = [lockRace('a'), lockRace('b')];
    const second = [worktreeCompleted('a'), lockRace('b')];
    const history = appendRound([], first);
    const next = appendRound(history, second)[1]!;
    expect(history[0]).toEqual({ round: 0, landed: 0, actionable: 2, noPrTaskIds: ['a', 'b'], noPrFeatureKeys: ['a', 'b'], unknownTimeTaskIds: ['a', 'b'] });
    expect(countLanded(second)).toBe(1);
    expect(next).toEqual({ round: 1, landed: 1, actionable: 1, noPrTaskIds: ['b'], noPrFeatureKeys: ['b'], unknownTimeTaskIds: ['b'] });
    expect(madeProgress(history[0], next)).toBe(true);
    const decision = decideNextRun({ results: second, history, limits: { maxRounds: 9, stallRounds: 1 } });
    expect(decision.action).toBe('relaunch');
    expect(decision.stopReason).not.toBe('no-progress');
    expect(decision.rerunnable).toEqual(['b']);
    expect(decision.reworkable).toEqual([]);
    expect(decision.decomposable).toEqual([]);
  });

  test('countLanded — done 이 아니라 merged 를 센다(그 둘은 다른 값)', () => {
    expect(countLanded([merged('a'), unconverged('b')])).toBe(1);
    expect(countLanded([unconverged('b')])).toBe(0);
  });

  test('appendRound — 라운드 기록이 «잰 값»으로 쌓인다', () => {
    let h = appendRound([], [merged('a'), lockRace('b')]);
    expect(h).toEqual([{ round: 0, landed: 1, actionable: 1, noPrTaskIds: ['b'], noPrFeatureKeys: ['b'], unknownTimeTaskIds: ['b'] }]);
    h = appendRound(h, [merged('b')]);
    expect(h[1]).toEqual({ round: 1, landed: 1, actionable: 0 });
  });

  test('appendRound는 결정의 이미 정규화된 review must-fix 추이를 다음 제자리 비교용 이력에 보존한다', () => {
    const history = appendRound([], [lockRace('retry')], 'improving');
    expect(history).toEqual([{ round: 0, landed: 0, actionable: 1, reviewMustFixTrend: 'improving', noPrTaskIds: ['retry'], noPrFeatureKeys: ['retry'], unknownTimeTaskIds: ['retry'] }]);
    expect(madeProgress(history[0], { round: 1, landed: 0, actionable: 1, reviewMustFixTrend: 'stable' })).toBe(false);
  });

  test('⛔ 이 모듈은 아무것도 «실행»하지 않는다 — 판정만 낸다', () => {
    const src = require('node:fs').readFileSync(require('node:path').join(import.meta.dir, 'run-supervisor.ts'), 'utf-8');
    // ⛔ 문자열 포함으로 세지 않는다 — 이 파일 «주석»이 respawn 을 인용하고 있어서 그렇게 세면 거짓 양성이 난다.
    //   (2026-08-19: 첫 판이 정확히 그것으로 걸렸다.) 실행을 뜻하는 «호출·import» 만 본다.
    expect(src).not.toMatch(/child_process/);
    expect(src).not.toMatch(/spawnSync\(|execFileSync\(|execSync\(/);
    expect(src).not.toMatch(/orchestrateSelfDev\(/);
  });

  test('골 개정 관측을 실은 결과가 없으면 no-progress 정지 문면에 관측 불가를 구별해 낸다', () => {
    const noObservation = decideNextRun({
      results: [lockRace('a')],
      history: [
        { round: 0, landed: 0, actionable: 1 },
        { round: 1, landed: 0, actionable: 1 },
      ],
    });
    const noAttempts = decideNextRun({
      results: [
        {
          taskId: 'a', feature: 'a', status: 'failed', stage: 'error',
          error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
          goalPlanRevision: { status: 'read', attempted: 0, applied: 0, failureReasons: [] },
        } as never,
      ] as never,
      history: [
        { round: 0, landed: 0, actionable: 1 },
        { round: 1, landed: 0, actionable: 1 },
      ],
    });

    expect(noObservation.stopReason).toBe('no-progress');
    expect(noObservation.why).toBe('2라운드 연속 제자리 — base=main 기준 완료 0 · 착지 0 · 남은 조각도 안 줄었다(1). 골·불변식을 의심할 자리 · 골 개정 관측 불가 — 결과에 관측이 없다');
    expect(noObservation.why).not.toContain('골 개정 시도 없음 — 원장을 읽었으나 시도 0 · 적용 0');
    expect(noObservation.why).not.toBe(noAttempts.why);
    expect(noAttempts.why).toBe('2라운드 연속 제자리 — base=main 기준 완료 0 · 착지 0 · 남은 조각도 안 줄었다(1). 골·불변식을 의심할 자리 · 골 개정 시도 없음 — 원장을 읽었으나 시도 0 · 적용 0');
  });

  test('골 개정 관측을 아직 읽지 않았음을 정지 문면에 구별해 낸다', () => {
    const d = decideNextRun({
      results: [mergedWithGoalPlanRevision(undefined)],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 1 · 골 개정 관측을 아직 읽지 않았다');
  });

  test('골 개정 관측 읽기 실패를 정지 사유는 바꾸지 않고 이유로 낸다', () => {
    const d = decideNextRun({
      results: [mergedWithGoalPlanRevision({
        status: 'read-failed', reason: 'unreadable-files', scannedFiles: 2, unreadableFiles: 1, ledgerDirectory: '/tmp/ledger',
      })],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 1 · 골 개정 관측 읽기 실패 — unreadable-files');
  });

  test('읽었지만 골 개정 시도가 없던 결과를 정지 문면에 구별해 낸다', () => {
    const d = decideNextRun({
      results: [mergedWithGoalPlanRevision({
        status: 'read', attempted: 0, applied: 0, failureReasons: [],
      })],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 1 · 골 개정 시도 없음 — 원장을 읽었으나 시도 0 · 적용 0');
  });

  test('전부 실패한 골 개정 시도는 횟수·적용 수·이름 있는 실패 사유를 정지 문면에 낸다', () => {
    const d = decideNextRun({
      results: [mergedWithGoalPlanRevision({
        status: 'read', attempted: 2, applied: 0, failureReasons: ['contract-conflict', 'budget-exhausted'],
      })],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 1 · 골 개정 시도 2 · 적용 0 · 실패 사유 contract-conflict · budget-exhausted');
  });

  test('혼합 shard의 미읽음과 읽은 시도 결과를 함께 보존한다', () => {
    const d = decideNextRun({
      results: [
        mergedWithGoalPlanRevision(undefined),
        { taskId: 'b', feature: 'b', status: 'done', stage: 'merged', merged: true,
          goalPlanRevision: { status: 'read', attempted: 2, applied: 1, failureReasons: ['budget-exhausted'] } } as never,
      ],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 2 · 골 개정 관측을 아직 읽지 않았다 · 골 개정 시도 2 · 적용 1 · 실패 사유 budget-exhausted');
  });

  test('혼합 shard의 읽기 실패와 성공한 읽기 결과를 함께 보존한다', () => {
    const d = decideNextRun({
      results: [
        mergedWithGoalPlanRevision({
          status: 'read-failed', reason: 'unreadable-files', scannedFiles: 2, unreadableFiles: 1, ledgerDirectory: '/tmp/ledger',
        }),
        { taskId: 'b', feature: 'b', status: 'done', stage: 'merged', merged: true,
          goalPlanRevision: { status: 'read', attempted: 3, applied: 2, failureReasons: ['contract-conflict'] } } as never,
      ],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 2 · 골 개정 관측 읽기 실패 — unreadable-files · 골 개정 시도 3 · 적용 2 · 실패 사유 contract-conflict');
  });

  test('혼합 read shard의 성공과 적용 실패를 합산해 실패 사유를 보존한다', () => {
    const d = decideNextRun({
      results: [
        mergedWithGoalPlanRevision({ status: 'read', attempted: 1, applied: 1, failureReasons: [] }),
        { taskId: 'b', feature: 'b', status: 'done', stage: 'merged', merged: true,
          goalPlanRevision: { status: 'read', attempted: 2, applied: 0, failureReasons: ['expected-text-not-found'] } } as never,
      ],
    });
    expect(d.stopReason).toBe('converged');
    expect(d.why).toBe('완주 — 미해결 조각 0 · 이번 라운드 착지 2 · 골 개정 시도 3 · 적용 1 · 실패 사유 expected-text-not-found');
  });

  test('wiring — superviseRun decision observations retain runId while dev-cli and orchestrate-cli keep their existing surface wrappers', async () => {
    const runId = 'decision-observation-run-id';
    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];

    await superviseRun({
      initial: [{
        taskId: 'landed', feature: 'landed', status: 'done', stage: 'merged', merged: true, runId,
      } as never],
      rerun: async (previous) => previous,
      limits: { maxRounds: 1 },
      observe: (event, data) => { observations.push({ event, data }); },
    });

    expect(observations.find(({ event }) => event === 'decision')?.data.runId).toBe(runId);
  });

  test('superviseRun forwards no-diff only when every unreviewed child has no diff', async () => {
    const stopReasonFor = async (reviewReasons: Array<string | undefined>): Promise<string | undefined> => {
      const decisions: Array<{ stopReason?: string }> = [];
      await superviseRun({
        initial: reviewReasons.map((reviewReason, index) => ({
          taskId: `unreviewed-${index}`, feature: 'unreviewed', status: 'done', stage: 'merged', merged: true, reviewed: false,
          ...(reviewReason !== undefined ? { reviewReason } : {}),
        })),
        rerun: async (previous) => previous,
        onDecision: (decision) => { decisions.push(decision); },
      });
      expect(decisions).toHaveLength(1);
      return decisions[0]?.stopReason;
    };

    expect(await stopReasonFor(['no-diff'])).toBe('converged');
    expect(await stopReasonFor(['reviewer unavailable'])).toBe('review-unobserved');
    expect(await stopReasonFor([undefined])).toBe('review-unobserved');
    expect(await stopReasonFor(['no-diff', 'reviewer unavailable'])).toBe('review-unobserved');
    expect(await stopReasonFor(['reviewer unavailable', 'no-diff'])).toBe('review-unobserved');
    expect(await stopReasonFor(['no-diff', undefined])).toBe('review-unobserved');
    expect(await stopReasonFor([undefined, 'no-diff'])).toBe('review-unobserved');
    expect(await stopReasonFor(['no-diff', 'no-diff'])).toBe('converged');
  });

  test('wiring — decideNextRun이 내부 formatter를 정지 문면에 연결하고 runSelfOrchestrateCliCommand의 superviseRun 경로가 판정에 닿는다', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const supervisor = fs.readFileSync(path.join(import.meta.dir, 'run-supervisor.ts'), 'utf-8');
    const caller = fs.readFileSync(path.join(import.meta.dir, 'orchestrate-cli.ts'), 'utf-8');
    expect(supervisor).toMatch(/const goalPlanRevisionObservation = formatGoalPlanRevisionObservation\(results\)/);
    expect(supervisor).toMatch(/why: withGoalPlanRevisionObservation\(/);
    expect(supervisor).not.toMatch(/export function formatGoalPlanRevisionObservation/);
    expect(supervisor).toMatch(/(?:const|let) decision = decideNextRun\(/);
    expect(caller).toMatch(/export async function runSelfOrchestrateCliCommand[\s\S]*?results = await superviseRun\(/);
  });
});

describe('산출물의 «눈» — 판정 «전»에 보고, 「안 쟀다」와 「못 쟀다」를 가른다', () => {
  const brokenDeploy = new Map([
    ['single', { target: 'http://127.0.0.1:31415/', findings: [{ kind: 'empty-body', certainty: 'confirmed' } as never] }],
  ]);

  test('⭐⭐ 눈이 「깨졌다」고 답하면 «판정»이 그것을 본다 — 종전엔 구조적으로 못 봤다', () => {
    const landed = { taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never;
    const blind = decideNextRun({ results: [landed] });
    const seeing = decideNextRun({ results: [landed], deployFindings: brokenDeploy });
    // ⛔ 같은 결과인데 «눈이 있을 때만» 조치할 것이 생긴다.
    expect(blind.classifications.length).toBe(0);
    expect(seeing.classifications.length).toBeGreaterThan(0);
    expect(seeing.classifications.some((c) => c.kind === 'deliverable-broken')).toBe(true);
  });

  test("⛔ 「못 쟀다」는 「결함 0」이 «아니다» — deliverableUnmeasured 가 판정에 흐른다", () => {
    const landed = { taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never;
    // ⛔⭐ 세 상태가 «서로 다른 값»이어야 한다 — boolean 으로 접으면 둘이 뭉개진다.
    const notAttempted = decideNextRun({ results: [landed] });
    const failed = decideNextRun({ results: [landed], deliverableObservation: 'failed' });
    const observed = decideNextRun({ results: [landed], deployFindings: new Map(), deliverableObservation: 'observed' });

    expect(notAttempted.deliverableObservation).toBe('not-attempted');
    expect(failed.deliverableObservation).toBe('failed');
    expect(observed.deliverableObservation).toBe('observed');
    // 🔑 그리고 앞의 «둘»은 서로도 달라야 한다 — 「원래 볼 게 없다」와 「봐야 하는데 못 봤다」.
    expect(notAttempted.deliverableObservation).not.toBe(failed.deliverableObservation);
    // ⊕ 「봤다」만 「결함 0」을 말할 자격이 있다.
    expect(observed.deliverableUnmeasured).toBe(false);
    // ⛔ 「모르는 기본값」 금지 — findings 가 «왔는데» 상태를 안 주면 「안 달았다」가 아니라 「봤다」다.
    const inferred = decideNextRun({ results: [landed], deployFindings: new Map() });
    expect(inferred.deliverableObservation).toBe('observed');
    expect(notAttempted.deliverableUnmeasured).toBe(true);
    expect(failed.deliverableUnmeasured).toBe(true);
  });

  test('superviseRun observes the same run identifier at both entrances and reuses the result fallback for terminal persistence', async () => {
    const operatorDir = mkdtempSync(join(tmpdir(), 'supervisor-decision-run-id-'));
    const runStoreRunId = 'run-store-wins';
    const resultRunId = 'result-fallback';
    saveSelfDevRun({ runId: runStoreRunId, createdAt: 1, updatedAt: 1, results: [] }, operatorDir);
    saveSelfDevRun({ runId: resultRunId, createdAt: 1, updatedAt: 1, results: [] }, operatorDir);
    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];

    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: resultRunId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      runStore: { runId: runStoreRunId, operatorDir },
      observe: (event, data) => { observations.push({ event, data }); },
    });

    expect(observations.find(({ event }) => event === 'decision')!.data.runId).toBe(runStoreRunId);
    expect(observations).toContainEqual({
      event: 'supervisor-stop.persisted',
      data: {
        runId: runStoreRunId,
        reason: 'needs-human',
        outcome: 'persisted',
        storagePath: operatorDir,
        storageSource: 'operator-dir',
      },
    });

    const fallbackObservations: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: resultRunId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      runStore: { operatorDir },
      observe: (event, data) => { fallbackObservations.push({ event, data }); },
    });

    expect(fallbackObservations.find(({ event }) => event === 'decision')!.data.runId).toBe(resultRunId);
    expect(fallbackObservations).toContainEqual({
      event: 'supervisor-stop.persisted',
      data: {
        runId: resultRunId,
        reason: 'needs-human',
        outcome: 'persisted',
        storagePath: operatorDir,
        storageSource: 'operator-dir',
      },
    });
  });

  test('superviseRun observes a missing run identifier as null rather than omitting it', async () => {
    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error',
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      observe: (event, data) => { observations.push({ event, data }); },
    });

    expect(observations.find(({ event }) => event === 'decision')!.data).toMatchObject({ runId: null });
  });

  test('superviseRun writes terminal reasons to the operator store rather than an isolated checkpoint directory', async () => {
    const operatorDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-operator-'));
    const isolatedDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-isolated-'));
    const runId = 'persisted-needs-human';
    saveSelfDevRun({ runId, createdAt: 1, updatedAt: 1, results: [] }, operatorDir);
    saveSelfDevRun({ runId, createdAt: 1, updatedAt: 1, results: [] }, isolatedDir);

    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      runStore: { runId, operatorDir, isolatedDir },
      observe: (event, data) => { observations.push({ event, data }); },
    });

    expect(loadSelfDevRun(runId, operatorDir)?.supervisorStopReason).toBe('needs-human');
    expect(loadSelfDevRun(runId, isolatedDir)?.supervisorStopReason).toBeUndefined();
    expect(observations).toContainEqual({
      event: 'supervisor-stop.persisted',
      data: {
        runId,
        reason: 'needs-human',
        outcome: 'persisted',
        storagePath: operatorDir,
        storageSource: 'operator-dir',
      },
    });
  });

  test('superviseRun preserves the legacy runStore dir as the operator-store alias', async () => {
    const operatorDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-legacy-operator-'));
    const isolatedDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-legacy-isolated-'));
    const runId = 'legacy-operator-dir';
    saveSelfDevRun({ runId, createdAt: 1, updatedAt: 1, results: [] }, operatorDir);
    saveSelfDevRun({ runId, createdAt: 1, updatedAt: 1, results: [] }, isolatedDir);

    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      runStore: { runId, dir: operatorDir, isolatedDir },
    });

    expect(loadSelfDevRun(runId, operatorDir)?.supervisorStopReason).toBe('needs-human');
    expect(loadSelfDevRun(runId, isolatedDir)?.supervisorStopReason).toBeUndefined();
  });

  test('superviseRun observes a missing operator run record using the result runId', async () => {
    const operatorDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-missing-'));
    const runId = 'missing-operator-record';
    const observations: Array<{ event: string; data: Record<string, unknown> }> = [];

    await superviseRun({
      initial: [{
        taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' },
      } as never],
      rerun: async (previous) => previous,
      runStore: { operatorDir },
      observe: (event, data) => { observations.push({ event, data }); },
    });

    expect(observations).toContainEqual({
      event: 'supervisor-stop.missing-record',
      data: {
        runId,
        reason: 'needs-human',
        outcome: 'missing-record',
        storagePath: operatorDir,
        storageSource: 'operator-dir',
      },
    });
  });

  test('superviseRun records run-store-dir and process-default storage sources without selecting isolatedDir', async () => {
    const runStoreDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-run-store-'));
    const isolatedDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-default-isolated-'));
    const legacyRunId = 'legacy-store-source';
    saveSelfDevRun({ runId: legacyRunId, createdAt: 1, updatedAt: 1, results: [] }, runStoreDir);
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{ taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: legacyRunId,
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' } } as never],
      rerun: async (previous) => previous,
      runStore: { runId: legacyRunId, dir: runStoreDir, isolatedDir },
      observe: (event, data) => { events.push({ event, data }); },
    });
    expect(events).toContainEqual({
      event: 'supervisor-stop.persisted',
      data: {
        runId: legacyRunId,
        reason: 'needs-human',
        outcome: 'persisted',
        storagePath: runStoreDir,
        storageSource: 'run-store-dir',
      },
    });
    // loadSelfDevRun falls back to the machine-ledger mirror (#22313), so check isolatedDir's own checkpoint file.
    expect(existsSync(join(isolatedDir, `${legacyRunId}.json`))).toBe(false);

    const missingDir = join(mkdtempSync(join(tmpdir(), 'supervisor-stop-missing-dir-')), 'absent');
    const missingDirectoryEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{ taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: 'missing-dir-source',
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' } } as never],
      rerun: async (previous) => previous,
      runStore: { operatorDir: missingDir },
      observe: (event, data) => { missingDirectoryEvents.push({ event, data }); },
    });
    expect(missingDirectoryEvents).toContainEqual({
      event: 'supervisor-stop.missing-directory',
      data: {
        runId: 'missing-dir-source',
        reason: 'needs-human',
        outcome: 'missing-directory',
        storagePath: missingDir,
        storageSource: 'operator-dir',
      },
    });

    const ioErrorPath = join(mkdtempSync(join(tmpdir(), 'supervisor-stop-io-error-')), 'not-a-directory');
    writeFileSync(ioErrorPath, 'not a run store');
    const ioErrorEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [{ taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: 'io-error-source',
        error: { code: 'BOOM', message: 'TypeError: undefined is not a function' } } as never],
      rerun: async (previous) => previous,
      runStore: { operatorDir: ioErrorPath },
      observe: (event, data) => { ioErrorEvents.push({ event, data }); },
    });
    expect(ioErrorEvents).toContainEqual({
      event: 'supervisor-stop.io-error',
      data: {
        runId: 'io-error-source',
        reason: 'needs-human',
        outcome: 'io-error',
        storagePath: ioErrorPath,
        storageSource: 'operator-dir',
      },
    });

    const defaultStateDir = mkdtempSync(join(tmpdir(), 'supervisor-stop-process-default-'));
    const defaultRunId = `process-default-source-${crypto.randomUUID()}`;
    const defaultRunStoreDir = selfDevRunsDir(defaultStateDir);
    const priorStateDir = process.env.ELANOUS_STATE_DIR;
    const defaultEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    try {
      mkdirSync(defaultRunStoreDir, { recursive: true });
      process.env.ELANOUS_STATE_DIR = defaultStateDir;
      await superviseRun({
        initial: [{ taskId: 'unknown', feature: 'unknown', status: 'failed', stage: 'error', runId: defaultRunId,
          error: { code: 'BOOM', message: 'TypeError: undefined is not a function' } } as never],
        rerun: async (previous) => previous,
        observe: (event, data) => { defaultEvents.push({ event, data }); },
      });
    } finally {
      if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = priorStateDir;
      rmSync(defaultStateDir, { recursive: true, force: true });
    }
    expect(defaultEvents).toContainEqual({
      event: 'supervisor-stop.missing-record',
      data: {
        runId: defaultRunId,
        reason: 'needs-human',
        outcome: 'missing-record',
        storagePath: defaultRunStoreDir,
        storageSource: 'process-default',
      },
    });
  });

  test('⭐ superviseRun 이 라운드마다 눈을 «부른다» — 그리고 그 답이 판정에 실린다', async () => {
    let called = 0;
    const seen: string[] = [];
    await superviseRun({
      initial: [{ taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => {
        called += 1;
        return { deployFindings: brokenDeploy, unmeasured: [] };
      },
      observe: (event) => { seen.push(event); },
      rerun: async (prev) => prev,
    });
    expect(called).toBeGreaterThan(0);
    expect(seen).toContain('decision');
  });

  test('성공한 눈의 주소별 결과와 세 상태가 관측 기록에 남는다', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const landed = { taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never;
    await superviseRun({
      initial: [landed],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => ({
        deployFindings: new Map([['single', { target: 'http://127.0.0.1:31415/', findings: [] }]]),
        unmeasured: [],
      }),
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async (previous) => previous,
    });

    expect(events.find(({ event }) => event === 'deliverable-observe.observed')!.data).toEqual({
      addressCount: 1,
      results: [{ taskId: 'single', target: 'http://127.0.0.1:31415/', findings: [] }],
      unmeasured: [],
    });
    expect(events.find(({ event }) => event === 'decision')!.data).toMatchObject({
      deliverableObservation: 'observed',
      deliverableUnmeasured: false,
    });

    const states: Array<Record<string, unknown>> = [];
    for (const observeDeliverables of [
      undefined,
      async () => { throw new Error('CDP 없음'); },
    ] as const) {
      await superviseRun({
        initial: [landed],
        limits: { maxRounds: 1 },
        ...(observeDeliverables ? { observeDeliverables } : {}),
        observe: (event, data) => { if (event === 'decision') states.push(data); },
        rerun: async (previous) => previous,
      });
    }
    expect(states).toEqual([
      expect.objectContaining({ deliverableObservation: 'not-attempted', deliverableUnmeasured: true }),
      expect.objectContaining({ deliverableObservation: 'failed', deliverableUnmeasured: true }),
    ]);
  });

  test('⛔⭐ 눈이 «죽으면» 「완주」라 부르지 않는다 — stopReason 이 갈린다', async () => {
    // ⚠️ 이 창의 앞선 주장(*"눈이 죽어도 루프가 «안 멈춘다»"*)은 «틀렸다»(리뷰 #10556).
    //   조각이 다 끝났으면 조치할 것이 없어 «멈추는 게 맞다». 문제는 «무슨 이름으로» 멈추냐였다.
    //   ⇒ 계약은 「안 멈춘다」가 아니라 ***「'converged' 라 부르지 않는다」***이다.
    const decisions: Array<{ stopReason?: string; deliverableObservation: string }> = [];
    await superviseRun({
      initial: [{ taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => { throw new Error('CDP 없음'); },
      onDecision: (d) => { decisions.push(d as never); },
      rerun: async (prev) => prev,
    });
    expect(decisions[0]!.stopReason).toBe('deliverable-unobserved');
    expect(decisions[0]!.stopReason).not.toBe('converged');

    // 대조 — 눈이 «답을 내면» 같은 결과가 진짜 완주다.
    const ok: Array<{ stopReason?: string }> = [];
    await superviseRun({
      initial: [{ taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => ({ deployFindings: new Map(), unmeasured: [] }),
      onDecision: (d) => { ok.push(d as never); },
      rerun: async (prev) => prev,
    });
    expect(ok[0]!.stopReason).toBe('converged');
  });

  test('⛔ 눈이 죽은 사실이 관측·판정 «양쪽»에 남는다', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const decisions: Array<{ deliverableObservation: string; deliverableUnmeasured: boolean }> = [];
    const out = await superviseRun({
      initial: [{ taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => { throw new Error('CDP 없음'); },
      observe: (event, data) => { events.push({ event, data }); },
      onDecision: (d) => { decisions.push(d); },
      rerun: async (prev) => prev,
    });
    expect(out).toHaveLength(1);                                   // 루프가 멈추지 않았다
    expect(events.some((e) => e.event === 'deliverable-observe.failed')).toBe(true);
    // ⛔⭐ 이벤트만 보면 «두 상태가 붕괴돼도» 통과한다(리뷰 #10556: Goodhart 시험).
    //   ⇒ 「판정에 «무엇으로» 남았나」를 문다 — 눈이 죽었으면 'failed' 여야 하고 'not-attempted' 면 안 된다.
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.deliverableObservation).toBe('failed');
    expect(decisions[0]!.deliverableUnmeasured).toBe(true);
  });

  test('supervisor rerun callback alone receives the relaunch marker', async () => {
    const invocations: Array<{ relaunch: true }> = [];
    await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 1 },
      rerun: async (_previous, invocation) => {
        invocations.push(invocation);
        return [merged('split')];
      },
    });
    expect(invocations).toEqual([{ relaunch: true }]);
  });

  test('분해 승격 심을 생략하면 기존 재실행과 decision 관측이 유지된다', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    let reruns = 0;
    await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 1 },
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async () => {
        reruns += 1;
        return [merged('split')];
      },
    });
    expect(reruns).toBe(1);
    expect(events.find(({ event }) => event === 'decision')!.data).toMatchObject({
      decomposePromotionAttempted: false,
      decomposePromotionReason: 'shim-omitted',
    });
  });

  test('분해 판정이 있으면 승격 심을 부르고 기존 stop 사유를 늘리지 않는다', async () => {
    const calls: Array<{ decomposable: string[]; previous: string[] }> = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const results = await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 1 },
      promoteDecomposition: ({ decision, previous }) => {
        calls.push({ decomposable: decision.decomposable, previous: previous.map(({ taskId }) => taskId) });
        return { reason: 'promotion-deferred-for-test' };
      },
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async () => [merged('split')],
    });
    expect(calls).toEqual([{ decomposable: ['split'], previous: ['split'] }]);
    expect(results).toHaveLength(1);
    expect(events.find(({ event }) => event === 'decision')!.data).toMatchObject({
      decomposePromotionAttempted: true,
      decomposePromotionReason: 'promotion-deferred-for-test',
    });
  });

  test('⭐ 승격 심이 «세는 값»을 내면 원장에 «구조화 필드»로 실린다 — 문자열을 파싱하지 않게', async () => {
    // 🩸 계기(2026-09-08): 조각 수·간선 수가 `reason` «문자열 안»에만 있어,
    //   두 트랙이 조각 실행을 진단하며 «각자 정규식»을 지었고 둘 다 n=1 로 끝났다.
    //   ⇒ 「문자열 안의 수」는 세는 사람마다 «다른 자»를 만든다.
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 1 },
      promoteDecomposition: () => ({
        reason: 'dev-piece-execution: 3 piece(s) topologically ordered',
        pieceCount: 3, dependsOnEdges: 2, hotPathEdges: 1,
      }),
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async () => [merged('split')],
    });
    expect(events.find(({ event }) => event === 'decision')!.data).toMatchObject({
      decomposePromotionAttempted: true,
      decomposePieceCount: 3,
      decomposeDependsOnEdges: 2,
      decomposeHotPathEdges: 1,
    });
  });

  test('⛔ 승격이 «안 됐으면» 그 칸이 «없다» — 0 이 아니다(「안 셌음」과 「0」을 가른다)', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 1 },
      promoteDecomposition: () => ({ reason: 'promotion-deferred-for-test' }),   // 세는 값을 «안 낸다»
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async () => [merged('split')],
    });
    const decision = events.find(({ event }) => event === 'decision')!.data;
    expect(decision).not.toHaveProperty('decomposePieceCount');
    expect(decision).not.toHaveProperty('decomposeDependsOnEdges');
    expect(decision).not.toHaveProperty('decomposeHotPathEdges');
  });

  test('정지 판정의 분해 제안은 승격 심을 호출하지 않고 이유를 관측한다', async () => {
    let promotions = 0;
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await superviseRun({
      initial: [decomposable('split')],
      limits: { maxRounds: 0 },
      promoteDecomposition: () => {
        promotions += 1;
        return { reason: 'must-not-run-after-stop' };
      },
      observe: (event, data) => { events.push({ event, data }); },
      rerun: async (previous) => previous,
    });
    expect(promotions).toBe(0);
    expect(events.find(({ event }) => event === 'decision')!.data).toMatchObject({
      action: 'stop',
      stopReason: 'max-rounds',
      decomposePromotionAttempted: false,
      decomposePromotionReason: 'decision-stopped',
    });
  });

  test('⛔ 눈을 «안 달면» «판정»이 안 바뀐다 — ⚠️ 「바이트 동일」이 아니라 「결정 동일」이다', async () => {
    // ⚠️ 이 창의 앞선 주장(*"바이트 동일"*)은 «틀렸다»(리뷰 #10556):
    //   새 필드 둘이 «항상» 실리므로 객체는 달라진다. 지킬 수 있는 계약은 그것이 아니라
    //   ***「무엇을 할지(action)·왜 멈추는지(stopReason)·무엇이 걸렸는지(classifications)가 안 바뀐다」***이다.
    const landed = { taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never;
    const decisions: unknown[] = [];
    await superviseRun({
      initial: [landed],
      limits: { maxRounds: 1 },
      onDecision: (d) => { decisions.push(d); },
      rerun: async (prev) => prev,
    });
    const d = decisions[0] as unknown as { action: string; stopReason?: string; classifications: unknown[]; deliverableObservation: string };
    const reference = decideNextRun({ results: [landed] });
    expect({ action: d.action, stopReason: d.stopReason, classifications: d.classifications })
      .toEqual({ action: reference.action, stopReason: reference.stopReason, classifications: reference.classifications });
    expect(d.deliverableObservation).toBe('not-attempted');
  });
});

describe('단일 경로 «실물 흐름» — 골 선언 → 타깃 → 눈 → 판정 → 수리 조각', () => {
  // ⛔ 리뷰 #10556 should-fix: 이 창이 «손으로 돌려» 본 흐름이 시험으로 재현되지 않았다.
  //   ⇒ 손으로 돌린 것은 「그때 됐다」이고, 시험은 「앞으로도 된다」다. 둘은 다른 값이다.
  //   ⚠️ 여기서 심으로 대신하는 것은 «브라우저 하나»뿐이다 — 그 위 층은 전부 진짜다.

  test('⭐⭐ dev --file 이 싣는 «골 문서 전문»에서 켜기 선언을 읽어 수리 조각까지 간다', async () => {
    const { buildDeliverableTargets } = await import('./deliverable-target-wiring.js');
    // `dev --file <골>` 이 feature 로 싣는 그 모양 — 문서 «전문»이다(dev-pipeline `feature: text`).
    const goalDocument = [
      '# 골', '', '## 산출물을 어떻게 켜나', '',
      '- Entrypoint: apps/demo/server.ts',
      '- Port: 31415',
      '- Environment: DEMO_TOKEN', '',
    ].join('\n');

    // ① 선언 → 타깃 (단일 경로가 self-implement-cli 에서 하는 것과 «같은 호출»)
    const wiring = buildDeliverableTargets(goalDocument, ['single'], 'all', '127.0.0.1');
    expect(wiring.wired).toBe(true);
    if (!wiring.wired) return;
    expect(wiring.targets).toEqual([{ taskId: 'single', target: 'http://127.0.0.1:31415/' }]);

    // ②~④ 눈 → 판정 → 조치
    const askedFor: string[] = [];
    const decisions: Array<{ action: string; deliverableObservation: string; classifications: Array<{ kind: string; errorCode?: string }> }> = [];
    await superviseRun({
      initial: [{ taskId: 'single', feature: goalDocument, status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      observeDeliverables: async () => {
        for (const t of wiring.targets) askedFor.push(t.target);
        return {
          deployFindings: new Map(wiring.targets.map((t) => [
            t.taskId,
            { target: t.target, findings: [{ kind: 'empty-body', certainty: 'confirmed' } as never] },
          ])),
          unmeasured: [],
        };
      },
      onDecision: (d) => { decisions.push(d as never); },
      rerun: async (prev) => prev,
    });

    expect(askedFor).toContain('http://127.0.0.1:31415/');       // 눈이 «그 URL 을» 봤다
    const first = decisions[0]!;
    expect(first.deliverableObservation).toBe('observed');        // 「봤다」가 값으로 남는다
    expect(first.classifications.map((c) => c.kind)).toContain('deliverable-broken');
    expect(first.action).toBe('add-repair-task');                 // 수리 조각이 붙는다
    // 🔑 지문이 «포트를 담는다» — 다른 앱과 안 섞인다(#10556 의 둘째 결함).
    expect(first.classifications[0]!.errorCode).toBe('web|empty-body|http://127.0.0.1:31415/');
  });

  test('⛔ 켜기 선언이 «없는» 골은 눈을 안 단다 — 빈 관측으로 「결함 0」을 만들지 않는다', async () => {
    const { buildDeliverableTargets } = await import('./deliverable-target-wiring.js');
    const w = buildDeliverableTargets('# 골\n\n본문뿐이다.\n', ['single'], 'all', '127.0.0.1');
    expect(w.wired).toBe(false);

    // 단일 경로는 이때 심을 «안 준다» ⇒ 판정은 'not-attempted' 여야 한다.
    const decisions: Array<{ deliverableObservation: string }> = [];
    await superviseRun({
      initial: [{ taskId: 'single', feature: 'f', status: 'done', stage: 'merged', merged: true } as never],
      limits: { maxRounds: 1 },
      onDecision: (d) => { decisions.push(d as never); },
      rerun: async (prev) => prev,
    });
    expect(decisions[0]!.deliverableObservation).toBe('not-attempted');
  });
});

describe('merge conflict relaunch', () => {
  const header = '참고 가지: self-impl/big — 앞 런 구현. 최신 main 위에서 같은 의도를 다시 구현하되 이 가지의 diff 를 참고';
  const stageConflict = (id: string) => ({ taskId: id, feature: `goal ${id}`, status: 'failed', stage: 'merge-conflict', mergeReason: 'main-sync-conflict-unresolved' }) as never;
  const harvestableConflict = (id = 'big', feature = 'goal big') => ({
    taskId: id, feature, status: 'failed', stage: 'merge-conflict', branch: 'self-impl/big', harvestable: true,
    mergeReason: 'main-sync-conflict-unresolved',
    goalPlanRevision: { status: 'read', attempted: 0, applied: 0, failureReasons: [] },
  }) as unknown as SupervisorJobResult;
  const quiet = { taskAgentShadow: false as const, sweepPendingMerges: async () => ({ pending: 0, merged: 0 }) };

  test('stage merge-conflict 첫 번은 relaunch-on-main · 슈퍼바이저 action relaunch', () => {
    const decision = decideNextRun({ results: [stageConflict('a')] });
    expect(decision).toMatchObject({ action: 'relaunch', relaunchOnMain: ['a'], needsHuman: [] });
    expect(decision.classifications).toEqual([expect.objectContaining({ kind: 'main-sync-blocked', action: 'relaunch-on-main' })]);
    expect(decision.relaunchGoals).toBeUndefined();
  });

  test('harvestable merge-conflict 첫 번도 수확 대기로 멈추지 않고 재발사하며 골 머리에 보존 가지를 적는다', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const decision = decideNextRun({ results: [harvestableConflict()] });
      expect(decision).toMatchObject({ action: 'relaunch', relaunchOnMain: ['big'] });
      expect(decision.stopReason).toBeUndefined();
      expect(decision.relaunchGoals?.big).toBe(`${header}\ngoal big`);
      expect(log).toHaveBeenCalledWith('self-dev.supervisor', 'merge-conflict-relaunch', { taskId: 'big', branch: 'self-impl/big', attempt: 1 });
    } finally { log.mockRestore(); }
  });

  test('수확 가능 결과의 골 개정 관측이 없으면 같은 골 main 재발사를 막고 PR 수확을 기다린다', () => {
    const missingObservation = decideNextRun({ results: [{ ...harvestableConflict(), goalPlanRevision: undefined }] });
    expect(missingObservation).toMatchObject({ action: 'stop', stopReason: 'harvestable-awaiting-human', relaunchOnMain: [] });
    expect(missingObservation.why).toContain('골 개정 관측 미확인 — 같은 골 재발사 보류');

    const observed = decideNextRun({ results: [{ ...harvestableConflict(),
      goalPlanRevision: { status: 'read', attempted: 0, applied: 0, failureReasons: [] } }] as never[] });
    expect(observed).toMatchObject({ action: 'relaunch', relaunchOnMain: ['big'] });

    const mixed = decideNextRun({ results: [harvestableConflict('observed'),
      { ...harvestableConflict('unobserved'), goalPlanRevision: undefined }] as never[] });
    expect(mixed).toMatchObject({ action: 'relaunch', relaunchOnMain: ['observed'], needsHuman: ['unobserved'] });
    expect(mixed.why).toContain('골 개정 관측 미확인 — 같은 골 재발사 보류(unobserved)');
  });

  test('수확 가능 결과의 원장 read-failed 도 같은 골 main 재발사를 막는다', () => {
    const decision = decideNextRun({ results: [{ ...harvestableConflict('read-failed'), goalPlanRevision: {
      status: 'read-failed', reason: 'unreadable-files', scannedFiles: 2, unreadableFiles: 1, ledgerDirectory: '/tmp/ledger',
    } }] as never[] });
    expect(decision).toMatchObject({ action: 'stop', stopReason: 'harvestable-awaiting-human',
      relaunchOnMain: [], needsHuman: ['read-failed'] });
    expect(decision.why).toContain('골 개정 관측 미확인 — 같은 골 재발사 보류(read-failed)');
  });

  test('같은 조각 두 번째 main-sync-blocked 는 지금처럼 needs-human / harvestable-awaiting-human', () => {
    const first = decideNextRun({ results: [harvestableConflict()] });
    const history = appendRound([], [harvestableConflict()], undefined, first);
    expect(history[0]).toMatchObject({ mainSyncRelaunchTaskIds: ['big'], mainSyncRelaunchFeatures: ['goal big', `${header}\ngoal big`] });
    // 재발사가 새 taskId 와 재발사 골 문면으로 돌아와도 같은 조각이다.
    const again = harvestableConflict('big-2', `${header}\ngoal big`);
    expect(decideNextRun({ results: [again], history })).toMatchObject({ action: 'stop', stopReason: 'harvestable-awaiting-human', relaunchOnMain: [] });

    const stageFirst = decideNextRun({ results: [stageConflict('a')] });
    const stageHistory = appendRound([], [stageConflict('a')], undefined, stageFirst);
    expect(decideNextRun({ results: [stageConflict('a')], history: stageHistory })).toMatchObject({
      action: 'stop', stopReason: 'needs-human', relaunchOnMain: [], needsHuman: ['a'],
    });
  });

  test('다른 단계에서 멈춘 harvestable 은 지금처럼 수확 대기다', () => {
    const timedOut = { taskId: 'late', feature: 'late', status: 'failed', stage: 'timed-out', branch: 'self-impl/late', harvestable: true } as never;
    expect(decideNextRun({ results: [timedOut] })).toMatchObject({ action: 'stop', stopReason: 'harvestable-awaiting-human' });
  });

  test('다른 실패 종류의 판정은 그대로다 — 재시도 후보에 relaunchOnMain 이 섞이지 않는다', () => {
    const decision = decideNextRun({ results: [lockRace('3'), unconverged('0')] });
    expect(decision).toMatchObject({ action: 'relaunch', relaunchOnMain: [], rerunnable: ['3'], reworkable: ['0'] });
    expect(decision.relaunchGoals).toBeUndefined();
  });

  test('superviseRun 은 재발사 골을 rerun 에 넘기고 같은 조각의 두 번째에서 수확 대기로 멈춘다', async () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    const invocations: Array<Record<string, string> | undefined> = [];
    const decisions: string[] = [];
    try {
      const out = await superviseRun({
        initial: [harvestableConflict()],
        ...quiet,
        onDecision: (decision) => { decisions.push(`${decision.action}:${decision.stopReason ?? ''}`); },
        rerun: async (_previous, invocation) => {
          invocations.push(invocation.repairGoals);
          return [harvestableConflict('big-2', invocation.repairGoals!.big!)];
        },
      });
      expect(invocations).toEqual([{ big: `${header}\ngoal big` }]);
      expect(decisions).toEqual(['relaunch:', 'stop:harvestable-awaiting-human']);
      expect(out.map((result) => result.taskId)).toEqual(['big-2']);
    } finally { log.mockRestore(); }
  });
});

describe('AUT-NO-PROGRESS-RETRY-LOOP — PR 없이 2라운드 연속 실패면 세 번째 Pod 를 띄우지 않는다', () => {
  // 부검 run-1166bcd1 · run-1bde4815 · run-427bd632 · run-46a02f42 — 세 번째 Pod 가 BackoffLimitExceeded container=Error/2.
  const podFailed = (id: string, message: string, extra: Record<string, unknown> = {}) => ({
    taskId: id, feature: id, status: 'failed', stage: 'gate-failed',
    error: { code: 'SELF_IMPL_FAILED', message }, ...extra,
  }) as never;
  const msgA0 = 'pod job failed: BackoffLimitExceeded container=Error/2 (round 0, a)';
  const msgB0 = 'pod job failed: BackoffLimitExceeded container=Error/2 (round 0, b)';
  const msgA1 = 'pod job failed: BackoffLimitExceeded container=Error/2 (round 1, a)';
  const msgB1 = `pod job failed: BackoffLimitExceeded container=Error/2 (round 1, b) ${'x'.repeat(400)}`;

  test('① 라운드 0·1 모두 같은 후보가 failed ⊕ PR 없음이면 history 1 에서 stop·no-progress · why 에 자식 종료 사유', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const history = appendRound([], [podFailed('a', msgA0), podFailed('b', msgB0)]);
      expect(history).toHaveLength(1);
      expect(history[0]!.noPrTaskIds).toEqual(['a', 'b']);
      const d = decideNextRun({ results: [podFailed('a', msgA1), podFailed('b', msgB1)], history });
      expect(d.action).toBe('stop');
      expect(d.stopReason).toBe('no-progress');
      expect(d.why).toContain('PR 없이 2라운드 연속 실패 — 같은 골 재시도 대신 골·불변식 개정 또는 hold');
      expect(d.why).toContain(msgA1);
      expect(d.why).toContain(msgB1.slice(0, 200));
      expect(d.why).not.toContain(msgB1.slice(0, 201));
      expect(log).toHaveBeenCalledWith('self-dev.supervisor', 'no-pr-streak-stop', {
        taskIds: ['a', 'b'], featureKeys: ['a', 'b'], pairedBy: ['feature-key'], round: 1, errors: [msgA1, msgB1.slice(0, 200)],
      });
    } finally { log.mockRestore(); }
  });

  test('① superviseRun — 두 번째 라운드에서 서므로 재발사(Pod)는 한 번뿐이다', async () => {
    let reruns = 0;
    const decisions: string[] = [];
    await superviseRun({
      initial: [podFailed('a', msgA0)],
      rerun: async () => { reruns++; return [podFailed('a', msgA1)]; },
      onDecision: (decision) => decisions.push(`${decision.action}:${decision.stopReason ?? ''}`),
      taskAgentShadow: false,
    });
    expect(reruns).toBe(1);
    expect(decisions).toEqual(['relaunch:', 'stop:no-progress']);
  });

  test('② 라운드 1 에서 그 후보가 PR 을 가지거나 리뷰 추이가 improving 이면 기존대로 relaunch', () => {
    const history = appendRound([], [podFailed('a', msgA0)]);
    expect(decideNextRun({ results: [podFailed('a', msgA1, { prNumber: 4242 })], history }).action).toBe('relaunch');
    const improving = decideNextRun({ results: [podFailed('a', msgA1)], history, reviewMustFixTrend: 'improving' });
    expect(improving.action).toBe('relaunch');
    expect(improving.stopReason).toBeUndefined();
    // 후보 «전부»가 직전에도 PR 없이 실패했어야 선다 — 새 후보가 섞이면 서지 않는다.
    expect(decideNextRun({ results: [podFailed('a', msgA1), podFailed('fresh', msgB1)], history }).action).toBe('relaunch');
  });

  test('③ noPrTaskIds 칸이 없는 옛 이력이면 가드가 서지 않는다(«안 쟀다»)', () => {
    const legacy: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1 }];
    const d = decideNextRun({ results: [podFailed('a', msgA1)], history: legacy });
    expect(d.action).toBe('relaunch');
    expect(d.stopReason).toBeUndefined();
  });

  test('④ 호출자가 stallRounds 를 기본보다 늘렸으면 가드가 서지 않는다(0.2.24 컷 회귀 · orchestrate-cli 라운드 상한)', () => {
    const history = appendRound([], [podFailed('a', msgA0)]);
    const relaxed = decideNextRun({ results: [podFailed('a', msgA1)], history, limits: { maxRounds: 9, stallRounds: 99 } });
    expect(relaxed.action).toBe('relaunch');
    expect(relaxed.stopReason).toBeUndefined();
    const standard = decideNextRun({ results: [podFailed('a', msgA1)], history, limits: { maxRounds: 9, stallRounds: 2 } });
    expect(standard.action).toBe('stop');
    expect(standard.stopReason).toBe('no-progress');
  });

  // NO-PR-STREAK-FEATURE-KEY — rework 가 라운드마다 taskId 를 새로 만든다(run-27b03878: task:1ded008a8aeb → task:f54a6e6fca25
  //   → task:fade5a6931a4 · feature 문면 같음). 짝은 taskId 가 아니라 «같은 조각»(정규화 feature)으로 맞춘다.
  const feature = 'Fix the supervisor no-PR streak guard.';
  test('⑤ 라운드마다 taskId 가 바뀌어도 feature 가 같은 PR 없음 두 라운드면 stop·no-progress ⊕ 관측 no-pr-streak-stop', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const history = appendRound([], [podFailed('task:1ded008a8aeb', msgA0, { feature })]);
      expect(history[0]!.noPrTaskIds).toEqual(['task:1ded008a8aeb']);
      expect(history[0]!.noPrFeatureKeys).toEqual(['fix the supervisor no-pr streak guard']);
      // 공백·대소문자·끝 구두점만 다른 같은 문면도 같은 조각이다.
      const d = decideNextRun({
        results: [podFailed('task:f54a6e6fca25', msgA1, { feature: '  fix the  Supervisor no-PR streak guard ' })], history,
      });
      expect(d.action).toBe('stop');
      expect(d.stopReason).toBe('no-progress');
      expect(d.why).toContain('PR 없이 2라운드 연속 실패');
      expect(log).toHaveBeenCalledWith('self-dev.supervisor', 'no-pr-streak-stop', {
        taskIds: ['task:f54a6e6fca25'], featureKeys: ['fix the supervisor no-pr streak guard'], pairedBy: ['feature-key'],
        round: 1, errors: [msgA1],
      });
    } finally { log.mockRestore(); }
  });

  test('⑤ superviseRun — rework 가 taskId 를 새로 만들어도 재발사(Pod)는 한 번뿐이다', async () => {
    let reruns = 0;
    const decisions: string[] = [];
    await superviseRun({
      initial: [podFailed('task:1ded008a8aeb', msgA0, { feature })],
      rerun: async () => { reruns++; return [podFailed(`task:rework-${reruns}`, msgA1, { feature })]; },
      onDecision: (decision) => decisions.push(`${decision.action}:${decision.stopReason ?? ''}`),
      taskAgentShadow: false,
    });
    expect(reruns).toBe(1);
    expect(decisions).toEqual(['relaunch:', 'stop:no-progress']);
  });

  test('⑥ 음성 — taskId 가 바뀌고 feature 도 다르면 가드가 서지 않는다', () => {
    const history = appendRound([], [podFailed('task:1ded008a8aeb', msgA0, { feature })]);
    const d = decideNextRun({ results: [podFailed('task:f54a6e6fca25', msgA1, { feature: 'Add a different piece' })], history });
    expect(d.action).toBe('relaunch');
    expect(d.stopReason).toBeUndefined();
  });

  test('⑦ 키를 안 잰 옛 원장(noPrTaskIds 만)은 지금처럼 taskId 로 짝을 맞춘다', () => {
    const legacy: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, noPrTaskIds: ['task:1ded008a8aeb'] }];
    expect(decideNextRun({ results: [podFailed('task:f54a6e6fca25', msgA1, { feature })], history: legacy }).action).toBe('relaunch');
    const same = decideNextRun({ results: [podFailed('task:1ded008a8aeb', msgA1, { feature })], history: legacy });
    expect(same.action).toBe('stop');
    expect(same.stopReason).toBe('no-progress');
  });

  test('noPrStreakKey — 공백·대소문자·끝 구두점만 정리하고 feature 가 없으면 빈 키', () => {
    expect(noPrStreakKey('  Fix   It. ')).toBe('fix it');
    expect(noPrStreakKey('Fix it?!…')).toBe('fix it');
    expect(noPrStreakKey('fix it · v2')).toBe('fix it · v2');
    expect(noPrStreakKey(undefined)).toBe('');
  });
});

describe('REVIEW-MUSTFIX-CLASSIFY — 슈퍼바이저는 추이 대신 회차 분류를 먼저 본다', () => {
  // 진동 재수리 후보가 되는 실패 조각 — 리뷰 must-fix 관측을 실은다.
  const oscillatingFailed = (id: string, mustFix: string[]) => ({
    taskId: id, feature: id, status: 'failed' as const, stage: 'error',
    error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
    prNumber: 4242,
    rework: { trend: 'oscillating' as const, signature: `sig-${id}`, rounds: 2 },
    ...(mustFix.length > 0 ? { reviewMustFix: mustFix } : {}),
  }) as never;

  test('appendRound — 회차 원장에 must-fix 관측을 실어 다음 회차 짝으로 쓴다(관측 없으면 칸도 없다)', () => {
    const h = appendRound([], [oscillatingFailed('a', ['지적 하나'])]);
    expect(h[0]!.mustFix).toEqual({ items: [{ text: '지적 하나', taskId: 'a' }] });
    // 옛 원장 형식 보존 — 관측이 없으면 필드가 안 생긴다.
    expect(appendRound([], [lockRace('b')])[0]!.mustFix).toBeUndefined();
  });

  test('① new-defect — 새 지적은 그대로 수렴 간다(진동 수리 유지, 분류가 결정에 실린다)', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, mustFix: { items: [{ text: '옛 지적' }] } }];
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['새 지적'])],
      history,
      repairGoalExecution: true,
    });
    expect(d.mustFix).toMatchObject({ class: 'new-defect' });
    expect(d.action).toBe('add-repair-task');
  });

  test('② post-land-evidence — 같은 런 재수리 0 · «그림자 착지 → 관측 → live» 쪼개기 결정 1', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, mustFix: { items: [{ text: '다른 지적' }] } }];
    // 대조 — 텍스트에서 착지 뒤 증거가 유도되지 않으면 ① new-defect 로 지금처럼 진동 수리를 붙인다.
    const withoutEvidence = decideNextRun({
      results: [oscillatingFailed('osc', ['live 가 아니라 그림자 호출만 봤다'])],
      history, repairGoalExecution: true,
    });
    expect(withoutEvidence.action).toBe('add-repair-task');
    expect(withoutEvidence.mustFix).toMatchObject({ class: 'new-defect' });
    // ② 분류가 추이보다 먼저 — 실 reviewMustFix 텍스트('live 호출자' 유도)에서
    // 같은 런 재수리 0(add-repair-task 아님), 쪼개기 결정 1.
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['live 호출자를 못 봤다'])],
      history, repairGoalExecution: true,
    });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('review-oscillating');
    expect(d.oscillation?.repairGoals ?? {}).toEqual({});
    expect(d.mustFix).toMatchObject({ class: 'post-land-evidence', split: 'shadow-land → observe → live' });
    expect(d.why).toContain('착지');
  });

  test('③ recurring — 이 조각에선 관측만: 결정에 교차 리뷰 제안이 실리고 동작은 기존 규칙 그대로(수리한 조각은 사람 결정)', () => {
    // 앞 회차에 이 조각의 진동 수리가 붙었고(«수리 뒤»), 그 회차 지적이 원장에 조각 단위로 실렸다.
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, oscillationRepairTaskIds: ['osc'],
      mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'osc' }] } }];
    // cur 관측은 결과의 reviewMustFix 에서 유도된다 — 공백·대소문자만 달라도 같은 지적이다.
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['  게이트을   고쳐라 '])],
      history,
      repairGoalExecution: true,
    });
    expect(d.mustFix).toMatchObject({ class: 'recurring', crossReview: true });
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('review-oscillating');
    // ③ 은 보류 사유를 안 낸다 — 정지는 «이미 수리한 조각» 기존 규칙이다(③ 동작은 후속 칸).
    expect(d.why).not.toContain('교차 리뷰');
  });

  test('수리 없이 같은 지적만 반복되면 ③ 이 아니다 — «수리 뒤»가 아니면 짝이 없다(첫 진동 수리 유지)', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'osc' }] } }];
    const d = decideNextRun({ results: [oscillatingFailed('osc', ['게이트을 고쳐라'])], history, repairGoalExecution: true });
    expect(d.mustFix).toMatchObject({ class: 'new-defect' });
    expect(d.action).toBe('add-repair-task');
  });

  test('분류는 조각마다 — 한 조각의 ③ recurring 이 다른 조각의 첫 진동 수리를 끊지 않는다', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 2, oscillationRepairTaskIds: ['osc'],
      mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'osc' }] } }];
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['게이트을 고쳐라']), oscillatingFailed('other', ['게이트을 고쳐라'])],
      history, repairGoalExecution: true,
    });
    expect(d.action).toBe('add-repair-task');
    expect(d.oscillation).toMatchObject({ taskIds: ['other'], heldTaskIds: ['osc'] });
    expect(d.mustFix).toMatchObject({ class: 'recurring', crossReview: true });
  });

  test('② 로 보류한 조각은 ① 조각의 수리 회차에 다시 타지 않는다 — 재실행 목록에서 빠지고 사람 결정으로 간다', () => {
    const d = decideNextRun({
      results: [oscillatingFailed('evid', ['live 호출자를 못 봤다']), oscillatingFailed('real', ['null 검사를 고쳐라'])],
      history: [{ round: 0, landed: 0, actionable: 2 }], repairGoalExecution: true,
    });
    expect(d.action).toBe('add-repair-task');
    expect(d.oscillation).toMatchObject({ taskIds: ['real'], heldTaskIds: ['evid'] });
    expect(Object.keys(d.oscillation?.repairGoals ?? {})).toEqual(['real']);
    for (const list of [d.rerunnable, d.reworkable, d.decomposable, d.repairable]) expect(list).not.toContain('evid');
    expect(d.needsHuman).toContain('evid');
    expect(d.mustFixByTask?.evid).toMatchObject({ class: 'post-land-evidence', split: 'shadow-land → observe → live' });
    expect(d.mustFixByTask?.real).toMatchObject({ class: 'new-defect' });
    expect(d.why).toContain('착지');
  });

  test('구현 부재 지적(«live 호출자가 없다. 추가하라»)은 ② 가 아니다 — 같은 런 첫 수리를 그대로 붙인다', () => {
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['live 호출자가 없다. 호출 경로를 추가하라'])],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.mustFix).toMatchObject({ class: 'new-defect' });
    expect(d.action).toBe('add-repair-task');
    expect(Object.keys(d.oscillation?.repairGoals ?? {})).toEqual(['osc']);
  });

  test('superviseRun — ② 로 보류한 조각은 실제 rerun 인자에 안 실리고 ① 조각만 수리 골과 함께 간다', async () => {
    const received: string[][] = [];
    const goals: string[][] = [];
    await superviseRun({
      initial: [oscillatingFailed('evid', ['live 호출자를 못 봤다']), oscillatingFailed('real', ['null 검사를 고쳐라'])],
      repairGoalExecution: true, taskAgentShadow: false, sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
      limits: { stallRounds: 4 },
      rerun: async (previous, invocation) => {
        received.push(previous.map((job) => job.taskId));
        goals.push(Object.keys(invocation.repairGoals ?? {}));
        return [];
      },
    });
    expect(received[0]).toEqual(['real']);
    expect(goals[0]).toEqual(['real']);
  });

  test('혼합 회차(② ⊕ ③)는 조각별 분류를 둘 다 남긴다 — ② 쪼개기 결정 ⊕ ③ 교차 리뷰 제안(관측)', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 2, oscillationRepairTaskIds: ['rec'],
      mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'rec' }] } }];
    const d = decideNextRun({
      results: [oscillatingFailed('rec', ['게이트을 고쳐라']), oscillatingFailed('evid', ['live 호출자를 못 봤다'])],
      history, repairGoalExecution: true,
    });
    expect(d.action).toBe('stop');
    expect(d.mustFixByTask?.rec).toMatchObject({ class: 'recurring', crossReview: true });
    expect(d.mustFixByTask?.evid).toMatchObject({ class: 'post-land-evidence', split: 'shadow-land → observe → live' });
    expect(d.mustFix).toMatchObject({ class: 'post-land-evidence' });
    expect(d.why).toContain('착지');
  });

  test('③ 수리 계보 — 수리 조각(oscillationRepairOf)에서 원조각 지적이 재발하면 짝이 맞고, 무관한 조각과는 안 맞는다', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1, oscillationRepairTaskIds: ['a'],
      mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'a' }] } }];
    const piece = { ...(oscillatingFailed('b', ['게이트을 고쳐라']) as object), oscillationRepairOf: 'a' } as never;
    const lineage = decideNextRun({ results: [piece], history, repairGoalExecution: true });
    expect(lineage.mustFixByTask?.b).toMatchObject({ class: 'recurring', crossReview: true });
    // 계보 없는 무관한 조각 — 같은 문면이어도 첫 지적(①)이다.
    const unrelated = decideNextRun({ results: [oscillatingFailed('c', ['게이트을 고쳐라'])], history, repairGoalExecution: true });
    expect(unrelated.mustFixByTask?.c).toMatchObject({ class: 'new-defect' });
    expect(unrelated.action).toBe('add-repair-task');
  });

  test('③ «수리 뒤»는 직전 관측 이후의 수리만 — 예전에 수리됐어도 직전 회차에 수리가 없으면 남은 지적은 ③ 이 아니다', () => {
    const history: SupervisorRound[] = [
      // 조각 수가 줄고 있다(제자리 정지에 안 걸린다) — 진동 분기의 분류만 본다.
      { round: 0, landed: 0, actionable: 3, oscillationRepairTaskIds: ['osc'], mustFix: { items: [{ text: '옛 지적 A', taskId: 'osc' }] } },
      { round: 1, landed: 0, actionable: 2, mustFix: { items: [{ text: '새 지적 B', taskId: 'osc' }] } },
    ];
    const d = decideNextRun({ results: [oscillatingFailed('osc', ['새 지적 B'])], history, repairGoalExecution: true });
    expect(d.mustFixByTask?.osc).toMatchObject({ class: 'new-defect' });
    // 예전 수리 이력이 있으니 진동 수리는 지금처럼 사람 결정으로 보류된다(분류가 아니라 기존 규칙).
    expect(d.action).toBe('stop');
    expect(d.stopReason).toBe('review-oscillating');
  });

  // 범위 축 — 10-17 사례 재구성. 조각 결과에 PR 변경 파일 ⊕ 리뷰 라운드가 실린다.
  const scoped = (id: string, mustFix: string[], extra: Record<string, unknown> = {}) => ({
    ...(oscillatingFailed(id, mustFix) as object),
    prNumber: 28819,
    changedFiles: ['src/harness/detach.ts', 'src/harness/fake-llm.ts'],
    ...extra,
  }) as never;

  test('review citation paths use the exact child review head and unreadable checks ask the owner', () => {
    const repo = mkdtempSync(join(tmpdir(), 'supervisor-review-head-path-'));
    const git = (args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr || 'git command failed');
      return (result.stdout ?? '').trim();
    };
    try {
      git(['init', '-q']);
      git(['config', 'user.name', 'Review Path Test']);
      git(['config', 'user.email', 'review-path-test@example.invalid']);
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'src/old.ts'), 'export const old = true;\n');
      git(['add', '.']);
      git(['commit', '-qm', 'reviewed path exists']);
      const reviewedHead = git(['rev-parse', 'HEAD']);
      rmSync(join(repo, 'src/old.ts'));
      writeFileSync(join(repo, 'src/new.ts'), 'export const current = true;\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'path removed after review']);
      const currentHead = git(['rev-parse', 'HEAD']);
      const judge = (head: string, worktreePath = repo, finding = 'Fix `src/old.ts`') => {
        const decision = decideNextRun({
          results: [scoped('osc', [finding], { worktreePath,
            selfReview: { verdict: 'fail', head, mustFixCount: 1 },
            changedFiles: ['src/old.ts'], targetPaths: ['src/old.ts'] })],
          history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
        });
        return decision.mustFixScope?.byTask.osc?.[0];
      };
      // The checked out child tree no longer has this path, but the exact commit actually reviewed does.
      expect(judge(reviewedHead)).toMatchObject({ scope: 'in-scope' });
      const missingAtReviewedHead = judge(currentHead, repo, 'Fix `src/old.ts` and `src/new.ts`');
      expect(missingAtReviewedHead).toMatchObject({ scope: 'ask-owner' });
      expect(missingAtReviewedHead?.reason).toContain('does not contain cited path(s): src/old.ts');
      const unreadable = judge('not-a-head', repo, 'Fix `src/old.ts` and `src/new.ts`');
      expect(unreadable).toMatchObject({ scope: 'ask-owner' });
      expect(unreadable?.reason).toContain('cannot verify cited path(s)');
      expect(unreadable?.reason).toContain('src/old.ts, src/new.ts');
      const noCitation = judge(reviewedHead, repo, 'Handle this safely');
      expect(noCitation).toMatchObject({ scope: 'ask-owner', signals: ['no-signal'] });
      expect(noCitation?.reason).not.toContain('cited path');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('범위 축 (나) split — 전부 split 이면 같은 런 재수리 0 · 결정에 «중간 착지 ⊕ 연결 골» 제안 · 관측 한 줄', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const d = decideNextRun({
        results: [scoped('osc', ['detached descendant 검출이 없다 — src/pty/process-tree.ts 와 #28751 이 먼저'])],
        history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
      });
      expect(d.action).toBe('stop');
      expect(d.oscillation?.repairGoals ?? {}).toEqual({});
      expect(d.mustFixScope?.byTask.osc?.[0]).toMatchObject({ scope: 'split' });
      const split = d.mustFixScope?.split?.[0];
      expect(split).toMatchObject({ taskId: 'osc', action: '중간 착지 ⊕ 연결 골' });
      expect(split?.proposals[0]?.intentScopeBoundary).toContain('미완이 아니라 이 PR 의 결정');
      expect(split?.proposals[0]?.linkGoal.targetPaths).toEqual(['src/pty/process-tree.ts']);
      expect(split?.proposals[0]?.linkGoal.verdictLine).toContain('bun test src/pty/process-tree.test.ts');
      expect(d.why).toContain('연결 골');
      const scopeLogs = log.mock.calls.filter((call) => call[0] === 'self-dev.supervisor' && call[1] === 'mustfix-scope');
      expect(scopeLogs).toHaveLength(1);
      expect(scopeLogs[0]![2]).toMatchObject({ taskId: 'osc', class: 'new-defect', scope: 'split', action: 'split-link-goal' });
      expect((scopeLogs[0]![2] as { signals: string[] }).signals).toEqual(expect.arrayContaining(['path-outside', 'other-pr']));
    } finally { log.mockRestore(); }
  });

  test('범위 축 혼합 — (가) 줄만 수리 골에 남고 (나) 줄은 빠져 연결 골 제안으로 간다(#28819 · #28827 재구성)', () => {
    const d = decideNextRun({
      results: [scoped('osc', [
        'detach.ts: Windows 정상 종료를 실패로 처리한다',
        'fake LLM env 계약이 src/harness/fake-llm.ts 에서 깨진다',
        'detached descendant 검출 — src/pty/process-tree.ts 가 먼저',
      ])],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.action).toBe('add-repair-task');
    const goal = d.oscillation?.repairGoals?.osc ?? '';
    expect(goal).toContain('Windows 정상 종료');
    expect(goal).toContain('fake LLM env 계약');
    expect(goal).not.toContain('detached descendant');
    expect(d.mustFixScope?.byTask.osc?.map((j) => j.scope)).toEqual(['in-scope', 'in-scope', 'split']);
    expect(d.mustFixScope?.split?.[0]?.proposals).toHaveLength(1);
  });

  test('범위 축 — r≥3 에 앞 라운드에 없던 축(«child runId attestation»)은 split', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 1,
      mustFix: { items: [{ text: 'fake LLM env 계약이 src/harness/fake-llm.ts 에서 깨진다', taskId: 'osc' }] } }];
    const d = decideNextRun({
      results: [scoped('osc', ['Child runId attestation is missing for spawned workers'], {
        prNumber: 28827, rework: { trend: 'oscillating', signature: 'sig-osc', rounds: 4 } })],
      history, repairGoalExecution: true,
    });
    expect(d.mustFixScope?.byTask.osc?.[0]).toMatchObject({ scope: 'split' });
    expect(d.mustFixScope?.byTask.osc?.[0]?.signals).toContain('new-axis');
    expect(d.action).toBe('stop');
  });

  test('범위 축 — ③ recurring 줄은 split(같은 런 재수리에서 빠진다)', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 2, oscillationRepairTaskIds: ['osc'],
      mustFix: { items: [{ text: 'src/harness/detach.ts 게이트를 고쳐라', taskId: 'osc' }] } }];
    const piece = scoped('b', ['src/harness/detach.ts 게이트를 고쳐라'], { oscillationRepairOf: 'osc' });
    const d = decideNextRun({ results: [piece], history, repairGoalExecution: true });
    expect(d.mustFixByTask?.b).toMatchObject({ class: 'recurring' });
    expect(d.mustFixScope?.byTask.b?.[0]).toMatchObject({ scope: 'split' });
    expect(d.mustFixScope?.byTask.b?.[0]?.signals).toContain('recurring');
  });

  test('범위 축 (다) ask-owner — 범위 입력이 없으면 HITL 제안만 싣고 수리 동작은 지금 그대로', () => {
    const d = decideNextRun({
      results: [oscillatingFailed('osc', ['null 검사를 고쳐라'])],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.action).toBe('add-repair-task');
    expect(Object.keys(d.oscillation?.repairGoals ?? {})).toEqual(['osc']);
    expect(d.mustFixScope?.byTask.osc?.[0]).toMatchObject({ scope: 'ask-owner' });
    expect(d.mustFixScope?.byTask.osc?.[0]?.signals).toContain('no-scope-input');
    expect(d.mustFixScope?.askOwner?.[0]).toMatchObject({ taskId: 'osc', items: ['null 검사를 고쳐라'] });
    expect(d.mustFixScope?.askOwner?.[0]?.hitl).toContain('칸 주인');
    expect(d.mustFixScope?.split).toBeUndefined();
  });

  test('범위 축 — ② 줄과 (가) 줄이 섞인 조각은 통째로 보류하지 않는다: (가) 는 수리 골, ② 는 split 제안', () => {
    const d = decideNextRun({
      results: [scoped('osc', ['live 호출자를 못 봤다', 'detach.ts: Windows 정상 종료를 실패로 처리한다'])],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.action).toBe('add-repair-task');
    const goal = d.oscillation?.repairGoals?.osc ?? '';
    expect(goal).toContain('Windows 정상 종료');
    expect(goal).not.toContain('live 호출자');
    expect(d.mustFixScope?.byTask.osc?.map((j) => j.scope)).toEqual(['split', 'in-scope']);
    expect(d.mustFixScope?.split?.[0]?.proposals[0]?.text).toBe('live 호출자를 못 봤다');
  });

  test('범위 축 — ② 회차는 범위 입력이 있어도 줄마다 split 제안이 실린다(수리도 split 도 없는 줄 0)', () => {
    const d = decideNextRun({
      results: [scoped('osc', ['live 호출자를 못 봤다'], { changedFiles: ['src/x.ts'], targetPaths: ['src/x.ts'] })],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.mustFix).toMatchObject({ class: 'post-land-evidence' });
    expect(d.action).toBe('stop');
    expect(d.mustFixScope?.split?.[0]?.proposals).toHaveLength(1);
  });

  test('반증 — 보류 사유는 실제로 분류·범위로 보류된 조각에서만(이미 수리해 보류된 ② 조각 사유는 why 에 안 실린다)', () => {
    const history: SupervisorRound[] = [{ round: 0, landed: 0, actionable: 2, oscillationRepairTaskIds: ['evid'] }];
    const d = decideNextRun({
      results: [scoped('evid', ['live 호출자를 못 봤다']), scoped('real', ['detach.ts: Windows 정상 종료를 실패로 처리한다'])],
      history, repairGoalExecution: true,
    });
    expect(d.mustFixByTask?.evid).toMatchObject({ class: 'post-land-evidence' });
    expect(d.action).toBe('add-repair-task');
    expect(d.oscillation?.taskIds).toEqual(['real']);
    expect(d.why).not.toContain('증거는 착지 뒤에만');
  });

  test('범위 축 — 신호가 하나도 없으면(입력은 있음) ask-owner', () => {
    const d = decideNextRun({
      results: [scoped('osc', ['Handle the error better'])],
      history: [{ round: 0, landed: 0, actionable: 1 }], repairGoalExecution: true,
    });
    expect(d.mustFixScope?.byTask.osc?.[0]).toMatchObject({ scope: 'ask-owner', signals: ['no-signal'] });
    expect(d.action).toBe('add-repair-task');
  });

  test('분류 불가(unmeasured)면 결정에 분류가 안 실리고 지금 동작 그대로다', () => {
    const d = decideNextRun({
      results: [oscillatingFailed('osc', [])],
      history: [{ round: 0, landed: 0, actionable: 1 }],
    });
    expect(d.mustFix).toBeUndefined();
    // 순수 판정(repairGoalExecution 미선언)에서의 지금 동작 — 진동 수리 결정 칸만 낸다.
    expect(d.action).toBe('add-repair-task');
    expect(d.stopReason).toBeUndefined();
  });
});

describe('PATTERN-MINE — 생애 기록부 struggled·watch ⊕ 종단 서명', () => {
  test('순수 집계는 struggled·watch 를 종단 서명과 묶어 빈도·생애 수·잃은 시간을 낸다', () => {
    const mined = mineFailurePatterns({
      lives: [
        { lifeId: 'life-a', struggled: 'must-fix 2 가 3라운드 진동', watch: 'MF-bc5634f3 는 X 를 건드리면 재발', lostTimeMs: 8 * 60 * 60 * 1000 },
        { lifeId: 'life-b', struggled: 'must-fix 2 가 3라운드 진동', watch: 'MF-bc5634f3 는 X 를 건드리면 재발', lostTimeMs: 6 * 60 * 60 * 1000 },
        { lifeId: 'life-c', struggled: '게이트 조각 측정 불가', lostTimeMs: 1_000 },
      ],
      signatures: [
        { lifeId: 'life-a', stopReason: 'review-oscillating', oscillationSignature: 'sig-a', classificationKind: 'review-blocked' },
        { lifeId: 'life-b', stopReason: 'review-oscillating', oscillationSignature: 'sig-a', classificationKind: 'review-blocked' },
        { lifeId: 'life-c', stopReason: 'deliverable-unobserved' },
      ],
    });
    expect(mined.lifeCount).toBe(3);
    expect(mined.lostTimeMs).toBe(14 * 60 * 60 * 1000 + 1_000);
    expect(mined.patterns[0]).toMatchObject({
      pattern: 'must-fix 2 가 3라운드 진동 · MF-bc5634f3 는 X 를 건드리면 재발 ⊕ review-oscillating · sig-a · review-blocked',
      frequency: 2,
      lifeCount: 2,
      lostTimeMs: 14 * 60 * 60 * 1000,
    });
    expect(mined.patterns).toHaveLength(2);
    expect(bindPatternMineKey({ lifeId: 'empty' })).toBe('');
    expect(mineFailurePatterns({ lives: [] })).toEqual({ patterns: [], lifeCount: 0, lostTimeMs: 0 });
  });

  test('appendRound 원장과 decideNextRun 종단 서명이 집계 입력으로 묶인다', () => {
    const results = [{
      taskId: 'osc', feature: 'osc', status: 'failed' as const, stage: 'error', durationMs: 3_600_000,
      error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
      prNumber: 4242,
      rework: { trend: 'oscillating' as const, signature: 'sig-osc', rounds: 2 },
      reviewMustFix: ['게이트을 고쳐라'],
    } as never];
    const history = appendRound([], results);
    // PATTERN-MINE LOST-TIME — 회차 0 실행의 시간은 원장에 은행된다(보류 없는 순수 기록이라 전부).
    expect(history[0]!.lostTimeMsByTask).toEqual({ osc: 3_600_000 });
    const decision = decideNextRun({
      results,
      history: [{ round: 0, landed: 0, actionable: 1, oscillationRepairTaskIds: ['osc'],
        mustFix: { items: [{ text: '게이트을 고쳐라', taskId: 'osc' }] } }],
      repairGoalExecution: true,
    });
    expect(decision.stopReason).toBe('review-oscillating');
    // 종단 세대는 «다음» 재실행 결과다(같은 조각 · 다른 소요) — 원장 은행 ⊕ 종단을 합산한다.
    const rerunResults = [{
      taskId: 'osc', feature: 'osc', status: 'failed' as const, stage: 'error', durationMs: 1_800_000,
      error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
      prNumber: 4242,
      rework: { trend: 'oscillating' as const, signature: 'sig-osc', rounds: 2 },
      reviewMustFix: ['게이트을 고쳐라'],
    } as never];
    const lives = patternMineLivesFromRounds(history, rerunResults);
    const signatures = patternMineSignaturesFromDecision(decision);
    const mined = mineFailurePatterns({ lives, signatures });
    expect(lives[0]).toMatchObject({ lifeId: 'osc', lostTimeMs: 3_600_000 + 1_800_000 });
    expect(lives[0]!.struggled).toContain('리뷰 진동 sig-osc');
    expect(lives[0]!.watch).toContain('게이트을 고쳐라');
    expect(signatures[0]).toMatchObject({ lifeId: 'osc', stopReason: 'review-oscillating', oscillationSignature: 'sig-osc' });
    expect(mined.lifeCount).toBe(1);
    expect(mined.lostTimeMs).toBe(3_600_000 + 1_800_000);
    expect(mined.patterns[0]!.frequency).toBe(1);
    expect(mined.patterns[0]!.pattern).toContain('review-oscillating');
  });

  test('앞 회차의 미측정 실패는 뒤 회차 시간을 재도 unknown으로 남는다', () => {
    const first = [{ taskId: 'osc', feature: 'osc', status: 'failed', stage: 'error',
      error: { code: 'SELF_IMPL_FAILED', message: 'timeout' }, prNumber: 4242 } as never];
    const history = appendRound([], first);
    expect(history[0]!.unknownTimeTaskIds).toEqual(['osc']);
    const final = [{ taskId: 'osc', feature: 'osc', status: 'failed', stage: 'error', durationMs: 2_000,
      error: { code: 'SELF_IMPL_FAILED', message: 'timeout' }, prNumber: 4242 } as never];
    const lives = patternMineLivesFromRounds(history, final);
    expect(lives[0]!.lostTimeMs).toBeUndefined();
    expect(mineFailurePatterns({ lives, signatures: [{ lifeId: 'osc', stopReason: 'review-oscillating' }] }).lostTimeMs).toBeNull();
  });

  test('생애 기록 없는 종단 서명은 미측정 시간이지 0ms가 아니다', () => {
    const mined = mineFailurePatterns({ lives: [], signatures: [{ lifeId: 'missing', stopReason: 'review-oscillating' }] });
    expect(mined.lifeCount).toBe(1);
    expect(mined.lostTimeMs).toBeNull();
    expect(mined.patterns[0]!.lostTimeMs).toBeNull();
  });

  test('superviseRun 종단 훅(recordTaskAgentShadowMove / rejudgeTerminalTaskCard)에서 집계를 낸다', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
    const shadow: string[] = [];
    const log = spyOn(debug, 'log').mockImplementation((_category, event, data) => {
      if (event === 'pattern-mine' && data && typeof data === 'object') logs.push({ event, data: data as Record<string, unknown> });
    });
    try {
      await superviseRun({
        initial: [{
          taskId: 'osc', feature: 'osc', status: 'failed', stage: 'error', durationMs: 2_000,
          error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
          prNumber: 4242,
          rework: { trend: 'oscillating', signature: 'sig-osc', rounds: 2 },
          reviewMustFix: ['live 호출자를 못 봤다'],
        } as never],
        repairGoalExecution: true,
        taskAgentShadow: async () => { shadow.push('shadow'); },
        taskAgentRejudge: false,
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        observe: (event, data) => { events.push({ event, data }); },
        rerun: async () => [],
        limits: { stallRounds: 4 },
      });
    } finally { log.mockRestore(); }

    expect(shadow).toEqual(['shadow']);
    const observed = events.find(({ event }) => event === 'pattern-mine');
    expect(observed).toBeDefined();
    expect(observed!.data).toMatchObject({ lifeCount: 1, lostTimeMs: 2_000, frequency: 1, stopReason: 'review-oscillating' });
    expect((observed!.data.patterns as Array<{ pattern: string }>)[0]!.pattern).toContain('review-oscillating');
    expect(logs).toHaveLength(1);
    expect(logs[0]!.data).toMatchObject({ lifeCount: 1, lostTimeMs: 2_000, frequency: 1 });
  });

  test('bindPatternMineKey — 생애 기록부 ⊕ 종단 서명 묶기(서명 없는 생애 · 빈 생애 ⊕ 서명)', () => {
    // 서명 없는 생애는 생애 부분(struggled · watch)이 키 전부다.
    expect(bindPatternMineKey({ lifeId: 'l', struggled: 's', watch: 'w' })).toBe('s · w');
    expect(bindPatternMineKey({ lifeId: 'l', watch: 'w' })).toBe('w');
    // 생애 ⊕ 종단 서명 — 서명 부분은 멈춤 어휘 · 진동 서명 · 분류 · must-fix 순서로 붙는다.
    expect(bindPatternMineKey({ lifeId: 'l', struggled: 's', watch: 'w' }, { stopReason: 'r', mustFix: 'm' }))
      .toBe('s · w ⊕ r · m');
    // 기록 없는 생애에 서명만 있으면 '(기록 없음)' 이 생애 자리를 지킨다.
    expect(bindPatternMineKey({ lifeId: 'l' }, { stopReason: 'r' })).toBe('(기록 없음) ⊕ r');
    // 양쪽 다 비면 패턴이 아니다(빈 키).
    expect(bindPatternMineKey({ lifeId: 'l' })).toBe('');
    expect(bindPatternMineKey({ lifeId: 'l' }, {})).toBe('');
  });

  test('생애 없는 종단 서명(런 단위)은 모든 생애에 묶인다 — converged 종단이 대표 사례다', () => {
    const decision = decideNextRun({ results: [merged('done-a')] });
    expect(decision).toMatchObject({ action: 'stop', stopReason: 'converged' });
    const signatures = patternMineSignaturesFromDecision(decision);
    expect(signatures).toEqual([{ stopReason: 'converged' }]);
    const mined = mineFailurePatterns({
      lives: [
        { lifeId: 'life-a', struggled: 'must-fix 진동', watch: '재발 관측', lostTimeMs: 1_000 },
        { lifeId: 'life-b', struggled: 'must-fix 진동', watch: '재발 관측', lostTimeMs: 2_000 },
      ],
      signatures,
    });
    expect(mined.patterns).toHaveLength(1);
    expect(mined.patterns[0]).toMatchObject({
      pattern: 'must-fix 진동 · 재발 관측 ⊕ converged',
      frequency: 2,
      lifeCount: 2,
      lostTimeMs: 3_000,
    });
    expect(mined).toMatchObject({ lifeCount: 2, lostTimeMs: 3_000 });
  });

  test('같은 패턴에 아는 시간과 모르는 시간이 섞이면 그 패턴의 합은 null 이다 — 부분 합이 아니다', () => {
    const mined = mineFailurePatterns({
      lives: [
        { lifeId: 'known', struggled: '같은 지적', watch: '같은 관측', lostTimeMs: 5_000 },
        { lifeId: 'unknown', struggled: '같은 지적', watch: '같은 관측' },
        { lifeId: 'other', struggled: '다른 지적', lostTimeMs: 100 },
      ],
      signatures: [
        { lifeId: 'known', stopReason: 'review-oscillating', oscillationSignature: 'sig' },
        { lifeId: 'unknown', stopReason: 'review-oscillating', oscillationSignature: 'sig' },
        { lifeId: 'other', stopReason: 'deliverable-unobserved' },
      ],
    });
    expect(mined.patterns).toHaveLength(2);
    // 빈도 내림차순 — 빈도 2 패턴이 먼저고, 그 합은 unknown(null)이다(5_000 이 아니다).
    expect(mined.patterns[0]).toMatchObject({
      pattern: '같은 지적 · 같은 관측 ⊕ review-oscillating · sig',
      frequency: 2,
      lifeCount: 2,
      lostTimeMs: null,
    });
    // 아는 시간만 남은 패턴의 합은 그대로다.
    expect(mined.patterns[1]).toMatchObject({ frequency: 1, lifeCount: 1, lostTimeMs: 100 });
    // 런 단위 합도 unknown 이 섞이면 null — 5_100 이 아니다.
    expect(mined.lostTimeMs).toBeNull();
    expect(mined.lifeCount).toBe(3);
  });

  test('종단 전용 — 재실행 회차엔 안 나오고 판정 라우팅 뒤 종단에서 한 번만 나온다(실물 1회)', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const debugEvents: string[] = [];
    const log = spyOn(debug, 'log').mockImplementation((_category, event) => { debugEvents.push(event); });
    const stuck = {
      taskId: 'stuck', feature: 'stuck', status: 'failed' as const, stage: 'error', durationMs: 4_000,
      error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" },
    } as never;
    const decisions: Array<{ action: string; stopReason?: string }> = [];
    let reruns = 0;
    try {
      const out = await superviseRun({
        initial: [stuck],
        limits: { maxRounds: 9, stallRounds: 1 },
        sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        observe: (event, data) => { events.push({ event, data }); },
        onDecision: (decision) => { decisions.push({ action: decision.action, stopReason: decision.stopReason }); },
        taskAgentShadow: false,
        rerun: async (previous) => { reruns++; return previous; },
      });
      expect(reruns).toBe(1);
      expect(decisions).toEqual([
        { action: 'relaunch', stopReason: undefined },
        { action: 'stop', stopReason: 'no-progress' },
      ]);
      // 판정은 채굴 없는 순수 판정 replay 와 같은 결론이다 — 채굴이 판정을 바꾸지 않았다.
      expect(decideNextRun({ results: [stuck], history: appendRound([], [stuck]), limits: { maxRounds: 9, stallRounds: 1 } }))
        .toMatchObject({ action: 'stop', stopReason: 'no-progress' });
      // 종단 전용 — 정확히 한 번, 종단 회차에서만.
      const mineEvents = events.filter(({ event }) => event === 'pattern-mine');
      expect(mineEvents).toHaveLength(1);
      expect(mineEvents[0]!.data).toMatchObject({ stopReason: 'no-progress', lifeCount: 1, lostTimeMs: 8_000, frequency: 1 });
      expect((mineEvents[0]!.data.patterns as Array<{ pattern: string }>)[0]!.pattern).toContain('PR 없이 실패');
      expect((mineEvents[0]!.data.patterns as Array<{ pattern: string }>)[0]!.pattern).toContain('no-progress');
      // 종단 판정 관측 뒤에 나온다.
      const eventNames = events.map(({ event }) => event);
      expect(eventNames.lastIndexOf('decision')).toBeLessThan(eventNames.indexOf('pattern-mine'));
      // 판정 라우팅(routeSupervisorVerdict)이 채굴보다 먼저다.
      expect(debugEvents.filter((event) => event === 'verdict-edge')).toHaveLength(1);
      expect(debugEvents.lastIndexOf('verdict-edge')).toBeLessThan(debugEvents.indexOf('pattern-mine'));
      // 라우팅된 판정(next)은 결과에 그대로 실린다 — 채굴이 판정을 바꾸지 않는다.
      expect(out[0]?.next).toBe('scope-decompose');
    } finally { log.mockRestore(); }
  });
});
