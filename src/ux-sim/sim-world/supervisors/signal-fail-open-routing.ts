// SIM-WORLD supervisors · SIGNAL-FAIL-OPEN-ROUTING:
// Verifies unknown sources, agent_status=unknown, and unknown wake outcomes are never dropped,
// prioritized for top-priority check / retry+alert, and silent-drop allowlist filters are caught.
import {
  auditAllowlistFiltersNoSilentDrop,
  loadSignalFailOpenRoutingPolicy,
  routeSignalsBatchFailOpen,
} from '../../../msg/signal-fail-open-routing.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSignalFailOpenRoutingPolicy();
  const batch = routeSignalsBatchFailOpen(
    [
      { id: `s-norm-${ctx.seed}`, source: 'nexus', agentStatus: 'working', wakeResult: 'delivered' },
      { id: `s-src-${ctx.seed}`, source: `unregistered-src-${ctx.seed}`, agentStatus: 'idle', wakeResult: 'delivered' },
      { id: `s-stat-${ctx.seed}`, source: 'msg-bus', agentStatus: 'unknown', wakeResult: 'delivered' },
      { id: `s-wake-${ctx.seed}`, source: 'els', agentStatus: 'waiting', wakeResult: 'unknown' },
    ],
    { policy },
  );

  const audit = auditAllowlistFiltersNoSilentDrop([
    { filterName: 'safe-filter', allowedValues: ['nexus'], onUnmatched: 'route_top_priority' },
    { filterName: 'unsafe-filter', allowedValues: ['nexus'], onUnmatched: 'drop' },
  ]);

  const obs = {
    droppedCount: batch.droppedCount,
    retryAndAlertCount: batch.retryAndAlertCount,
    topPriorityCount: batch.topPriorityCount,
    normalCount: batch.normalCount,
    firstIsWake: batch.orderedIds[0] === `s-wake-${ctx.seed}`,
    auditCaughtUnsafe: !audit.ok && audit.violations.length === 1 && audit.violations[0]?.filterName === 'unsafe-filter',
  };
  ctx.recorder.event('sup:signal-fail-open-routing', obs);

  const want = {
    droppedCount: 0,
    retryAndAlertCount: 1,
    topPriorityCount: 2,
    normalCount: 1,
    firstIsWake: true,
    auditCaughtUnsafe: true,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'signal-fail-open-routing-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIGNAL-FAIL-OPEN-ROUTING',
    title:
      'Fail-open signal routing never drops unknown sources/statuses/wakes, prioritizes retry+alert and top-priority checks, and rejects silent-drop allowlists',
    run: runScene,
  },
];
