// CAPTAIN-MAKES-ELANS-REST-C4 — a completed captain job leaves no working program for a resting Elan,
// and a life interrupted while a worker is running must not leave that worker behind.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import { recordWorking, workingHosts } from '../../../kit/elan-organ/captain-working.js';
import type { BatchEnvelope } from '../../../worker/fleet-batch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

export type CaptainRestCleanupReceipt = Readonly<{
  remainingPrograms: number;
  unreadableRecords: number;
}>;

export function captainRestCleanupReceipt(remaining: ReturnType<typeof workingHosts>): CaptainRestCleanupReceipt {
  return {
    remainingPrograms: Object.keys(remaining.hosts).length,
    unreadableRecords: remaining.unreadable.length,
  };
}

function envelope(id: string, goal: { readonly branch?: string }): BatchEnvelope {
  return {
    id,
    goal: 'rest C4',
    lane: 'rest-c4',
    workerId: id,
    state: 'done',
    summary: 'finished',
    left: [],
    pid: 123,
    selectedBrain: { name: 'codex:sim', model: 'codex:sim', provider: 'codex', billing: 'subscription' },
    answeredBy: [{ provider: 'codex', model: 'codex:sim' }],
    code: {
      kind: 'CODE', branch: goal.branch!, base: BASE, head: HEAD, files: ['changed.ts'],
      tests: { head: HEAD, command: 'bun test changed.ts', exitCode: 0, receipt: 'passed' },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS-REST-C4',
  title: 'Resting Elans leave no programs behind and interrupted Elans stop running workers',
  async run(ctx) {
    const workingDir = join(ctx.universeRoot, 'captain-working');
    mkdirSync(workingDir, { recursive: true });
    let runCount = 0;
    let releaseRuns!: () => void;
    const allRunning = new Promise<void>(resolve => { releaseRuns = resolve; });
    const source = { branch: 'captain', base: BASE };
    const git: NonNullable<CaptainCodePorts['git']> = (args) => {
      if (args[0] === 'ls-remote') return `${HEAD}\t${args[4]}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'changed.ts\0';
      return '';
    };
    const ports: CaptainCodePorts = {
      code: () => true,
      source: () => source,
      room: () => ({ slots: { workerA: 1, workerB: 1 }, skipped: [] }),
      localHost: 'captain',
      working: recordWorking(ctx.universeRoot, 'rest-c4-sim'),
      sleep: async () => {},
      git,
      remote: {
        leaseMs: 1,
        ready: async () => true,
        run: async (_host, goal) => {
          runCount += 1;
          if (runCount === 2) releaseRuns();
          await allRunning;
          return { state: 'finished' as const, envelope: envelope(goal.id!, goal) };
        },
      },
    };

    const start = captainCodeStart(async () => { throw new Error('CODE must use the remote door'); }, ports);
    const request = (id: string) => start({
      organ: 'captain', lease: id, template: 'code', goal: 'rest C4', brain: { model: 'codex:sim' },
      units: [{ id, verb: 'make', files: ['changed.ts'] }],
    } as never);
    const [first, second] = await Promise.all([request('elan-a'), request('elan-b')]);
    assert.equal(runCount, 2, 'both Elans entered the real captain CODE door');
    assert.equal('refused' in first, false);
    assert.equal('refused' in second, false);
    if ('refused' in first || 'refused' in second) throw new Error('unexpected refusal');
    await Promise.all([first.done, second.done]);

    const remaining = workingHosts(ctx.universeRoot, () => true);
    const cleanupReceipt = captainRestCleanupReceipt(remaining);
    assert.deepEqual(remaining.hosts, {}, 'no program remains on any host for a resting Elan');
    assert.deepEqual(remaining.unreadable, [], 'the cleanup record is readable or absent');
    assert.deepEqual(readdirSync(workingDir), [], 'the resting Elans have no captain-working program record');
    ctx.recorder.event('captain.rest.cleanup', { elans: 2, ...cleanupReceipt });

    try {
      for (const refuseStop of [false, true]) {
        const dir = join(ctx.universeRoot, refuseStop ? 'c4-refused' : 'c4'); mkdirSync(dir, { recursive: true });
        let clock = Date.parse('2026-12-03T05:00:00Z');
        const now = () => new Date(clock);
        const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
        const ledger = createElanLedger(join(dir, 'ledger'), now);
        const programs = new Set<string>();
        const stops: string[] = [];
        const driver: FleetDriver = {
          id: 'subagent',
          async spawn() { programs.add('worker-1'); return { ref: 'worker-1', registryId: 'organ:c4-worker-1', adopt: false }; },
          async collect() { return {}; },
          async stop(ref) { stops.push(ref); if (refuseStop) throw new Error('device unavailable'); programs.delete(ref); return 'stopped'; },
          async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
        };
        try {
          resetElanWorldCache();
          const root = resolve(import.meta.dir, '../../../..');
          const parsed = lintAgentDir(join(root, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(root, 'graphs/triggers') });
          assert.deepEqual(parsed.errors, []);
          const deps: ElanDeps = {
            template: parsed.compiled!, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }),
            worldGuide: null,
            minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH'] }),
              host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
              locations: { repo: join(dir, 'repo'), train: 'sim-train', gate: 'sim-gate' } }),
            memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
            sleep: async ms => { clock += ms; throw new Error('simulated interruption'); },
            ledger: () => ledger, log: () => {}, holder: 'test',
            judge: async (_check, result) => ({ ok: result.result.ok, evidence: result.result.summary }),
          };
          const handle = await startElan({ goal: 'repair push', doneWhen: ['probe:pr-ready'], owner: 'test' }, deps);
          if ('refused' in handle) throw new Error(handle.refused);
          await assert.rejects(handle.done, refuseStop ? /crash cleanup refused.*device unavailable/ : /simulated interruption/);
          assert.equal(ledger.get(handle.id)?.state, refuseStop ? 'active' : 'retired');
          assert.deepEqual(stops, ['worker-1']);
          assert.equal(programs.size, refuseStop ? 1 : 0);
          ctx.recorder.event('crash-cleanup', { refused: refuseStop, programs: programs.size, stops: stops.length });
        } finally { store.close(); }
      }
      return { ok: true as const };
    } catch (e) {
      return simWorldFailure('interrupted Elan cleanup failed', e instanceof Error ? e.message : String(e));
    }
  },
}];
