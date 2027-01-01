// WEAVE-PLAY-LADDER-LIVE-FIRST-FIRE-1 — the live first firing is declared before the ladder crosses universes.
// The scene enters through the real first-fire gate and Play test-injection door. Only the clock, person answer and
// dispatch boundary are synthetic; policy values below are independent literals, never copied from product output.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkCronFirstFire } from '../../../loops/cron-first-fire-gate.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../../instance/resolve.js';
import { injectPlayToTest, playWeave } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = join(import.meta.dir, '../../../../graphs/policies/weave-play.yaml');
const GRAPH = `graph_id: live-first-fire-scene
version: 1
entry_node: done
terminal_nodes: [done]
loop:
  trigger:
    events: [test.live-ready]
nodes:
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges: []
`;

// Independent contract literals. They are intentionally not derived from the YAML or returned receipts.
const WINDOW_MS = 300000;
const REQUIRED_POLICY = {
  actualFiring: 'required',
  externalEffectConfirmation: 'required',
  rollbackReceipt: 'required',
  syntheticRequired: true,
  operatingUniverse: 'rejected',
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-LADDER-LIVE-FIRST-FIRE',
  title: 'Live first-firing policy and injection boundary',
  async run(ctx) {
    const policy = loadWeavePlayPolicy();
    const declared = parseYaml(readFileSync(POLICY, 'utf8')) as {
      sim?: { live_first_firing?: {
        declaration_window_ms?: unknown;
        actual_firing?: unknown;
        external_effect_confirmation?: unknown;
        rollback_receipt?: unknown;
        synthetic_injection?: { required?: unknown; operating_universe?: unknown };
      } };
    };
    const live = declared.sim?.live_first_firing;
    const policyValues = {
      window: typeof live?.declaration_window_ms === 'string' ? Number(live.declaration_window_ms) : live?.declaration_window_ms,
      actualFiring: live?.actual_firing,
      externalEffectConfirmation: live?.external_effect_confirmation,
      rollbackReceipt: live?.rollback_receipt,
      syntheticRequired: live?.synthetic_injection?.required,
      operatingUniverse: live?.synthetic_injection?.operating_universe,
    };
    if (policy.sim.nodeTimeoutMs !== 30000 || JSON.stringify(policyValues) !== JSON.stringify({
      window: WINDOW_MS, ...REQUIRED_POLICY,
    })) {
      return simWorldFailure('live first-firing policy declaration mismatch', `policy=${JSON.stringify(policyValues)}`);
    }

    const gateRoot = join(ctx.universeRoot, 'first-fire');
    const externalNodeId = `${ctx.scenarioId.toLowerCase()}-external`;
    const definition = { nodes: [{ id: externalNodeId, http: { method: 'POST', url: 'https://example.test' } }] };
    const requestTimes = [
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-01-01T00:00:00.000Z'),
    ];
    const held = await checkCronFirstFire({ root: gateRoot, workflowName: 'live-scene', nodeId: externalNodeId, cron: 'once', definition,
      now: () => requestTimes[0]!, ask: async () => 'timeout' });
    const heldAgain = await checkCronFirstFire({ root: gateRoot, workflowName: 'live-scene', nodeId: externalNodeId, cron: 'once', definition,
      now: () => requestTimes[1]!, ask: async () => 'timeout' });
    if (held.fire || held.reason !== 'first-fire-person-timeout' || heldAgain.fire || heldAgain.reason !== 'first-fire-person-timeout') {
      return simWorldFailure('first actual firing was not held for a person', JSON.stringify({ held, heldAgain }));
    }
    const approved = await checkCronFirstFire({ root: gateRoot, workflowName: 'live-scene', nodeId: externalNodeId, cron: 'once', definition,
      now: () => new Date('2026-01-01T00:00:01.000Z'), ask: async () => 'approve' });
    const later = await checkCronFirstFire({ root: gateRoot, workflowName: 'live-scene', nodeId: externalNodeId, cron: 'once', definition,
      now: () => new Date('2026-01-01T00:00:02.000Z'), ask: async () => 'timeout' });
    if (!approved.fire || approved.reason !== 'approved-now' || !later.fire || later.reason !== 'approved') {
      return simWorldFailure('approved first firing did not persist its exact pairing', JSON.stringify({ approved, later }));
    }

    const root = join(ctx.universeRoot, 'ladder');
    const play = await playWeave({ yaml: GRAPH, root, playId: 'live-first-fire-play' });
    if (!play.ok) return simWorldFailure('simulation Play failed', play.error);
    const testRoot = effectiveInstanceRoot();
    const input = { yaml: GRAPH, root, testRoot, playId: play.play.playId, triggerId: 'test.live-ready', eventId: 'live-scene-event-1' };
    const first = await injectPlayToTest(input);
    const second = await injectPlayToTest(input);
    if (!first.ok || !second.ok || first.runId !== second.runId || first.status !== 'done') {
      return simWorldFailure('synthetic test injection was not idempotent', JSON.stringify({ first, second }));
    }
    const operating = await injectPlayToTest({ ...input, testRoot: prodInstanceRoot() });
    if (operating.ok || !operating.error.includes('active isolated test universe')) {
      return simWorldFailure('operating-universe injection was accepted without the synthetic boundary', JSON.stringify(operating));
    }

    ctx.recorder.event('live-first-fire.policy', {
      windowMs: WINDOW_MS,
      firstFiring: 'held-then-approved',
      externalEffectConfirmation: REQUIRED_POLICY.externalEffectConfirmation,
      rollbackReceipt: REQUIRED_POLICY.rollbackReceipt,
      injection: 'synthetic-test-only',
      duplicateDisposition: 'same-run',
    });
    return { ok: true };
  },
}];
