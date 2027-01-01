// FLEET-BATCH-SLOT-WAIT-REMEASURE (0.4.12 P0) — replay of 12-11 07:59 on minim5: 12 goals reach an 18-core host whose load1 is
// still 16 because the previous batch's capsules just ended. The repo policy's gate reserve (4 cores) leaves 18 − 4 − 16 < 1 CPU
// slot. The old one-shot measure refused all 12 «no slot»; the batch now waits, re-measures as the load falls to 11 (3 slots),
// starts 3 lanes, and those runners carry the other 9. Each running capsule adds ~6.5 load (12-11 measurement: 6 capsules → load
// 41 on minim5), so the host never shows more room while they run.
// Done when: the replay with the repo policy ends 12 done with at most 3 at once and no refusal · the same replay without
// slot_wait (the old behaviour) refuses all 12 «no-slot» · a host that never frees room ends every goal «slot-timeout».
import { simCli } from '../../in-process-cli.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { fleetBatchEnvelopeLines } from '../../../worker/fleet-batch-cli-summary.js';
import { batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchHost, type FleetBatchPolicy, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

// 출처: 12-11 07:59 minim5 incident — 18 cores · load1 16 at batch start · 11 a minute later · ~6.5 load per running capsule
const CORES = 18;
const LOAD_AT_START = 16;
const LOAD_AFTER = 11;
const LOAD_PER_CAPSULE = 6.5;
const GOALS = 12;
// a capsule outlives several re-measure ticks (400 polls), as a real one (tens of minutes) outlives the 60 s tick
const COLLECTS = 400;

export interface SlotWaitReplay { readonly states: readonly string[]; readonly refusals: readonly (string | undefined)[]; readonly peak: number; readonly spawned: number; readonly remeasures: number; readonly lines: readonly string[] }

export async function replaySlotWait(policy: FleetBatchPolicy, opts: { readonly neverFrees?: boolean; readonly root?: string } = {}): Promise<SlotWaitReplay> {
  let t = Date.parse('2026-12-10T22:59:00Z');
  let running = 0; let peak = 0; let spawned = 0; let remeasures = 0; let seq = 0;
  const ticks = new Map<string, number>();
  // 출처: minim5 64 GiB · ~48 GiB available at 07:59 (RAM never the limit in this incident — CPU was)
  const host = (load1: number): BatchHost => ({ hostname: 'minim5', totalRamMb: 65536, freeRamMb: 49152, cpus: CORES, load1 });
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn() {
      const id = `w${++seq}`; ticks.set(id, COLLECTS); spawned += 1; running += 1; peak = Math.max(peak, running);
      return { ok: true, workerId: id, driver: 'child-harness', selection: null };
    },
    async collect(id) {
      const left = (ticks.get(id) ?? 1) - 1; ticks.set(id, left);
      if (left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: 'working', cleanup: null };
      running -= 1;
      return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const r = await runFleetBatch({
    goals: Array.from({ length: GOALS }, (_, i) => ({ id: `g${i + 1}`, goal: `goal ${i + 1}` })), kind: 'child-harness', fleet, policy,
    host: host(LOAD_AT_START), hqHost: null,
    remeasureHost: () => { remeasures += 1; return host((opts.neverFrees ? LOAD_AT_START : LOAD_AFTER) + LOAD_PER_CAPSULE * running); },
    now: () => t, sleep: async (ms) => { t += ms; },
  });
  const root = opts.root;
  const lines = !root ? [] : fleetBatchEnvelopeLines(r.envelopes, () => {
    const now = new Date(t);
    const ledgerPath = join(root, 'slot-world.jsonl');
    recordWorldEvents([['east', 'hand', 'healthy'], ['offline', 'hand', 'offline'], ['gate', 'gate', 'healthy']].map(([host, role, health]) => ({
      event: 'world-actor', at: now.toISOString(), by: 'loop:guardian',
      actor: { id: 'host:' + host, kind: 'host', mode: 'owner', registered: true, host: host!, owner: 'RES',
        meta: { roles: [role], health, ncpu: 8, load1: host === 'east' ? 4 : 0, memAvailGb: 32, factsAt: now.toISOString() } },
    })), ledgerPath);
    const facts = resourceFacts({ ledgerPath, policyFile: join(root, 'slot-policy.json'), now });
    return batchRemoteRoom('minim5', policy, { facts, stateRoot: root, now });
  });
  return { lines, states: r.envelopes.map((e) => e.state), refusals: r.envelopes.map((e) => e.refusal), peak, spawned, remeasures };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-SLOT-WAIT-REMEASURE',
  title: 'A batch that finds no CPU slot waits and re-measures instead of refusing every goal (12-11 07:59 minim5 replay)',
  async run(ctx) {
    const policy = loadFleetBatchPolicy();
    if (!policy.slotWait) return { ok: false, reason: 'worker-fleet.yaml batch.slot_wait missing', diff: JSON.stringify(policy) };
    const now = await replaySlotWait(policy, { root: ctx.universeRoot });
    const { slotWait: _drop, ...oneShot } = policy;
    const old = await replaySlotWait(oneShot);
    const starved = await replaySlotWait(policy, { neverFrees: true, root: ctx.universeRoot });
    ctx.recorder.event('fleet.batch.slot-wait', { now, old, starved });
    const okNow = now.states.every((s) => s === 'done') && now.spawned === GOALS && now.peak === 3 && now.remeasures > 0 && now.lines.filter(line => line.includes('[refused]')).length === 0;
    const okOld = old.states.every((s) => s === 'refused') && old.refusals.every((r) => r === 'no-slot') && old.spawned === 0;
    const okStarved = starved.states.every((s) => s === 'refused') && starved.refusals.every((r) => r === 'slot-timeout') && starved.spawned === 0
      && starved.remeasures === 19 && starved.lines.length === 2 && starved.lines[0]?.startsWith('  [refused] ')
      && starved.lines[1] === '  Next host: east';
    if (!okNow || !okOld || !okStarved) return { ok: false, reason: 'slot wait does not replace the one-shot refusal', diff: JSON.stringify({ now, old, starved }) };
    // Dry runs are snapshots. Sample both ends of the same load trace in isolated tree CLI processes.
    const root = ctx.universeRoot;
    const tree = join(import.meta.dir, '../../../..');
    const goals = join(root, 'slot-goals.json');
    const proof = { kind: 'test', ref: 'src/worker/fleet-batch.test.ts', status: 'exists' };
    const goal = { goal: 'Check CPU slot recovery', files: ['src/worker/fleet-batch.test.ts'], contract: {
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Launch after CPU recovery', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'CPU remains busy', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Plan after load decays', proof: { kind: 'sim', ref: 'fleet/FLEET-BATCH-SLOT-WAIT-REMEASURE', status: 'exists', driver: 'real' } }],
    } };
    const preload = join(root, 'slot-host.ts');
    writeFileSync(preload, `
      import { spyOn } from 'bun:test';
      import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))};
      import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))};
      spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: 'hq', remote: () => false });
      spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'minim5', cpus: 18, load1: Number(process.env.SIM_LOAD),
        totalRamMb: 65536, freeRamMb: 49152 });
    `);
    // RAIL-CANARY-SHORT: one probe goal has a seat on a busy host. Two goals are ordinary work and wait.
    const words = { ...goal, goal: 'Say what the file holds', files: [], verb: 'research', deliverable: 'data' };
    for (const [load, cpu, sent, seat, kind] of [[16, 0, [goal], false], [11, 3, [goal], true], [16, 0, [{ ...goal, probe: true }], true],
      [16, 0, [{ ...goal, probe: true }, { ...goal, goal: 'A second goal', files: ['src/worker/fleet-batch-slot-wait.test.ts'], probe: true }], false],
      // WORDS-DO-NOT-WAIT-FOR-A-CORE: a body that reads and answers has a seat on a busy host, of either kind; one goal of code beside it makes the batch wait.
      [16, 0, [words], true], [16, 0, [words], true, 'subagent'], [16, 0, [words, { ...goal, goal: 'A second goal', files: ['src/worker/fleet-batch-slot-wait.test.ts'] }], false]] as const) {
      writeFileSync(goals, JSON.stringify(sent));
      const cli = await simCli(['fleet', 'batch', '--goals-file', goals, '--dry-run', '--json', ...(kind ? ['--kind', kind] : [])], {
        mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
        env: { BUN_OPTIONS: `--preload ${preload}`, SIM_LOAD: String(load) },
      });
      if (cli.exitCode !== 0) return { ok: false, reason: 'tree CLI dry run failed', diff: cli.stderr + cli.stdout };
      const snapshot = JSON.parse(cli.stdout);
      ctx.recorder.event('fleet.batch.dry-run', { load, cpu: snapshot.plan.slots.cpuSlots, envelopes: snapshot.envelopes });
      if ((!kind && snapshot.plan.slots.cpuSlots !== cpu) || (snapshot.plan.slots.slots > 0) !== seat || snapshot.envelopes.length !== sent.length || snapshot.envelopes[0].state !== 'planned')
        return { ok: false, reason: 'dry run must plan one goal without refusal', diff: cli.stdout };
    }
    return { ok: true };
  },
}];
