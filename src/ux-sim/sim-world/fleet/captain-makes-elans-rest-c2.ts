// CAPTAIN-MAKES-ELANS-REST-C2 — The second same-kind job applies and records the first job lesson source.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { goalOf } from '../../../kit/grid/captain-live.js';
import { parseAppliedLesson } from '../../../loop-agent/v5/elan-life.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS-REST-C2',
  title: 'The second same-kind job applies and records the first job lesson source',
  async run(ctx) {
    try {
      const device = join(ctx.universeRoot, 'captain-lesson-device');
      mkdirSync(device, { recursive: true });
      writeFileSync(join(device, 'first-job.json'), JSON.stringify({ job: 'first-job', kind: 'type-fix', lesson: 'rung=normal; keep the receipt visible' }));

      const secondJob = plainWork({ do: 'Apply the same-kind repair.', write: ['src/a.ts'], done: [{ id: 'D1', text: 'src/a.ts passes' }] });
      const firstLesson = {
        kind: secondJob.kind,
        text: 'rung=normal; keep the receipt visible',
        evidence: [{ batch: 'first-job', envelope: 'first-envelope', evidence: 'first job completed with a visible receipt' }],
      };
      const goal = goalOf(
        { batch: 'second-job', base: '0'.repeat(40) },
        [secondJob],
        undefined,
        undefined,
        new Map([[secondJob.kind, [firstLesson]]]),
      ).goal;
      const record = parseAppliedLesson(goal);

      // C1a: the second job uses the lesson text, independently checked as a literal.
      assert.equal(record?.text, 'rung=normal; keep the receipt visible');
      // C1b: its record identifies the first job, independently checked as a literal.
      assert.equal(record?.sourceJob, 'first-job/first-envelope');
      // U1: run the same second-job goal through the shipped Elan lifecycle.
      const repo = resolve(import.meta.dir, '../../../..');
      const template = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/mission'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
      assert.ok(template, 'mission template compiles');
      const root = join(ctx.universeRoot, 'second-run');
      mkdirSync(root, { recursive: true });
      let clock = Date.parse('2026-12-03T05:00:00Z');
      const now = () => new Date(clock);
      const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), now);
      let launches = 0;
      const driver = (id: string): FleetDriver => ({ id,
        async spawn(_input, _policy, emit) { launches++; setTimeout(() => emit({ kind: 'result', ok: true, summary: 'evidence: done' }), 0); return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false }; },
        async steer() { return 'steered'; }, async collect() { return {}; }, async stop() { return 'stopped'; },
      });
      const world = () => ({ ...minimalWorld({ stateRoot: join(root, 'state'), localOrgan: 'subagent', cwd: join(root, 'repo'), universe: 'sim', envKeep: [] }), name: 'fixture-world', minimal: false, host: { hostname: 'world-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, locations: { shell: 'fixture-shell', window: 'fixture-window' }, area: { repo: 'world-repo', host: 'world-host' } });
      try {
        resetElanWorldCache();
        const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver) });
        const deps: ElanDeps = { template, fleet, worldGuide: async () => world(), minimalWorld: world, memoryPort: () => null, secrets: () => null, skills: () => null, env: {}, now, sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => {}, holder: 'scene' };
        const handle = await startElan({ goal, owner: 'sim', doneWhen: ['probe:evidence-row'] }, deps);
        assert.ok(!('refused' in handle), 'second job starts');
        const result = await handle.done;
        assert.ok(launches > 0, 'second job launched work');
        assert.equal(result.verdict, 'done', 'second job completes');
        assert.equal(result.lessonApplied, true, 'second job result reports lessonApplied');
        assert.equal(result.appliedLesson?.text, 'rung=normal; keep the receipt visible', 'second job result records lesson text');
        assert.equal(result.appliedLesson?.sourceJob, 'first-job/first-envelope', 'second job result names first job');
      } finally { store.close(); }
      ctx.recorder.event('lesson-applied', { text: record?.text ?? null, sourceJob: record?.sourceJob ?? null });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('lesson was not applied with its first-job source', error instanceof Error ? error.message : String(error));
    }
  },
}];
