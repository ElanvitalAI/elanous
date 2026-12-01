// SIM-WORLD supervisors · ELS-UI-BIND (0.4.8 P1 · OP)
// Proves all 6 read-only binding sources (`bus`, `ledger`, `run`, `kg`, `ind`, `hitl`) push
// synthetic events (event · quote · hitl) to subscribed UI layers with 0 polling timers,
// `—` missing-source fallback, 0 subscriptions when closed, and `act-human` gating on `decide`.
import {
  authorizeUiEmitEffect,
  MISSING_BIND_PLACEHOLDER,
  UI_BIND_SOURCES,
  UiBindingHub,
  type UiLayerPushPayload,
} from '../../../els/ui-bind.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiBind(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  if (UI_BIND_SOURCES.length !== 6) {
    return fail('expected-6-bind-sources', { count: UI_BIND_SOURCES.length });
  }

  let nowMs = 1_700_000_000_000 + seed * 1_000;
  const hub = new UiBindingHub({ now: () => nowMs, coalesceMs: 250 }); // 출처: 내부 문서 `ELS-UI-YAML` §5

  const quotePushes: UiLayerPushPayload[] = [];
  const ribbonPushes: UiLayerPushPayload[] = [];
  const graphPushes: UiLayerPushPayload[] = [];

  const qOpen = hub.openLayer(
    `quote-s${seed}`,
    [`ind:quote/USDKRW/last`, `hitl:order/s${seed}`],
    (p) => quotePushes.push(p),
  );
  const rOpen = hub.openLayer(
    `ribbon-s${seed}`,
    [`ledger:event@1/latest`, `bus:decision/d-${seed}`],
    (p) => ribbonPushes.push(p),
  );
  const gOpen = hub.openLayer(
    `graph-s${seed}`,
    [`kg:chain/fed-krw`, `run:market-playbooks/s${seed}`],
    (p) => graphPushes.push(p),
  );

  if (!qOpen.ok || !rOpen.ok || !gOpen.ok) {
    return fail('layer-open-failed', { qOpen, rOpen, gOpen });
  }
  if (qOpen.snapshot.values['ind:quote/USDKRW/last'] !== MISSING_BIND_PLACEHOLDER) {
    return fail('missing-placeholder-mismatch', qOpen.snapshot);
  }

  // Publish synthetic events across all 6 sources
  hub.publish('ind:quote/USDKRW/last', 1380 + seed);
  nowMs += 300;
  hub.publish(`hitl:order/s${seed}`, { id: `ord-${seed}`, choice: 'pending' });
  hub.publish('ledger:event@1/latest', { headline: `CPI release s${seed}` });
  nowMs += 300;
  hub.publish(`bus:decision/d-${seed}`, { status: 'approved' });
  hub.publish('kg:chain/fed-krw', { nodes: 3, edges: 2 });
  nowMs += 300;
  hub.publish(`run:market-playbooks/s${seed}`, { state: 'propagating' });

  if (quotePushes.length !== 2 || ribbonPushes.length !== 2 || graphPushes.length !== 2) {
    return fail('push-isolation-or-count-mismatch', {
      quote: quotePushes.length,
      ribbon: ribbonPushes.length,
      graph: graphPushes.length,
    });
  }
  if (hub.pollingTimerCount() !== 0) {
    return fail('polling-timers-must-be-zero', { count: hub.pollingTimerCount() });
  }

  // act-human check on decide
  const humanDecide = authorizeUiEmitEffect({ verb: 'decide', actor: 'human-key' });
  const mcpDecide = authorizeUiEmitEffect({ verb: 'decide', actor: 'mcp' });
  if (!humanDecide.ok || mcpDecide.ok) {
    return fail('act-human-guard-failed', { humanDecide, mcpDecide });
  }

  hub.closeLayer(`quote-s${seed}`);
  hub.closeLayer(`ribbon-s${seed}`);
  hub.closeLayer(`graph-s${seed}`);
  if (hub.activeSubscriptionCount() !== 0) {
    return fail('subscriptions-leaked-after-close', { remaining: hub.activeSubscriptionCount() });
  }

  ctx.recorder.event('sup:els-ui-bind', {
    seed,
    engine: ctx.engine,
    sourcesVerified: UI_BIND_SOURCES.length,
    pollingTimers: hub.pollingTimerCount(),
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-BIND',
    title: 'ELS-UI-BIND: 6 read-only binding sources push synthetic events with 0 polling timers and act-human decide guard across 5 seeds',
    run: sceneElsUiBind,
  },
];
