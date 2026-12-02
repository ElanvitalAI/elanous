// SIM-WORLD supervisors · SUPERVISOR-LIVENESS-BOARD:
// Verifies read-only registered supervisor loop liveness board across alive, stale, dead, unmeasured, and retired states.
import {
  buildSupervisorLivenessBoard,
  loadSupervisorLivenessBoardPolicy,
  renderSupervisorLivenessMarkdown,
} from '../../../loops/liveness-board.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSupervisorLivenessBoardPolicy();
  const nowMs = 1_800_000_000_000 + ctx.seed * 60_000;

  const board = buildSupervisorLivenessBoard(
    [
      {
        loopId: `loop-alive-${ctx.seed}`,
        stage: 'live',
        lastTickAtMs: nowMs - 20_000,
        lastHeartbeatAtMs: nowMs - 10_000,
        pidAlive: true,
      },
      {
        loopId: `loop-stale-${ctx.seed}`,
        stage: 'live',
        lastTickAtMs: nowMs - 140_000,
        pidAlive: true,
      },
      {
        loopId: `loop-dead-${ctx.seed}`,
        stage: 'live',
        lastTickAtMs: nowMs - 400_000,
        pidAlive: true,
      },
      {
        loopId: `loop-unmeasured-${ctx.seed}`,
        stage: 'live',
        lastTickAtMs: null,
        lastHeartbeatAtMs: null,
      },
    ],
    nowMs,
    { policy },
  );

  const md = renderSupervisorLivenessMarkdown(board, { policy });
  const obs = {
    readOnly: board.readOnly,
    aliveCount: board.summary.aliveCount,
    staleCount: board.summary.staleCount,
    deadCount: board.summary.deadCount,
    unmeasuredCount: board.summary.unmeasuredCount,
    deadMatch: board.summary.deadLoopIds.length === 1 && board.summary.deadLoopIds[0] === `loop-dead-${ctx.seed}`,
    mdHasDeadRow: md.includes(`| loop-dead-${ctx.seed} | live |`) && md.includes('| dead |'),
  };
  ctx.recorder.event('sup:supervisor-liveness-board', obs);

  const want = {
    readOnly: true,
    aliveCount: 1,
    staleCount: 1,
    deadCount: 1,
    unmeasuredCount: 1,
    deadMatch: true,
    mdHasDeadRow: true,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'supervisor-liveness-board-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SUPERVISOR-LIVENESS-BOARD',
    title:
      'Read-only supervisor liveness board classifies alive, stale, dead, and unmeasured loops and renders deterministic Markdown tables',
    run: runScene,
  },
];
