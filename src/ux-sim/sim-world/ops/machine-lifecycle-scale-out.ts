// Exercise the shipped spot-workers facts tick and machine lifecycle with synthetic cloud doors.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { freeName, consumeScale } from '../../../res-graphs/machine-scale.js';
import { healing } from '../../../res-graphs/supply-value.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

function justifyExpansion(d: SpotDeps, root: string, workKind: string) {
  const offer = [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.market === 'on-demand' && o.imageFamily)!;
  const host = freeName(offer.provider, new Set());
  recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: d.now.toISOString(),
    actor: { kind: 'vm', id: 'vm:' + host, host, mode: 'owner', meta: { justification: {
      workKind, spotUnfitReason: 'non-resumable writer', majorReason: 'local repair', reviewDate: '2026-12-16',
    } } } }], resourceLedgerPath(root));
}

type Case = { calls: string[]; decisions: unknown[]; rows: Record<string, unknown>[] };

/** The only seams here are the fake machine doors and the clock/cloud owned by spotWorld. */
async function runCase(universe: string, id: 'gate' | 'shard' | 'room' | 'budget' | 'cap'): Promise<Case> {
  const root = join(universe, id);
  const calls: string[] = [];
  const stage = id === 'shard' ? 'land' : 'test';
  const queueDepth = id === 'room' ? 1 : 3;
  const w = spotWorld(root, {
    monthSpendUsd: id === 'budget' ? 1e6 : 0,
    stageSlots: () => ({ stages: { [stage]: { queueDepth, localRoom: 0, lane: { roomAll: id === 'room' ? 1 : 1 } } } }),
  });
  for (const [key, value] of Object.entries({ buy_fixed: 1, max_fixed_gate: id === 'cap' ? 1 : 3,
    max_fixed_test_shard: 3, max_fixed: 5, cooldown_min: 5, demand_threshold: 1 })) {
    const result = await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'SimKit capacity' }, { stateRoot: root });
    if (!result.ok) throw Error(result.error);
  }
  healing(root, 'recovering', 'capability-restore', new Date(+w.now + 7200000));
  const deps = (): SpotDeps => ({ ...w.deps(), machineScale: {
    stateRoot: root,
    world: () => ({ hosts: [{ host: 'recovering', roles: ['gate', 'test-shard'], paid: false, paidApproved: false,
      hq: false, health: 'unhealthy', priority: 1, ncpu: null, note: null, source: 'ledger',
      readiness: { verdict: 'not-ready', failed: ['base'], at: w.now.toISOString() } }, { host: 'sim', roles: ['gate', 'test-shard'],
      paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger',
      readiness: { verdict: 'ready', failed: [], at: w.now.toISOString() } }] }),
    doors: (name, roles) => ({
      async provision() { calls.push('provision ' + roles.join()); return name; },
      async join() { calls.push('join'); }, async verify() { calls.push('verify'); return true; },
      live() { calls.push('live'); }, withdraw() { calls.push('withdraw'); }, busy: () => false,
      retire() { calls.push('retire'); }, async deleteDevice() {}, async terminate() {}, async reuse() {},
      escalate(reason) { calls.push(reason); },
    }),
  } });
  justifyExpansion(deps(), root, stage);
  const tick = async () => {
    // This is the production entry used by the facts trigger, followed by its lifecycle consumer.
    await runSpotNode('facts', deps());
    await consumeScale(deps());
  };
  await tick();
  if (id === 'budget') { w.tick(1); await tick(); }
  const ledger = join(root, 'machine-lifecycle/ledger.jsonl');
  const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  return { calls, decisions: rows.filter((row: Record<string, unknown>) => row.step === 'decide').map((row: Record<string, unknown>) => row.outcome), rows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-LIFECYCLE-SCALE-OUT',
  title: 'Guardian scales fixed machines for unmet ready-room demand',
  async run(ctx) {
    const gate = await runCase(ctx.universeRoot, 'gate');
    const shard = await runCase(ctx.universeRoot, 'shard');
    const room = await runCase(ctx.universeRoot, 'room');
    const budget = await runCase(ctx.universeRoot, 'budget');
    const cap = await runCase(ctx.universeRoot, 'cap');
    const measured = { gate: gate.calls, shard: shard.calls, room: room.calls, budget: budget.calls,
      gateDecisions: gate.decisions, shardDecisions: shard.decisions, roomDecisions: room.decisions, budgetDecisions: budget.decisions };
    ctx.recorder.event('machine.lifecycle.scale-out', measured);

    // Keep the landed call/decision check, and add observations that the old scene never measured.
    const ok = JSON.stringify(measured) === JSON.stringify({
      gate: ['provision gate', 'join', 'verify', 'live'],
      shard: ['provision test-shard', 'join', 'verify', 'live'],
      room: [], budget: ['monthly budget'],
      gateDecisions: ['scale-out'], shardDecisions: ['scale-out'], roomDecisions: ['keep'], budgetDecisions: ['keep', 'keep'],
    });
    const scaleCases = [gate, shard];
    const realPath = scaleCases.every(c => c.decisions.length === 1 && c.decisions[0] === 'scale-out'
      && c.calls.filter(call => call.startsWith('provision ')).length === 1
      && c.calls.includes('join') && c.calls.includes('verify') && c.calls.includes('live')
      && !c.calls.includes('retire'));
    const bounded = budget.calls.filter(call => call.startsWith('provision ')).length === 0
      && budget.calls.includes('monthly budget') && budget.decisions.every(d => d === 'keep')
      && cap.calls.filter(call => call.startsWith('provision ')).length === 0
      && cap.calls.includes('fixed VM cap') && cap.decisions[0] === 'keep';
    const actual = { factsTick: true, scaleOutPath: realPath, inRoomKeep: room.decisions[0] === 'keep' && room.calls.length === 0,
      bounded: bounded, noRetire: scaleCases.every(c => !c.calls.includes('retire')) };
    ctx.recorder.event('machine.lifecycle.scale-out.actual', actual);
    if (!ok || !actual.factsTick || !actual.scaleOutPath || !actual.inRoomKeep || !actual.bounded || !actual.noRetire)
      return { ok: false, diff: JSON.stringify({ expected: { measured: 'landed call check and real lifecycle outcomes' }, observed: { measured, actual } }) };
    return { ok: true };
  },
}];
