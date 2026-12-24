// Exercise the release gate's actual timing reader and spawn-separated shard planner.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createGateRunner, planGateRiskLaneShards } from '../../../../scripts/release-loop/gate-runtime.js';
import { PodPoolScheduler } from '../../../task-orchestrator/surfaces/pod-pool.js';
import { join } from 'node:path';
import { planDurations, planShards } from '../../../../scripts/release-loop/shard-plan.js';
import { GATE_SPAWN_LANE_FILES, planGateSpawnSeparatedShards } from '../../../../scripts/release-loop/spawn-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-TESTS-SPLIT-BY-TIME',
  title: 'Test shards balance recorded runtimes',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'cut');
    mkdirSync(dir, { recursive: true });
    const files = Array.from({ length: 120 }, (_, i) => `test/example-${String(i).padStart(3, '0')}.test.ts`);
    const added = 'test/new.test.ts';
    const xml = `<testsuites>${files.map((file, i) => `<testsuite file="${file}" time="${i % 9 + 1}"/>`).join('')}</testsuites>`;
    const oldReport = join(dir, 'z-old.junit.xml');
    const latestReport = join(dir, 'pod-0.junit.xml');
    writeFileSync(oldReport, `<testsuites><testsuite file="${files[0]}" time="90"/></testsuites>`);
    writeFileSync(latestReport, xml);
    utimesSync(oldReport, 1000, 1000);
    utimesSync(latestReport, 2000, 2000);
    const { durations } = planDurations(dir);
    if (durations.get(files[0]!) !== 1)
      return simWorldFailure('C1: latest recorded time must replace the older 90 second measurement');
    const shards = planGateRiskLaneShards({ assignable: [...files, added], durations, shardCount: 4, heavy: new Set(), watchList: [] }).shards;
    const assigned = shards.flatMap(s => s.files);
    const estimated = shards.map(shard => shard.files.reduce((sum, file) => {
      if (file === added) return sum + 5;
      const index = files.indexOf(file);
      return sum + (index % 9 + 1);
    }, 0));
    ctx.recorder.event('quality-shards', { totals: estimated, assigned: assigned.length });
    if (estimated.length !== 4 || Math.max(...estimated) > 1.3 * (596 / 4))
      return simWorldFailure(`C1: shard runtimes exceed 1.3 times the 149 second mean: ${estimated}`);
    if (assigned.length !== 121 || new Set(assigned).size !== 121 || [...files, added].some(file => !assigned.includes(file)))
      return simWorldFailure('C2: every one of the 121 test files must be assigned exactly once');
    const addedShard = shards.find(shard => shard.files.includes(added));
    const knownOnAddedShard = addedShard?.files.filter(file => file !== added).reduce((sum, file) => sum + (files.indexOf(file) % 9 + 1), 0);
    if (!addedShard || knownOnAddedShard === undefined || addedShard.plannedSeconds - knownOnAddedShard !== 5)
      return simWorldFailure('E1: the unrecorded test itself must receive the 5 second median');

    // Exercise the production separation of process-spawning tests and ordinary tests.
    const spawning = GATE_SPAWN_LANE_FILES.slice(0, 6);
    const ordinary = Array.from({ length: 12 }, (_, i) => `test/ordinary-${i}.test.ts`);
    const mixedTimes = new Map([...spawning.map(file => [file, 1] as const), ...ordinary.map(file => [file, 3] as const)]);
    const mixed = planGateSpawnSeparatedShards([...spawning, ...ordinary], mixedTimes, 6);
    if (mixed.shards.length !== 6 || Math.max(...mixed.shards.map(shard => shard.plannedSeconds)) > 9.1)
      return simWorldFailure('C1: mixed lanes exceed 1.3 times their 7 second mean');
    const medianPlan = planGateSpawnSeparatedShards([...spawning, ...ordinary, 'test/unrecorded.test.ts'], mixedTimes, 6);
    if (medianPlan.shards.reduce((sum, shard) => sum + shard.plannedSeconds, 0) !== 45)
      return simWorldFailure('E1: a new test in a mixed suite must receive the global 3 second median');

    // An indivisible 100-second test forces a shard above 1.3 times the mean (129 / 4).
    // Even the per-test lower bound is not sufficient: three 4-second tests on two
    // servers force an 8-second shard, greater than 1.3 * (12 / 2).
    const impossible = planShards(['a', 'b', 'c', 'd'], new Map([['a', 100], ['b', 10], ['c', 10], ['d', 9]]), 4);
    if (Math.max(...impossible.map(shard => shard.plannedSeconds)) !== 100 || 100 <= 1.3 * (129 / 4))
      return simWorldFailure('C1 boundary: a single indivisible test can make the target impossible');
    const packing = planShards(['a', 'b', 'c'], new Map([['a', 4], ['b', 4], ['c', 4]]), 2);
    if (Math.max(...packing.map(shard => shard.plannedSeconds)) !== 8 || 8 <= 1.3 * (12 / 2) || 4 > 1.3 * (12 / 2))
      return simWorldFailure('C1 boundary: individual test size alone does not guarantee a feasible partition');
    ctx.recorder.event('quality-balance-boundary', { indivisible: 100, mean: 129 / 4, packing: 8 });

    // Four isolated host filesystems execute real Bun tests through the production Pod shell.
    // Only package installation and /proc/1's container age are replaced by the fake host.
    const executed: string[] = [];
    const executedLoads: number[] = [];
    let hostIndex = 0;
    const runner = createGateRunner(ctx.universeRoot, undefined, async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') return { rc: 0, output: 'a'.repeat(40) };
      if (cmd === 'git' && args[0] === 'ls-files') return { rc: 0, output: [...files, added].join('\n') };
      return { rc: cmd === 'rg' ? 1 : 2, output: '' };
    }, async request => {
      const index = hostIndex++;
      const host = join(ctx.universeRoot, `host-${index}`);
      const repo = join(host, 'work', 'repo');
      const home = join(host, 'home');
      const bin = join(host, 'bin');
      mkdirSync(join(repo, 'test'), { recursive: true });
      mkdirSync(join(repo, 'apps', 'pwa'), { recursive: true });
      mkdirSync(home, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
      writeFileSync(join(bin, 'bun'), `#!/bin/bash\nif [ "$1" = install ]; then exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
      for (const file of [...files, added]) writeFileSync(join(repo, file),
        `import { test } from 'bun:test'; import { appendFileSync } from 'node:fs'; test('executes', () => appendFileSync(process.env.HOME + '/executed', ${JSON.stringify(file + '\n')}));\n`);
      const shell = request.command[2]!.replace(/^pod_age=\$\(awk.*$/m, 'pod_age=0');
      const run = spawnSync('bash', ['-c', shell], { cwd: repo, encoding: 'utf8', timeout: 30000,
        env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
      if (run.status !== 0) throw new Error(`host ${index} shell failed: ${run.stderr}`);
      const artifactsDir = join(home, 'outbox');
      const hostExecuted = readFileSync(join(home, 'executed'), 'utf8').trim().split('\n');
      executed.push(...hostExecuted);
      executedLoads.push(hostExecuted.reduce((sum, file) => sum + (file === added ? 5 : files.indexOf(file) % 9 + 1), 0));
      return { exitCode: 0, artifactsDir, job: `sim-host-${index}` };
    }, new PodPoolScheduler([{ context: 'pool-sim', capacity: 4, k3dCluster: 'sim' }]), () => '');
    const sweep = await runner.sweep(ctx.universeRoot, join(ctx.universeRoot, 'sweep-logs'),
      { pool: 'pool-sim', shards: 4, durationSource: dir, installSlots: 0, stallSeconds: 0 });
    if (sweep.rc !== 0 || hostIndex !== 4) return simWorldFailure(`U1: sweep failed or used an unexpected number of hosts: rc=${sweep.rc}, hosts=${hostIndex}`);
    if (executed.length !== 121 || new Set(executed).size !== 121 || [...files, added].some(file => !executed.includes(file)))
      return simWorldFailure('C2: the four hosts must execute each of the 121 tests exactly once');
    if (executedLoads.length !== 4 || Math.max(...executedLoads) > 1.3 * (596 / 4))
      return simWorldFailure(`U1: actually executed files exceed the 1.3 load bound: ${executedLoads}`);
    ctx.recorder.event('quality-executed', { hosts: 4, tests: executed.length, loads: executedLoads });
    return { ok: true };
  },
}];
