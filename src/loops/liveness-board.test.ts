import { describe, expect, test } from 'bun:test';
import {
  buildSupervisorLivenessBoard,
  loadSupervisorLivenessBoardPolicy,
  renderSupervisorLivenessMarkdown,
  renderSupervisorLivenessTsv,
} from './liveness-board.js';

const BASE_NOW_MS = 1_800_000_000_000;

describe('SUPERVISOR-LIVENESS-BOARD', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadSupervisorLivenessBoardPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.defaultExpectedIntervalMs).toBe(60_000);
    expect(policy.staleMultiplier).toBe(2);
    expect(policy.deadMultiplier).toBe(5);
    expect(policy.minDeadThresholdMs).toBe(300_000);
    expect(policy.failClosedOnMissingTimestamps).toBe(true);
  });

  test('classifies alive, stale, dead (expired & process_exited), retired, and unmeasured loops read-only', () => {
    const policy = loadSupervisorLivenessBoardPolicy();
    const board = buildSupervisorLivenessBoard(
      [
        {
          loopId: 'sup-alive',
          stage: 'live',
          expectedIntervalMs: 60_000,
          lastTickAtMs: BASE_NOW_MS - 30_000,
          lastHeartbeatAtMs: BASE_NOW_MS - 15_000,
          pidAlive: true,
        },
        {
          loopId: 'sup-stale',
          stage: 'live',
          expectedIntervalMs: 60_000,
          lastTickAtMs: BASE_NOW_MS - 150_000,
          lastHeartbeatAtMs: BASE_NOW_MS - 130_000,
          pidAlive: true,
        },
        {
          loopId: 'sup-dead-expired',
          stage: 'live',
          expectedIntervalMs: 60_000,
          lastTickAtMs: BASE_NOW_MS - 400_000,
          lastHeartbeatAtMs: BASE_NOW_MS - 360_000,
          pidAlive: true,
        },
        {
          loopId: 'sup-dead-exited',
          stage: 'shadow',
          expectedIntervalMs: 60_000,
          lastTickAtMs: BASE_NOW_MS - 5_000,
          pidAlive: false,
          lastExitCode: 1,
        },
        {
          loopId: 'sup-unmeasured',
          stage: 'live',
          expectedIntervalMs: 60_000,
          lastTickAtMs: null,
          lastHeartbeatAtMs: null,
        },
        {
          loopId: 'sup-retired',
          stage: 'retired',
          lastTickAtMs: null,
          pidAlive: false,
        },
      ],
      BASE_NOW_MS,
      { policy },
    );

    expect(board.readOnly).toBe(true);
    const byId = new Map(board.rows.map((r) => [r.loopId, r]));
    expect(byId.get('sup-alive')?.status).toBe('alive');
    expect(byId.get('sup-stale')?.status).toBe('stale');
    expect(byId.get('sup-dead-expired')?.status).toBe('dead');
    expect(byId.get('sup-dead-expired')?.reason).toBe('heartbeat_and_tick_expired');
    expect(byId.get('sup-dead-exited')?.status).toBe('dead');
    expect(byId.get('sup-dead-exited')?.reason).toBe('process_exited');
    expect(byId.get('sup-unmeasured')?.status).toBe('unmeasured');
    expect(byId.get('sup-retired')?.status).toBe('retired');

    expect(board.summary.totalLoops).toBe(6);
    expect(board.summary.aliveCount).toBe(1);
    expect(board.summary.staleCount).toBe(1);
    expect(board.summary.deadCount).toBe(2);
    expect(board.summary.unmeasuredCount).toBe(1);
    expect(board.summary.retiredCount).toBe(1);
    expect(board.summary.deadLoopIds).toEqual(['sup-dead-exited', 'sup-dead-expired']);
    expect(board.summary.staleLoopIds).toEqual(['sup-stale']);

    const md = renderSupervisorLivenessMarkdown(board, { policy });
    expect(md).toContain('| sup-alive | live | 30s | 15s | alive | within_expected_interval |');
    expect(md).toContain('| sup-dead-exited | shadow | 5s | - | dead | process_exited |');
    expect(md).toContain('Summary: total=6 · alive=1 · stale=1 · dead=2');

    const tsv = renderSupervisorLivenessTsv(board, { policy });
    expect(tsv.split('\n').length).toBe(7);
  });
});
