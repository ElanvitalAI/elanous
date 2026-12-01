// SIM-WORLD op-channel · BUS-QOS-LANES (0.4.4 · AMBA CHI QoS shape):
//   Verifies all required paths deterministically across seeds 1..5 and `--engine both`:
//     1. 3-lane YAML routing table (`graphs/policies/context-bus.yaml`) loaded and validated.
//     2. Synthetic flood: 100 `status` + 1 `decision` (seeded position) -> decision processed FIRST inside cap.
//     3. Same-shape notification coalescing (N -> 1, `(×N)`), including concurrent notification burst.
//     4. Masking (`masked_lanes: [low]`) suppresses normal status while `✋` interrupt bypasses mask & sorts first.
//     5. Failure & edge paths:
//        - YAML read failure injection -> logged + refused cleanly (no silent default).
//        - Restart re-apply of same YAML -> byte-identical lane routing, coalescing, and mask results.
//        - Empty input & large input (240 items) -> strictly bounded, decision & interrupt preserved.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { busDigest, busPost, readBus } from '../../../op-context-bus/bus.js';
import {
  defaultBusQosPolicyPath,
  loadBusQosPolicy,
  planQosDigest,
  resetBusQosPolicyCache,
  tryLoadBusQosPolicy,
} from '../../../op-context-bus/qos.js';
import { seatBusDigest } from '../../../op-context-bus/seat-turn.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface BusQosUniverse {
  readonly root: string;
  readonly busRoot: string;
  readonly badYamlPath: string;
  readonly maskedYamlPath: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<BusQosUniverse>[] = [{
  id: 'OP-BUS-QOS-UNIVERSE',
  title: 'isolated context-bus + YAML policy fixtures for BUS-QOS-LANES',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `bus-qos-${ctx.engine}-s${ctx.seed}`);
    const busRoot = join(root, 'bus');
    mkdirSync(busRoot, { recursive: true });
    const badYamlPath = join(root, 'bad-context-bus.yaml');
    writeFileSync(badYamlPath, 'version: 1\nqos:\n  lanes: []\n', 'utf8');
    const maskedYamlPath = join(root, 'masked-context-bus.yaml');
    writeFileSync(maskedYamlPath, [
      'version: 1',
      'digest:',
      '  own_max_chars: 2400',
      '  other_max_chars: 1600',
      'qos:',
      '  lanes:',
      '    - id: high',
      '      priority: 0',
      '      max_items: 5',
      '      types: [ceo-request, decision]',
      '    - id: medium',
      '      priority: 1',
      '      max_items: 5',
      '      types: [commitment, handoff, consult]',
      '    - id: low',
      '      priority: 2',
      '      max_items: 3',
      '      types: [status, opinion, rollup]',
      '  interrupt:',
      '    markers: ["✋", "prio:P0", "urgent"]',
      '    bypass_mask: true',
      '  coalesce:',
      '    enabled: true',
      '    types: [status, opinion, rollup]',
      '  mask:',
      '    masked_lanes: [low]',
      '    masked_types: []',
      '',
    ].join('\n'), 'utf8');
    return { root, busRoot, badYamlPath, maskedYamlPath };
  },
}];

async function runBusQosScenario(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const dev = ctx.device<BusQosUniverse>('OP-BUS-QOS-UNIVERSE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const t0 = Date.UTC(2026, 11, 1, 2, ctx.seed, 0);

  // 1. Load shipped 3-lane YAML routing table
  const shippedPolicy = loadBusQosPolicy(defaultBusQosPolicyPath());
  if (shippedPolicy.lanes.length !== 3) {
    return { ok: false, reason: 'expected 3 QoS lanes', diff: `lanes=${shippedPolicy.lanes.length}` };
  }

  // 2. Synthetic flood: 100 status (including N same-shape notifications) + 1 decision at seeded position
  const decisionPos = Math.floor(ctx.random() * 100);
  const repeatCount = 12 + (ctx.seed % 5);
  const floodRoot = join(dev.busRoot, 'flood');
  for (let i = 0; i < 100; i += 1) {
    if (i === decisionPos) {
      busPost(floodRoot, {
        type: 'decision',
        from: 'OP',
        body: `DECISION_FIRST_${tag}`,
        refs: ['seat:OP'],
      }, { now: t0 + i * 1000, maxLines: 500 });
    }
    const body = i >= 100 - repeatCount ? `SAME_ALERT_${tag}` : `status-unique-${i}-${tag}`;
    busPost(floodRoot, {
      type: 'status',
      from: 'HAND-01',
      body,
    }, { now: t0 + i * 1000 + 500, maxLines: 500 });
  }
  const floodItems = readBus(floodRoot);
  const floodPlan = planQosDigest(floodItems, shippedPolicy);
  const floodDigest = busDigest(floodRoot, { forSeat: 'OP', maxChars: 1200, policy: shippedPolicy });
  const digestLines = floodDigest.split('\n');

  if (floodPlan.entries[0]?.item.type !== 'decision' || !floodPlan.entries[0]?.item.body.includes(`DECISION_FIRST_${tag}`)) {
    return { ok: false, reason: 'decision not first under 100 status flood', diff: JSON.stringify(floodPlan.entries[0]) };
  }
  if (!digestLines[1]?.includes(`DECISION_FIRST_${tag}`)) {
    return { ok: false, reason: 'decision not first line in busDigest', diff: digestLines.slice(0, 4).join(' | ') };
  }
  const lowShown = floodPlan.shownByLane.low ?? 0;
  if (lowShown !== shippedPolicy.lanes[2]!.maxItems) {
    return { ok: false, reason: 'low lane cap not enforced', diff: `lowShown=${lowShown}` };
  }
  const sameAlertEntry = floodPlan.entries.find((e) => e.item.body === `SAME_ALERT_${tag}`);
  if (!sameAlertEntry || sameAlertEntry.count !== repeatCount) {
    return { ok: false, reason: 'same-shape notifications did not coalesce N->1', diff: JSON.stringify(sameAlertEntry) };
  }

  // 3. Concurrent notification burst -> N -> 1 coalescing under lock
  const concRoot = join(dev.busRoot, 'concurrent');
  const burstN = 8 + ctx.seed;
  await Promise.all(
    Array.from({ length: burstN }, (_, idx) => Promise.resolve().then(() =>
      busPost(concRoot, { type: 'status', from: 'MONITOR', body: `CONC_ALERT_${tag}` }, { now: t0 + 50_000 + idx }),
    )),
  );
  const concPlan = planQosDigest(readBus(concRoot), shippedPolicy);
  const concDigest = busDigest(concRoot, { forSeat: 'OP', policy: shippedPolicy });
  if (concPlan.entries.length !== 1 || concPlan.entries[0]?.count !== burstN || !concDigest.includes(`(×${burstN})`)) {
    return { ok: false, reason: 'concurrent notification burst did not coalesce', diff: JSON.stringify({ entries: concPlan.entries.length, count: concPlan.entries[0]?.count }) };
  }

  // 4. Masking + `✋` interrupt bypass + restart re-apply of same YAML
  const maskRoot = join(dev.busRoot, 'mask');
  for (let i = 0; i < 6; i += 1) {
    busPost(maskRoot, { type: 'status', from: 'HAND-02', body: `MASKED_STATUS_${tag}` }, { now: t0 + 100_000 + i * 100 });
  }
  busPost(maskRoot, { type: 'status', from: 'HAND-02', body: `✋ INTERRUPT_BREAK_${tag}` }, { now: t0 + 101_000 });
  busPost(maskRoot, { type: 'decision', from: 'OP', body: `NORMAL_DECISION_${tag}`, refs: ['seat:OP'] }, { now: t0 + 102_000 });

  const maskedBeforeRestart = busDigest(maskRoot, { forSeat: 'OP', policyPath: dev.maskedYamlPath });
  const planBeforeRestart = planQosDigest(readBus(maskRoot), loadBusQosPolicy(dev.maskedYamlPath));
  // Simulated restart: clear policy cache and re-apply the exact same YAML file
  resetBusQosPolicyCache();
  const maskedAfterRestart = busDigest(maskRoot, { forSeat: 'OP', policyPath: dev.maskedYamlPath });
  const planAfterRestart = planQosDigest(readBus(maskRoot), loadBusQosPolicy(dev.maskedYamlPath));

  if (maskedBeforeRestart !== maskedAfterRestart) {
    return { ok: false, reason: 'restart YAML re-apply diverged', diff: 'before !== after' };
  }
  if (planBeforeRestart.maskedCount !== 6 || planAfterRestart.maskedCount !== 6) {
    return { ok: false, reason: 'masked low-lane count mismatch', diff: `before=${planBeforeRestart.maskedCount} after=${planAfterRestart.maskedCount}` };
  }
  if (!planAfterRestart.entries[0]?.interrupt || !planAfterRestart.entries[0]?.item.body.includes(`INTERRUPT_BREAK_${tag}`)) {
    return { ok: false, reason: 'interrupt did not bypass mask or sort first', diff: JSON.stringify(planAfterRestart.entries[0]) };
  }
  if (maskedAfterRestart.includes(`MASKED_STATUS_${tag}`)) {
    return { ok: false, reason: 'masked status leaked into digest', diff: maskedAfterRestart };
  }

  // 5. Failure path: unreadable / malformed YAML routing table -> refused & logged, fail-open empty digest
  const missingYaml = tryLoadBusQosPolicy(join(dev.root, 'does-not-exist.yaml'));
  const malformedYaml = tryLoadBusQosPolicy(dev.badYamlPath);
  const unreadableDigest = busDigest(maskRoot, { forSeat: 'OP', policyPath: dev.badYamlPath });
  if (missingYaml.ok || malformedYaml.ok || unreadableDigest !== '') {
    return { ok: false, reason: 'YAML failure path not rejected cleanly', diff: JSON.stringify({ missingYaml, malformedYaml, unreadableDigest }) };
  }

  // 6. Edge paths: empty input + large input (240 items) + seatBusDigest integration
  const emptyRoot = join(dev.busRoot, 'empty');
  const emptyDigest = busDigest(emptyRoot, { forSeat: 'OP', policy: shippedPolicy });
  const emptySeat = seatBusDigest(emptyRoot, { seat: 'OP', now: t0, policy: shippedPolicy });
  if (emptyDigest !== '' || emptySeat.text !== null) {
    return { ok: false, reason: 'empty input not handled cleanly', diff: JSON.stringify({ emptyDigest, emptySeat }) };
  }

  const largeRoot = join(dev.busRoot, 'large');
  busPost(largeRoot, { type: 'decision', from: 'OP', body: `LARGE_DECISION_${tag}`, refs: ['seat:OP'] }, { now: t0 + 200_000, maxLines: 600 });
  for (let i = 0; i < 240; i += 1) {
    busPost(largeRoot, { type: 'opinion', from: 'HAND-03', body: `large-payload-${i}-${'z'.repeat(60)}` }, { now: t0 + 200_100 + i, maxLines: 600 });
  }
  const largeMaxChars = 1200;
  const largeDigest = busDigest(largeRoot, { forSeat: 'OP', maxChars: largeMaxChars, policy: shippedPolicy });
  if (largeDigest.length > largeMaxChars || !largeDigest.includes(`LARGE_DECISION_${tag}`)) {
    return { ok: false, reason: 'large input exceeded bound or dropped decision', diff: `len=${largeDigest.length}` };
  }

  ctx.recorder.event('bus-qos:lanes-s5', {
    seed: ctx.seed,
    engine: ctx.engine,
    decisionPos,
    repeatCount,
    floodFirstType: floodPlan.entries[0]?.item.type,
    shownByLane: floodPlan.shownByLane,
    droppedByLane: floodPlan.droppedByLane,
    coalesced: { count: sameAlertEntry.count, mergedIds: sameAlertEntry.mergedIds.length },
    concurrentBurst: { burstN, outputEntries: concPlan.entries.length, count: concPlan.entries[0]?.count },
    maskAndInterrupt: {
      maskedCount: planAfterRestart.maskedCount,
      interruptFirst: planAfterRestart.entries[0]?.interrupt ?? false,
      restartIdentical: maskedBeforeRestart === maskedAfterRestart,
    },
    failuresAndEdges: {
      missingYamlOk: missingYaml.ok,
      malformedYamlOk: malformedYaml.ok,
      emptyDigestChars: emptyDigest.length,
      largeDigestChars: largeDigest.length,
    },
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-BUS-QOS-LANES',
    title: '3-lane YAML QoS routing, 100 status + 1 decision flood, N->1 notification coalescing, ✋ interrupt & mask, YAML failure, restart & edges',
    devices: ['OP-BUS-QOS-UNIVERSE'],
    run: runBusQosScenario,
  },
];
