// 칸: CAPTAIN-MAKES-ELANS-REST-E1 — E1 remaining piece of CAPTAIN-MAKES-ELANS
// Done-when: The memory of an Elan cannot be read: it works without it and says so.
//
// The E1 scene (src/ux-sim/sim-world/fleet/captain-makes-elans-rest-e1.ts · landed with the
// strictRecall product fix in #59620/#59645/#59594) proves the LOCAL memory-port variant
// GREEN 5/5. The REMOTE (Nexus) variant — remoteRecallUnavailable in elan-life.ts — was
// implemented but had no test: this locks it. A recall that rejects must not stop the Elan:
// the work proceeds (verdict done, the organ ran once) and the Elan says so — in its
// signals (both the local sent list and the remote outbox), its result reason, and the
// remote status display.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../worker/fleet.js';
import { lintAgentDir } from '../v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from './elan-life.js';
import type { ElanMemory } from './elan-memory.js';
import type { ElanRemoteClient } from './remote-client.js';
import type { ElanSignal } from './signals.js';
import { minimalWorld } from './world.js';

const root = resolve(import.meta.dir, '../../..');
const SAYS_SO = 'Memory is unavailable; continuing without memory.';

test('CAPTAIN-MAKES-ELANS-REST-E1: an Elan whose remote (Nexus) memory cannot be read works without it and says so', async () => {
  resetElanWorldCache();
  const dir = mkdtempSync(join(tmpdir(), 'captain-rest-e1-remote-'));
  let clock = Date.parse('2026-12-03T05:00:00Z');
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
  const logs: string[] = [];
  const remoteSignals: ElanSignal[] = [];
  let spawned = 0;
  const driver: FleetDriver = {
    id: 'subagent',
    async spawn(_input, _policy, emit) {
      spawned += 1;
      setTimeout(() => emit({ kind: 'result', ok: true, summary: 'repair landed without memory' }), 0);
      return { ref: `ref-${spawned}`, registryId: `organ:rest-e1-remote-${spawned}`, adopt: false };
    },
    async collect() { return {}; },
    async stop(ref) { return 'stopped'; },
    async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
  };
  // The remote memory device cannot be read: recall rejects. Writes are enqueued and never read back.
  const unreadableRemoteMemory: ElanMemory = {
    graphId: 'elan.land-repair-task.sim',
    async recall() { throw new Error('simulated Nexus memory unreadable'); },
    async record() {},
    async promote() { return 0; },
  };
  const remote = {
    async flush() {},
    signal(line: ElanSignal) { remoteSignals.push(line); },
    memory: () => unreadableRemoteMemory,
    status: () => ({ pending: 0, display: null }),
  } as unknown as ElanRemoteClient;
  const parsed = lintAgentDir(join(root, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(root, 'graphs/triggers') });
  expect(parsed.errors).toEqual([]);
  const deps: ElanDeps = {
    template: parsed.compiled!, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }),
    worldGuide: null,
    minimalWorld: () => ({
      ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: dir, universe: 'sim', envKeep: ['PATH'] }),
      host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
      locations: { repo: dir, train: 'sim-train', gate: 'sim-gate' },
    }),
    remote,
    memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
    sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); },
    log: (event) => { logs.push(event); },
    holder: 'scene',
    judge: async (_check, ctx) => ({ ok: ctx.result.ok, evidence: ctx.result.summary }),
  };
  try {
    const handle = await startElan({ goal: 'repair a train', doneWhen: ['probe:pr-ready'], owner: 'sim' }, deps);
    if ('refused' in handle) throw new Error(handle.refused);
    const result = await handle.done;
    // it works without it: the organ ran once, the verdict is done, and no lessons were recalled
    expect(spawned).toBe(1);
    expect(result.verdict).toBe('done');
    expect(result.units[0]!.done).toBe(true);
    expect(result.recalled).toEqual([]);
    expect(logs).toContain('elan.memory.recall-unavailable');
    // and says so: in the signal (local sent list and the remote outbox), the result reason, and the remote display
    expect(result.signals.some(s => s.body === SAYS_SO)).toBe(true);
    expect(remoteSignals.some(s => s.body === SAYS_SO)).toBe(true);
    expect(result.reason).toMatch(/memory was unavailable.*proceeded without it/i);
    expect(result.remote?.display).toBe('Nexus memory recall was unavailable');
  } finally {
    store.close(); rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
