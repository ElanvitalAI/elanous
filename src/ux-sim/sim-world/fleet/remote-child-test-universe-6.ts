import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fleetBatchScript, readFleetBatchExit } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import type { UniverseKind } from '../../../worker/remote-universe.js';
import { simPolicy, universeWorld } from '../worker/remote-test-universe.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const kinds: readonly UniverseKind[] = ['test', 'sim', 'prod'];
const sizes = [0, 3, 128] as const; // Empty, mixed success/failure, and a multi-wave batch.
const modulePath = (path: string) => JSON.stringify(resolve(import.meta.dir, '../../../..', path));

export function fleetUniverseCase(kind: UniverseKind, size: number, record: SimWorldScenarioContext['recorder']['event']): void {
  const worker = 'fixture-worker';
  const world = universeWorld([worker]);
  try {
    const home = world.homes[worker]!;
    const bin = join(home, '.bun', 'bin');
    const workDir = join(home, 'batch');
    const prodRoot = join(home, '.elanous');
    const mirrorPath = join(prodRoot, 'remote-parent-credentials', 'cli-mirror', 'auth.json');
    mkdirSync(bin, { recursive: true });
    mkdirSync(workDir);
    mkdirSync(join(mirrorPath, '..'), { recursive: true });
    writeFileSync(mirrorPath, '{}');
    const goals = Array.from({ length: size }, (_, i) => ({ id: `goal-${i}`, goal: `Task ${i}` }));
    writeFileSync(join(workDir, 'goals.json'), JSON.stringify(goals));
    const fixture = join(home, 'batch-fixture.ts');
    writeFileSync(fixture, `
import { readFileSync } from 'node:fs';
import { setElanousConfigDir } from ${modulePath('src/elanous-config-dir.ts')};
import { codexOwnerMirrorAuthPath } from ${modulePath('src/oauth/codex-owner-mirror.ts')};
import { remoteUniverseBootVerdict } from ${modulePath('src/worker/remote-universe.ts')};
import { runFleetBatch, loadFleetBatchPolicy } from ${modulePath('src/worker/fleet-batch.ts')};
const args = process.argv.slice(2);
const root = args.includes('--config-dir') ? args[args.indexOf('--config-dir') + 1] : ${JSON.stringify(prodRoot)};
const goals = JSON.parse(readFileSync(args[args.indexOf('--goals-file') + 1], 'utf8'));
const boot = remoteUniverseBootVerdict({ env: process.env, root, prodRoot: ${JSON.stringify(prodRoot)} });
if (!boot.ok) throw new Error(boot.line);
setElanousConfigDir(root);
const startup = [];
const mirrors = [];
const requests = new Map();
const result = await runFleetBatch({
  goals, kind: 'child-harness', policy: loadFleetBatchPolicy(),
  host: { hostname: ${JSON.stringify(worker)}, totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 },
  fleet: {
    async spawn(req) {
      const id = req.goal;
      requests.set(id, req);
      startup.push({ id, kind: process.env.ELANOUS_REMOTE_UNIVERSE ?? 'prod', root,
        head: process.env.ELANOUS_UNIVERSE_HEAD_SHA ?? null, config: process.env.ELANOUS_UNIVERSE_CONFIG_ID ?? null });
      mirrors.push({ id, path: codexOwnerMirrorAuthPath() });
      return { ok: true, workerId: id, selection: null };
    },
    async collect(id) {
      if (!requests.has(id)) throw new Error('unknown child');
      const ok = id !== 'Task 1';
      return { workerId: id, final: true, state: ok ? 'done' : 'failed', result: { ok, summary: ok ? 'completed' : 'remote failure' }, tail: null, cleanup: null };
    },
    async stop() { throw new Error('unexpected stop'); }
  }
});
console.log(JSON.stringify({ ...result, startup, mirrors }));
process.exitCode = result.envelopes.some(e => e.state === 'failed') ? 1 : 0;
`);
    // Loopback transport. This fixture only substitutes the CLI entry and the lock on a single-worker run.
    const runFixture = `exec ${shellQuote(process.execPath)} ${shellQuote(fixture)} "$@"`;
    writeFileSync(join(bin, 'eln'), `#!/bin/bash\n${runFixture}\n`, { mode: 0o700 });
    writeFileSync(join(bin, 'bun'), `#!/bin/bash\n[ "$1" = install ] && exit 0\nshift\n[[ "$*" == *sync-test* ]] && exit 0\n${runFixture}\n`, { mode: 0o700 });
    writeFileSync(join(bin, 'flock'), '#!/bin/bash\nexit 0\n', { mode: 0o700 });
    const parent = world.capture(kind === 'prod' ? 'prod' : 'test');
    const universe = kind === 'sim' ? { ...parent, stamp: { ...parent.stamp, kind, stateRootName: `rtu-sim-${parent.stamp.configDirId}` } } : parent;
    const script = fleetBatchScript({ universe, workDir, runId: 'fixture' }, simPolicy(world.github),
      `cd ${shellQuote(join(home, 'fleet-repo'))}`, {});
    const launched = spawnSync('bash', ['-s'], {
      input: `${script}\nwait "$!"\n`, encoding: 'utf8', cwd: home,
      env: { HOME: home, PATH: process.env.PATH, NODE_ENV: 'production' }, timeout: 15_000,
    });
    if (launched.status !== 0) throw new Error(launched.stderr || String(launched.error));
    const rc = readFileSync(join(workDir, 'batch.rc'), 'utf8').trim();
    const output = readFleetBatchExit(`FLEET_BATCH_EXIT ${rc}\n${readFileSync(join(workDir, 'batch.out'), 'utf8')}`);
    if (typeof output !== 'string') throw new Error(readFileSync(join(workDir, 'batch.err'), 'utf8'));
    const { envelopes, startup, mirrors } = JSON.parse(output);
    if (envelopes.length !== size || startup.length !== size || mirrors.length !== size || rc !== (size > 1 ? '1' : '0')) {
      throw new Error(`${kind}/${size}: unexpected process exit or child record counts`);
    }
    const expectedRoot = kind === 'prod' ? prodRoot : join(home, '.elanous-remote-universes', `${universe.stamp.stateRootName}-fixture`);
    for (const [index, goal] of goals.entries()) {
      const envelope = envelopes[index];
      const boot = startup.find((row: { id: string }) => row.id === goal.goal);
      const mirror = mirrors.find((row: { id: string }) => row.id === goal.goal);
      const expectedMirror = kind === 'sim' ? join(expectedRoot, 'remote-parent-credentials', 'cli-mirror', 'auth.json') : mirrorPath;
      if (envelope.id !== goal.id || envelope.workerId !== goal.goal || envelope.state !== (index === 1 ? 'failed' : 'done')
        || boot?.kind !== kind || boot.root !== expectedRoot || boot.head !== (kind === 'prod' ? null : universe.stamp.headSha)
        || boot.config !== (kind === 'prod' ? null : universe.stamp.configDirId) || mirror?.path !== expectedMirror) {
        throw new Error(`Mismatched fleet child records for ${kind}/${size}/${goal.id}: ${JSON.stringify({ envelope, boot, mirror })}`);
      }
      record('fleet.child-universe', { envelope, boot, mirror });
    }
    record('fleet.batch-exit', { kind, size, rc });
  } finally { world.done(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-CHILD-TEST-UNIVERSE-6',
  title: 'Remote fleet children inherit the parent universe and preserve failed outcomes',
  async run(ctx) {
    for (const kind of kinds) for (const size of sizes) fleetUniverseCase(kind, size, (key, data) => ctx.recorder.event(key, data));
    return { ok: true };
  },
}];
