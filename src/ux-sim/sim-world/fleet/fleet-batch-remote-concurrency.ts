import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { decomposeIfReady, loadFleetBatchPolicy, planFleetBatch, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-REMOTE-CONCURRENCY',
  title: 'A CPU-full coordinator finishes two long goals together on a ledger hand',
  async run(ctx) {
    const pack = new URL('../../worlds/packs/fleet/fleet-batch-remote-concurrency.yaml', import.meta.url);
    const { hand, coordinator, ncpu, load1, memAvailGb, durationMin, deadlineMin, slots } = parse(readFileSync(pack, 'utf8')).fixture;
    const now = new Date('2026-12-17T00:00:00Z');
    const ledgerPath = join(ctx.universeRoot, 'world.jsonl');
    writeFileSync(ledgerPath, JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'loop:guardian',
      actor: { id: 'host:' + hand, kind: 'host', mode: 'owner', registered: true, host: hand, owner: 'RES',
        meta: { roles: ['hand'], health: 'healthy', ncpu, load1, memAvailGb, factsAt: now.toISOString() } },
    }) + '\n');
    const facts = resourceFacts({ ledgerPath, policyFile: join(ctx.universeRoot, 'policy.json'), now });
    const policy = loadFleetBatchPolicy();
    const room = (busy = false) => batchRemoteRoom(coordinator, policy, {
      facts: busy ? { ...facts, hosts: facts.hosts.map(h => ({ ...h, load1: ncpu })) } : facts,
      now, stateRoot: ctx.universeRoot,
    });
    const host = { hostname: coordinator, cpus: ncpu, load1: ncpu, totalRamMb: null, freeRamMb: memAvailGb * 1024 };
    const goals = ['alpha', 'beta'].map(id => ({ id, goal: id, files: [id] }));
    let clock = 0;
    const minute = 60_000; // not-policy: minutes → ms
    const deadline = deadlineMin * minute;
    const starts: string[] = [];
    const unexpected = async (): Promise<never> => { throw new Error('unexpected local capsule'); };
    const input: RunFleetBatchInput = {
      goals, policy, host, kind: 'child-harness', remoteRoom: room(), now: () => clock, wallclockDeadlineAtMs: deadline,
      fleet: { spawn: unexpected, collect: unexpected, stop: unexpected },
      remote: {
        leaseMs: policy.pollMs, async ready(target) { return target === hand; },
        async run(target, goal) {
          starts.push(`${target}/${goal.id}@${clock / minute}`);
          const end = clock + durationMin * minute;
          // Dispatches started in the same turn share one virtual time interval.
          await Promise.resolve();
          clock = Math.max(clock, end);
          return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: goal.id!, workerId: target,
            state: end <= deadline ? 'done' : 'timeout', summary: String(end / minute), left: [] } };
        },
      },
    };
    if (input.remoteRoom!.slots[hand] !== slots) throw new Error(JSON.stringify(input.remoteRoom));
    const result = await runFleetBatch(input);
    const observed = { starts: [...starts], peak: result.maxConcurrent, minutes: clock / minute, states: result.envelopes.map(e => e.state) };
    ctx.recorder.event('fleet.remote.overlap', observed);
    if (result.plan.slots.cpuSlots !== 0 || result.maxConcurrent !== goals.length
      || clock !== durationMin * minute || clock >= deadline || result.envelopes.some(e => e.state !== 'done' || e.workerId !== hand)) {
      return { ok: false, reason: 'E1 ' + JSON.stringify(observed), diff: JSON.stringify(result.plan) };
    }
    clock = 0;
    starts.length = 0;
    const serial = await runFleetBatch({ ...input, goals: goals.map(g => ({ ...g, files: ['shared'] })) });
    if (serial.maxConcurrent !== 1 || clock !== goals.length * durationMin * minute) {
      return { ok: false, reason: 'C1 shared file overlapped', diff: JSON.stringify(starts) };
    }
    clock = 0;
    starts.length = 0;
    let walks = 0;
    const waiting = { ...input, remoteRoom: room(true), remeasureHost: () => host, sleep: async (ms: number) => { clock += ms; } };
    await decomposeIfReady(planFleetBatch(waiting), async () => { walks += 1; });
    const blocked = await runFleetBatch(waiting);
    const wait = { walks, starts, elapsedMin: clock / minute, summary: blocked.summary };
    ctx.recorder.event('fleet.remote.wait', wait);
    if (walks || starts.length || !clock || !blocked.summary.includes('waiting for room')
      || blocked.envelopes.some(e => e.refusal !== 'slot-timeout')) {
      return { ok: false, reason: 'E2 waiting must precede decomposition and launch', diff: JSON.stringify(wait) };
    }
    return { ok: true };
  },
}];
