// PROMISE-KEPT-MACHINE-LIFECYCLE-SCALE-OUT — MACHINE-LIFECYCLE-SCALE-OUT promise kept through shipped entry
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { freeName } from '../../../res-graphs/machine-scale.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { healing } from '../../../res-graphs/supply-value.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { scene as existingScaleOutScene } from './GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF.js';

type LedgerRow = { step: string; outcome: string; fresh?: string };

function recordJustification(d: SpotDeps, root: string, host: string, workKind: string) {
  recordWorldEvents([{
    event: 'world-actor',
    by: 'GUARDIAN',
    at: d.now.toISOString(),
    actor: {
      kind: 'vm',
      id: 'vm:' + host,
      host,
      mode: 'owner',
      meta: {
        justification: {
          workKind,
          spotUnfitReason: 'non-resumable writer',
          majorReason: 'local repair',
          reviewDate: '2026-12-16',
        },
      },
    },
  }], resourceLedgerPath(root));
}

async function runShippedCase(
  root: string,
  opts: {
    stage: 'test' | 'land';
    queueDepth: number;
    roomAll: number;
    buyFixed: 0 | 1;
    monthSpendUsd?: number;
    maxFixedGate?: number;
    occupiedAws?: string[];
    useShippedBuyFixedDefault?: boolean;
  },
) {
  const calls: string[] = [];
  const provisionedNames: string[] = [];
  const w = spotWorld(root, {
    monthSpendUsd: opts.monthSpendUsd ?? 0,
    stageSlots: () => ({
      stages: {
        [opts.stage]: {
          queueDepth: opts.queueDepth,
          localRoom: 0,
          lane: { roomAll: opts.roomAll },
        },
      },
    }),
  });
  try {
    const bounds = {
      buy_fixed: opts.buyFixed,
      max_fixed_gate: opts.maxFixedGate ?? 3,
      max_fixed_test_shard: 3,
      max_fixed: 5,
      cooldown_min: 5,
      demand_threshold: 1,
    };
    for (const [key, value] of Object.entries(bounds)) {
      if (key === 'buy_fixed' && opts.useShippedBuyFixedDefault) continue;
      const r = await setOpsValue(
        { key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'SimKit promise check' },
        { stateRoot: root },
      );
      if (!r.ok) throw Error(r.error);
    }

    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results: [] }));
    healing(root, 'recovering', 'capability-restore', new Date(+w.now + 7_200_000));

    const occupied = opts.occupiedAws ?? [];
    const hosts: HostFact[] = [
      {
        host: 'recovering',
        roles: ['gate', 'test-shard'],
        paid: false,
        paidApproved: false,
        hq: false,
        health: 'unhealthy',
        priority: 1,
        ncpu: null,
        note: null,
        source: 'ledger',
        readiness: { verdict: 'not-ready', failed: ['base'], at: w.now.toISOString() },
      },
      ...occupied.map((host): HostFact => ({
        host,
        roles: ['gate', 'test-shard'],
        paid: true,
        paidApproved: true,
        hq: false,
        health: 'healthy',
        priority: 1,
        ncpu: null,
        note: null,
        source: 'ledger',
        readiness: { verdict: 'ready', failed: [], at: w.now.toISOString() },
      })),
    ];

    const deps = (): SpotDeps => ({
      ...w.deps(),
      machineScale: {
        stateRoot: root,
        world: () => ({ hosts }),
        doors: (name, roles) => ({
          async provision() {
            provisionedNames.push(name);
            calls.push('provision ' + roles.join());
            return name;
          },
          async join() { calls.push('join'); },
          async verify() { calls.push('verify'); return true; },
          live() { calls.push('live'); },
          withdraw() { calls.push('withdraw'); },
          busy: () => false,
          retire() { calls.push('retire'); },
          async deleteDevice() {},
          async terminate() {},
          async reuse() {},
          escalate(reason) { calls.push('escalate:' + reason); },
        }),
      },
    });

    const d = deps();
    const offer = [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.market === 'on-demand' && o.imageFamily)!;
    const expectedName = freeName(offer.provider, new Set(['recovering', ...occupied]));
    recordJustification(d, root, expectedName, opts.stage);

    const factsResult = await runSpotNode('facts', d);
    assert.equal(factsResult.outcome, 'ok');
    const triggerResult = await machineTrigger(
      { input: { stage: 'live', vars: { stateRoot: root } } },
      false,
      d,
      () => hosts,
    );
    assert.equal(triggerResult.outcome, 'ok');

    const ledgerPath = join(root, 'machine-lifecycle/ledger.jsonl');
    const rows = readFileSync(ledgerPath, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as LedgerRow);
    return { calls, provisionedNames, expectedName, rows };
  } finally {
    w.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-MACHINE-LIFECYCLE-SCALE-OUT',
    title: 'MACHINE-LIFECYCLE-SCALE-OUT promise kept through shipped entry',
    async run(ctx) {
      try {
        // E1: Everything that GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF checks today still holds.
        const existing = await existingScaleOutScene(join(ctx.universeRoot, 'existing'));
        ctx.recorder.event('scale-out.existing', { cases: Object.keys(existing).length });
        assert.deepEqual(existing.gate, ['provision gate', 'join', 'verify', 'live']);
        assert.deepEqual(existing.shard, ['provision test-shard', 'join', 'verify', 'live']);
        assert.deepEqual(existing.off, ['buying a fixed machine is off']);

        // U1: Shipped default buy_fixed=0 denies scale-out with zero provisions; ops-values ledger buy_fixed=1 authorizes it.
        const defaultOff = await runShippedCase(join(ctx.universeRoot, 'u1-default-off'), {
          stage: 'test',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 0,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.default-off', defaultOff);
        assert.deepEqual(defaultOff.provisionedNames, []);
        assert.deepEqual(defaultOff.calls, ['escalate:buying a fixed machine is off']);
        assert.deepEqual(
          defaultOff.rows.filter(r => r.step === 'decide').map(r => r.outcome),
          ['keep'],
        );

        // U1 also exercises the unmodified shipped default, without an ops-values override.
        const shippedDefault = await runShippedCase(join(ctx.universeRoot, 'u1-shipped-default'), {
          stage: 'test',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 0,
          useShippedBuyFixedDefault: true,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.shipped-default', shippedDefault);
        assert.deepEqual(shippedDefault.calls, ['escalate:buying a fixed machine is off']);
        assert.deepEqual(shippedDefault.provisionedNames, []);
        assert.deepEqual(shippedDefault.rows.filter(r => r.step === 'decide').map(r => r.outcome), ['keep']);

        // C1 (gate): excess gate demand within limits -> decide=scale-out, unused aws2, provision->enroll->live once, retire skipped.
        const gateOut = await runShippedCase(join(ctx.universeRoot, 'c1-gate'), {
          stage: 'test',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 1,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.c1-gate', gateOut);
        assert.deepEqual(gateOut.provisionedNames, ['aws2']);
        assert.deepEqual(gateOut.calls, ['provision gate', 'join', 'verify', 'live']);
        assert.equal(gateOut.calls.includes('retire'), false);
        assert.deepEqual(
          gateOut.rows.map(r => r.step),
          ['decide', 'provision', 'join', 'verify', 'live'],
        );
        assert.equal(gateOut.rows[0]?.outcome, 'scale-out');

        // C1 (test-shard): excess test-shard demand within limits -> decide=scale-out, unused aws2, provision->enroll->live once, retire skipped.
        const shardOut = await runShippedCase(join(ctx.universeRoot, 'c1-shard'), {
          stage: 'land',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 1,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.c1-shard', shardOut);
        assert.deepEqual(shardOut.provisionedNames, ['aws2']);
        assert.deepEqual(shardOut.calls, ['provision test-shard', 'join', 'verify', 'live']);
        assert.equal(shardOut.calls.includes('retire'), false);
        assert.deepEqual(
          shardOut.rows.map(r => r.step),
          ['decide', 'provision', 'join', 'verify', 'live'],
        );
        assert.equal(shardOut.rows[0]?.outcome, 'scale-out');

        // Sufficient ready capacity -> keep, 0 provisions.
        const keepRoom = await runShippedCase(join(ctx.universeRoot, 'c1-keep'), {
          stage: 'test',
          queueDepth: 1,
          roomAll: 1,
          buyFixed: 1,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.c1-keep', keepRoom);
        assert.deepEqual(keepRoom.provisionedNames, []);
        assert.deepEqual(keepRoom.calls, []);
        assert.deepEqual(
          keepRoom.rows.filter(r => r.step === 'decide').map(r => r.outcome),
          ['keep'],
        );

        // Budget limit exceeded -> escalate, 0 provisions.
        const budgetCap = await runShippedCase(join(ctx.universeRoot, 'c1-budget'), {
          stage: 'test',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 1,
          monthSpendUsd: 1e6,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.c1-budget', budgetCap);
        assert.deepEqual(budgetCap.provisionedNames, []);
        assert.deepEqual(budgetCap.calls, ['escalate:monthly budget']);
        assert.deepEqual(
          budgetCap.rows.filter(r => r.step === 'decide').map(r => r.outcome),
          ['keep'],
        );

        // Fixed-VM limit reached -> escalate, 0 provisions.
        const vmCap = await runShippedCase(join(ctx.universeRoot, 'c1-vm-cap'), {
          stage: 'test',
          queueDepth: 3,
          roomAll: 1,
          buyFixed: 1,
          maxFixedGate: 1,
          occupiedAws: ['aws1'],
        });
        ctx.recorder.event('scale-out.c1-vm-cap', vmCap);
        assert.deepEqual(vmCap.provisionedNames, []);
        assert.deepEqual(vmCap.calls, ['escalate:fixed VM cap']);
        assert.deepEqual(
          vmCap.rows.filter(r => r.step === 'decide').map(r => r.outcome),
          ['keep'],
        );

        ctx.recorder.event('simkit.metric', {
          tasks: 6,
          completed: 6,
          hints: 0,
          calls: 6,
          costUsd: 0,
          timeMs: 0,
        });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(`expected all scale-out scene checks to pass; observed: ${message}`, message);
      }
    },
  },
];
