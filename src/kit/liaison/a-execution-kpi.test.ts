// RNR-A-EXECUTION-KPI (0.4.2 P1) — E4 synthetic universe test suite.
// Verifies:
//   1. 1-hour window correlation binding separates executed · unexecuted · waiting · pending_deadline · duplicate · unobserved
//      and computes exact validDenominator (= executed + unexecuted) and executionRatePct.
//   2. Simple receipt (`kind: 'ack'`) NEVER counts as execution (past due with ack-only → unexecuted with reason).
//   3. Absent action event source (`actions: null` or actor in `unobservedActors`) is classified as `unobserved` (관측 불명),
//      never falsely 0% or 100%.
//   4. Directives outside the 1-hour window are excluded; duplicate correlationId nudges do not inflate validDenominator.
//   5. Renders ratio, counts, and non-execution reasons on BOTH the situation board (`situationBlock`, `agentSituationTail`)
//      and hourly retro (`formatAExecutionRetroSection`, `eln rnr execution-kpi --retro|--json`).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerRnrCommands } from '../../cli/rnr-cli.js';
import { agentSituationTail } from './agent-situation.js';
import {
  aExecutionSituationLine,
  computeAExecutionKpi,
  formatAExecutionRetroSection,
  loadLiaisonMap,
  situationBlock,
  type ActorActionEvent,
  type DirectiveRecord,
} from './index.js';
import { writeSituation } from './live.js';

const dirs: string[] = [];
function scratch(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const NOW_ISO = '2026-12-01T08:00:00.000Z';
const NOW = new Date(NOW_ISO);
const agoMin = (m: number): string => new Date(NOW.getTime() - m * 60_000).toISOString();
const aheadMin = (m: number): string => new Date(NOW.getTime() + m * 60_000).toISOString();

describe('RNR-A-EXECUTION-KPI — E4 synthetic 1h window correlation, classification, retro & situation board', () => {
  test('E4: separates executed · unexecuted · waiting · pending_deadline · duplicate · unobserved with exact validDenominator and renders on situation board + hourly retro', async () => {
    const directives: DirectiveRecord[] = [
      // 1. Executed (GUARDIAN executes model-switch correlated by corr-1)
      { id: 'm-1', correlationId: 'corr-1', accountable: 'GUARDIAN', domain: 'LLM 배분', issuedAt: agoMin(45), dueAt: agoMin(15) },
      // 2. Duplicate of corr-1 inside 1h window → duplicate (excluded from validDenominator!)
      { id: 'm-2', correlationId: 'corr-1', accountable: 'GUARDIAN', domain: 'LLM 배분', issuedAt: agoMin(30), dueAt: agoMin(10) },
      // 3. Executed (DSP assigns next cell correlated by corr-2)
      { id: 'm-3', correlationId: 'corr-2', accountable: 'DSP', domain: '배정', issuedAt: agoMin(40), dueAt: agoMin(10) },
      // 4. Unexecuted — ack-only past due (simple receipt is NOT execution!)
      { id: 'm-4', correlationId: 'corr-3', accountable: 'TRAIN-MANAGER', domain: '착지', issuedAt: agoMin(50), dueAt: agoMin(20) },
      // 5. Unexecuted — explicit refusal / out-of-rights reason
      { id: 'm-5', correlationId: 'corr-4', accountable: 'RELEASE-ROCKET', domain: '레일', issuedAt: agoMin(35), dueAt: agoMin(5) },
      // 6. Waiting — blocked on external approval
      { id: 'm-6', correlationId: 'corr-5', accountable: 'BRD', domain: '공급', issuedAt: agoMin(25), dueAt: agoMin(5) },
      // 7. Pending deadline — ack-only, due timestamp still in the future (NOT executed, NOT unexecuted!)
      { id: 'm-7', correlationId: 'corr-6', accountable: 'JUDGE-BUTLER', domain: '판정', issuedAt: agoMin(10), dueAt: aheadMin(20) },
      // 8. Unobserved — actor telemetry unavailable
      { id: 'm-8', correlationId: 'corr-7', accountable: 'RUN-DOCTOR', domain: '구현', issuedAt: agoMin(20), dueAt: agoMin(5) },
      // 9. Outside 1h window (75m ago) → excluded completely
      { id: 'm-old', correlationId: 'corr-old', accountable: 'GUARDIAN', domain: 'LLM 배분', issuedAt: agoMin(75), dueAt: agoMin(65) },
    ];

    const actions: ActorActionEvent[] = [
      { eventId: 'ev-1', correlationId: 'corr-1', actor: 'GUARDIAN', kind: 'ack', at: agoMin(44) },
      { eventId: 'ev-2', correlationId: 'corr-1', actor: 'GUARDIAN', kind: 'executed', at: agoMin(40), action: 'seat-boot-model-switch' },
      { eventId: 'ev-3', correlationId: 'corr-2', actor: 'DSP', kind: 'executed', at: agoMin(35), action: 'work-assign' },
      // Simple receipt only for TRAIN-MANAGER corr-3 (must NOT count as executed)
      { eventId: 'ev-4', correlationId: 'corr-3', actor: 'TRAIN-MANAGER', kind: 'ack', at: agoMin(49) },
      // Explicit refusal for RELEASE-ROCKET corr-4
      { eventId: 'ev-5', correlationId: 'corr-4', actor: 'RELEASE-ROCKET', kind: 'refused', at: agoMin(32), reason: '권한 밖(OP 발행 승인 필요)' },
      // Waiting event for BRD corr-5
      { eventId: 'ev-6', correlationId: 'corr-5', actor: 'BRD', kind: 'waiting', at: agoMin(22), reason: 'OP 판 범위 확정 대기' },
      // Simple receipt only for JUDGE-BUTLER corr-6 (still before dueAt)
      { eventId: 'ev-7', correlationId: 'corr-6', actor: 'JUDGE-BUTLER', kind: 'ack', at: agoMin(9) },
    ];

    const kpi = computeAExecutionKpi({
      directives,
      actions,
      now: NOW,
      unobservedActors: ['RUN-DOCTOR'],
    });

    expect(kpi.observable).toBe(true);
    expect(kpi.windowMin).toBe(60);
    expect(kpi.counts).toEqual({
      totalInWindow: 8,
      validDenominator: 4, // 2 executed + 2 unexecuted
      executed: 2,
      unexecuted: 2,
      waiting: 1,
      pendingDeadline: 1,
      duplicate: 1,
      unobserved: 1,
    });
    expect(kpi.executionRatePct).toBe(50.0);

    // Verify individual item classifications.
    const byId = new Map(kpi.items.map((it) => [it.id, it]));
    expect(byId.get('m-1')?.status).toBe('executed');
    expect(byId.get('m-2')?.status).toBe('duplicate');
    expect(byId.get('m-2')?.inValidDenominator).toBe(false);
    expect(byId.get('m-3')?.status).toBe('executed');
    expect(byId.get('m-4')?.status).toBe('unexecuted');
    expect(byId.get('m-4')?.ackOnly).toBe(true);
    expect(byId.get('m-4')?.reason).toBe('단순 접수만 존재(행동 사건 없음)');
    expect(byId.get('m-5')?.status).toBe('unexecuted');
    expect(byId.get('m-5')?.reason).toBe('권한 밖(OP 발행 승인 필요)');
    expect(byId.get('m-6')?.status).toBe('waiting');
    expect(byId.get('m-7')?.status).toBe('pending_deadline');
    expect(byId.get('m-7')?.ackOnly).toBe(true);
    expect(byId.get('m-8')?.status).toBe('unobserved');
    expect(byId.has('m-old')).toBe(false);

    // Non-execution reasons carry exact correlation IDs and accountables.
    expect(kpi.unexecutedReasons).toEqual([
      { reason: '권한 밖(OP 발행 승인 필요)', count: 1, correlationIds: ['corr-4'], accountables: ['RELEASE-ROCKET'] },
      { reason: '단순 접수만 존재(행동 사건 없음)', count: 1, correlationIds: ['corr-3'], accountables: ['TRAIN-MANAGER'] },
    ]);

    // 1. Situation board line + writeSituation + situationBlock + agentSituationTail.
    const sitLine = aExecutionSituationLine(kpi);
    expect(sitLine).toContain('책임자 이행률 50.0%(2/4)');
    expect(sitLine).toContain('이행 2 · 미이행 2 · 대기 1 · 기한미도래 1 · 중복 1 · 관측불명 1');
    expect(sitLine).toContain('권한 밖(OP 발행 승인 필요) 1');
    expect(sitLine).toContain('단순 접수만 존재(행동 사건 없음) 1');

    const root = scratch('rnr-exec-kpi-sit-');
    const snapDir = join(root, 'snaps');
    const state = join(root, 'state');
    mkdirSync(join(state, 'loop-agents', 'dsp'), { recursive: true });
    mkdirSync(join(state, 'loop-agents', 'heal'), { recursive: true });
    writeFileSync(join(state, 'loop-agents', 'dsp', 'fleet-seats.json'), '{"kpi":{"seat_and_goal_min":0}}');
    writeFileSync(join(state, 'loop-agents', 'heal', 'last-tick.json'), '{"cap_gap_resolve_ratio":0.75}');
    mkdirSync(join(state, 'loop-agents', 'guardian'), { recursive: true });
    mkdirSync(join(state, 'supply-refill'), { recursive: true });
    const primaries = (at: string) => {
      writeFileSync(join(state, 'loop-agents', 'guardian', 'room-flow.json'), JSON.stringify({ at, kpi: { goal_room_wait_min: 700 } }));
      writeFileSync(join(state, 'supply-refill', 'tick.json'), JSON.stringify({ at, placeable: 53 }));
    };
    primaries(NOW_ISO);
    const written = writeSituation(
      join(root, 'state'),
      {
        now: NOW_ISO,
        targets: { landsPerH: 20, greensPerH: 10 },
        landsLastHour: 12,
        greensLastHour: 6,
        land: { readyToLand: 3, slots: 2 },
        hands: { free: ['HAND-01'], holdingIdle: [] },
        frozen: [],
        readyCells: 10,
        awaitingPregate: [],
      },
      snapDir,
      { aExecutionKpi: () => kpi },
    );
    expect(written?.aExecutionKpi?.executionRatePct).toBe(50.0);
    expect(written?.seatAndGoalMin).toBe(0);
    expect(written?.capGapResolveRatio).toBe(0.75);
    // BRD's and GUARDIAN's primary KPI, from the files their writers keep.
    expect([written?.placeableRosterDepth, written?.goalRoomWaitMin]).toEqual([53, 700]);
    primaries(new Date(Date.parse(NOW_ISO) - 24 * 3_600_000).toISOString());
    writeFileSync(join(state, 'loop-agents', 'dsp', 'fleet-seats.json'), '{broken');
    rmSync(join(state, 'loop-agents', 'heal', 'last-tick.json'));
    const unread = writeSituation(state, {
      now: NOW_ISO, targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 12, greensLastHour: 6,
      land: { readyToLand: 3, slots: 2 }, hands: { free: ['HAND-01'], holdingIdle: [] },
      frozen: [], readyCells: 10, awaitingPregate: [],
    }, snapDir, { aExecutionKpi: () => kpi });
    expect(unread?.seatAndGoalMin).toBeNull();
    expect(unread?.capGapResolveRatio).toBeNull();
    expect([unread?.placeableRosterDepth, unread?.goalRoomWaitMin]).toEqual([null, null]);

    const map = loadLiaisonMap();
    const block = situationBlock(snapDir, map, { recipe: false });
    expect(block).toContain('책임자 이행률 50.0%(2/4)');
    const tail = agentSituationTail(snapDir, 'TRAIN-MANAGER', map, { recipe: false });
    expect(tail).toContain('책임자 이행률 50%(2/4)');

    // 2. Hourly retro section & CLI (`eln rnr execution-kpi --retro` & `--json`).
    const retro = formatAExecutionRetroSection(kpi);
    expect(retro).toContain('## 매시 회고 · 책임자(A) 지시 이행률 (60분 창:');
    expect(retro).toContain('전체 이행률: 50.0% (2/4) · 유효분모 4 · 이행 2 · 미이행 2 · 대기 1 · 기한미도래 1 · 중복 1 · 관측불명 1');
    const landing = 'LAND';
    expect(retro).toContain(`${landing}: 이행률 0.0%`);
    expect(retro).toContain('GUARDIAN: 이행률 100.0%');
    expect(retro).toContain('권한 밖(OP 발행 승인 필요): 1건 (RELEASE · 상관ID corr-4)');
    expect(retro).toContain(`단순 접수만 존재(행동 사건 없음): 1건 (${landing} · 상관ID corr-3)`);

    const runCli = async (args: string[]) => {
      const out: string[] = [];
      const prog = new Command();
      prog.exitOverride();
      registerRnrCommands(prog, { log: (s) => out.push(s), error: () => {}, loadExecutionKpi: () => kpi });
      await prog.parseAsync(['node', 'x', 'rnr', 'execution-kpi', ...args]);
      return out.join('\n');
    };
    expect(await runCli([])).toBe(sitLine);
    expect(await runCli(['--retro'])).toBe(retro);
    const parsedJson = JSON.parse(await runCli(['--json'])) as { executionRatePct: number; counts: Record<string, number> };
    expect(parsedJson.executionRatePct).toBe(50.0);
    expect(parsedJson.counts.validDenominator).toBe(4);
  });

  test('E4: absent action event source is classified as unobserved (관측 불명), never 0% or 100%', () => {
    const directives: DirectiveRecord[] = [
      { id: 'd-1', correlationId: 'c-1', accountable: 'GUARDIAN', issuedAt: agoMin(30), dueAt: agoMin(10) },
      { id: 'd-2', correlationId: 'c-2', accountable: 'DSP', issuedAt: agoMin(20), dueAt: agoMin(5) },
      { id: 'd-dup', correlationId: 'c-1', accountable: 'GUARDIAN', issuedAt: agoMin(15), dueAt: agoMin(5) },
    ];

    const kpi = computeAExecutionKpi({ directives, actions: null, now: NOW });
    expect(kpi.observable).toBe(false);
    expect(kpi.executionRatePct).toBeNull();
    expect(kpi.counts).toEqual({
      totalInWindow: 3,
      validDenominator: 0,
      executed: 0,
      unexecuted: 0,
      waiting: 0,
      pendingDeadline: 0,
      duplicate: 1,
      unobserved: 2,
    });
    expect(aExecutionSituationLine(kpi)).toContain('관측불명(사건 원천 부재');
    expect(formatAExecutionRetroSection(kpi)).toContain('관측 불명(행동 사건 원천 부재)');
  });

  test('E4: wrong actor or pre-directive action event does not satisfy correlation binding', () => {
    const directives: DirectiveRecord[] = [
      { id: 'd-1', correlationId: 'c-99', accountable: 'TRAIN-MANAGER', issuedAt: agoMin(30), dueAt: agoMin(5) },
    ];
    const actions: ActorActionEvent[] = [
      // Wrong actor on same correlationId
      { eventId: 'e-wrong-actor', correlationId: 'c-99', actor: 'DSP', kind: 'executed', at: agoMin(20) },
      // Same actor but timestamp BEFORE directive issuedAt
      { eventId: 'e-before', correlationId: 'c-99', actor: 'TRAIN-MANAGER', kind: 'executed', at: agoMin(40) },
    ];
    const kpi = computeAExecutionKpi({ directives, actions, now: NOW });
    expect(kpi.counts.validDenominator).toBe(1);
    expect(kpi.counts.executed).toBe(0);
    expect(kpi.counts.unexecuted).toBe(1);
    expect(kpi.executionRatePct).toBe(0);
    expect(kpi.items[0]?.reason).toBe('기한 경과·행동 사건 없음');
  });
});
