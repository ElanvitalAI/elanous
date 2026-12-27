// CAPTAIN-MAKES-ELANS-REST-E1: real Elan life with a failing / unreadable external memory device.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { parseAppliedLesson, resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { goalOf } from '../../../kit/grid/captain-live.js';
import { plainWork } from './grid-work-envelope.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { GraphMemoryPort } from '../../../graph-runner/graph-memory-port.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { afterOutcomeWriteHook, ELAN_MEMORY_WRITE_HOOK_ID, recallOutcomeLesson } from '../../../kit/elan-memory/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MEMORY_UNAVAILABLE = 'Memory is unavailable; operation is continuing without it.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS-REST-E1', title: 'Elan continues and reports unavailable memory',
  async run(ctx) {
    const messages: string[] = [];
    const unreadableMemory = {
      ...fileAgentMemory(join(ctx.universeRoot, 'unreadable-hook'), 'worker', 'OP'),
      lessons() { throw new Error('EACCES: lessons.jsonl'); },
    };

    let recalled: ReturnType<typeof recallOutcomeLesson>;
    try {
      recalled = recallOutcomeLesson(unreadableMemory, 'queue-stuck', message => messages.push(message));
    } catch (error) {
      return simWorldFailure('memory-read-crashed-operation', String(error));
    }

    const continuedWithoutMemory = recalled === null;
    const saidMemoryUnavailable = messages.length === 1 && messages[0] === MEMORY_UNAVAILABLE;
    ctx.recorder.event('captain-makes-elans-rest-e1', {
      continuedWithoutMemory,
      saidMemoryUnavailable,
    });
    if (!continuedWithoutMemory) return simWorldFailure('memory-read-did-not-continue', JSON.stringify(recalled));
    if (!saidMemoryUnavailable) return simWorldFailure('memory-unavailable-message-missing', JSON.stringify(messages));

    const repo = resolve(import.meta.dir, '../../../..');

    // 1) Mission template with unavailable memory port (PR #59645)
    {
      const template = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/mission'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
      if (!template) throw new Error('mission template did not compile');
      const root = join(ctx.universeRoot, 'mission'); mkdirSync(root, { recursive: true });
      let clock = Date.parse('2026-12-03T05:00:00Z'); const now = () => new Date(clock);
      const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), now);
      let reads = 0; let launches = 0;
      const memory: GraphMemoryPort = {
        async read() { reads++; throw new Error('simulated memory read unavailable'); },
        async write() { throw new Error('simulated memory write unavailable'); },
        async promote() { throw new Error('simulated memory promotion unavailable'); },
      };
      const driver = (id: string): FleetDriver => ({ id,
        async spawn(_input, _params, emit) { launches++; setTimeout(() => emit({ kind: 'result', ok: true, summary: 'evidence: done' }), 0); return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false }; },
        async steer() { return 'steered'; }, async collect() { return {}; }, async stop() { return 'stopped'; },
      });
      const world = () => ({ ...minimalWorld({ stateRoot: join(root, 'state'), localOrgan: 'subagent', cwd: join(root, 'repo'), universe: 'sim', envKeep: [] }), name: 'fixture-world', minimal: false, host: { hostname: 'world-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, locations: { shell: 'fixture-shell', window: 'fixture-window' }, area: { repo: 'world-repo', host: 'world-host' } });
      try {
        resetElanWorldCache();
        const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver) });
        const handle = await startElan({ goal: 'Summarize the document', owner: 'sim', doneWhen: ['probe:evidence-row'] }, {
          template, fleet, worldGuide: async () => world(), minimalWorld: world, memoryPort: () => memory,
          secrets: () => null, skills: () => null, env: {}, now,
          sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => {}, holder: 'scene',
        });
        if ('refused' in handle) throw new Error(`start refused: ${handle.refused}`);
        const result = await handle.done;
        ctx.recorder.event('elan.memory.unavailable', { reads, launches, verdict: result.verdict, reason: result.reason, recalled: result.recalled });
        assert.ok(reads > 0, 'memory read was not attempted');
        assert.ok(launches > 0, 'work did not proceed');
        assert.equal(result.verdict, 'done', 'work did not complete');
        assert.deepEqual(result.recalled, [], 'unavailable memory supplied lessons');
        assert.match(result.reason, /memory was unavailable.*proceeded without it/i, 'output did not say memory was unavailable and execution proceeded without it');
        const work = plainWork({ do: 'Apply the same-kind repair.', write: ['src/a.ts'], done: [{ id: 'D1', text: 'src/a.ts passes' }] });
        const lesson = { kind: work.kind, text: 'rung=normal; keep the receipt visible', evidence: [{ batch: 'first-job', envelope: 'first-envelope', evidence: 'first job completed with a visible receipt' }] };
        const goal = goalOf({ batch: 'second-job', base: '0'.repeat(40) }, [work], undefined, undefined, new Map([[work.kind, [lesson]]])).goal;
        const applied = parseAppliedLesson(goal);
        assert.equal(applied?.text, 'rung=normal; keep the receipt visible');
        assert.equal(applied?.sourceJob, 'first-job/first-envelope');
      } catch (error) { const message = error instanceof Error ? error.message : String(error); return simWorldFailure(message, message); }
      finally { store.close(); }
    }

    // 2) Land-repair-task template with unreadable memory device + outcome hook (main)
    {
      resetElanWorldCache();
      let clock = Date.parse('2026-12-03T05:00:00Z');
      const now = () => new Date(clock);
      const landRoot = join(ctx.universeRoot, 'land-repair'); mkdirSync(landRoot, { recursive: true });
      const store = new WorkerRegistryStore(join(landRoot, 'workers.sqlite'), now);
      let spawned = 0;
      const driver: FleetDriver = {
        id: 'subagent',
        async spawn(_input, _policy, emit) {
          const n = ++spawned;
          setTimeout(() => emit({ kind: 'result', ok: true, summary: 'repair completed' }), 0);
          return { ref: `ref-${n}`, registryId: `organ:memory-${n}`, adopt: false };
        },
        async collect() { return {}; }, async stop() { return 'stopped'; },
        async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
      };
      try {
        const parsed = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repo, 'graphs/triggers') });
        assert.deepEqual(parsed.errors, []);
        const logs: string[] = [];
        const deps: ElanDeps = {
          template: parsed.compiled!, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }), worldGuide: null,
          minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(landRoot, 'state'), localOrgan: 'subagent', cwd: landRoot, universe: 'sim', envKeep: ['PATH'] }),
            host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, locations: { repo: landRoot, train: 'sim-train', gate: 'sim-gate' } }),
          memoryPort: () => ({ read: async () => { throw new Error('memory device unavailable'); }, write: async () => {}, promote: async () => {} } as unknown as GraphMemoryPort),
          secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
          sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); },
          log: event => { logs.push(event); }, holder: 'scene', judge: async (_check, c) => ({ ok: c.result.ok, evidence: c.result.summary }),
        };
        const handle = await startElan({ goal: 'repair a train', doneWhen: ['probe:pr-ready'], owner: 'sim' }, deps);
        if ('refused' in handle) throw new Error(handle.refused);
        const result = await handle.done;
        ctx.recorder.event('unreadable-memory', { verdict: result.verdict, spawned, signals: result.signals, logs });
        assert.equal(result.verdict, 'done', 'the real work must finish');
        assert.equal(spawned, 1, 'the real organ ran once');
        assert.ok(result.signals.some(s => s.body === 'Memory is unavailable; continuing without memory.'), 'the Elan reports that memory is unavailable and it continues without it');
        assert.ok(logs.includes('elan.memory.recall-unavailable'), 'read failure is not an empty successful recall');
        // E1: the delivered outcome hook still writes and recalls a real lesson.
        const memory = fileAgentMemory(join(landRoot, 'old-hook'), 'worker', 'OP');
        const hook = afterOutcomeWriteHook({ agentId: 'worker', address: 'WORKER', memory, hasV2Block: true,
          writeHook: ELAN_MEMORY_WRITE_HOOK_ID, events: [{ incidentKey: 'stuck', action: 'repair', target: 'train', closed: true, outcome: 'healed', at: now().toISOString() }], now: now() });
        assert.equal(hook.status, 'recorded');
        assert.equal(hook.wrote, 1);
        assert.equal(recallOutcomeLesson(memory, 'stuck')?.action, 'repair');
        assert.equal(recallOutcomeLesson(memory, 'stuck')?.target, 'train');
        return { ok: true };
      } catch (error) { return simWorldFailure('unreadable memory', error instanceof Error ? error.message : String(error)); }
      finally { store.close(); }
    }
  },
}];
