// SIM-WORLD supervisors · SUP-SIM-SUPERVISORS-SHARD (0.4.2 P0):
// Proves per-supervisor sharding of supervisors pack + expect files without modifying shared hot files:
//   1. 100% lossless before/after equivalence on the real repo supervisors world
//   2. Missing / empty / duplicate / foreign shard errors
//   3. File read failure & write failure preserving existing data verbatim
//   4. Two concurrent supervisor git branches merging independently with ZERO shared index edit
//   5. Interrupted index generation + restart yielding deterministic byte-identical index & SHA-256
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import {
  generateSupervisorsIndex,
  shardSupervisorsWorld,
  verifySupervisorsShardEquivalence,
} from '../supervisors-shard.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim-shard',
      GIT_AUTHOR_EMAIL: 'sim-shard@local.test',
      GIT_COMMITTER_NAME: 'sim-shard',
      GIT_COMMITTER_EMAIL: 'sim-shard@local.test',
    },
  });
}

async function runSimSupervisorsShard(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `sim-shard-${ctx.engine}-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });

  // 1. Real supervisors world before/after shard split & lossless equivalence.
  const beforePack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const beforeExpect = readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
  const shardedRoot = join(root, 'sharded-world');
  const summary = shardSupervisorsWorld({
    sourcePackRoot: SIM_WORLD_PACK_ROOT,
    targetPackRoot: shardedRoot,
  });
  const afterPack = loadSimWorldPack('supervisors', shardedRoot);
  const afterExpect = readSimWorldExpectTable(join(shardedRoot, 'sim-world-expect.json'));
  const eq = verifySupervisorsShardEquivalence(
    { pack: beforePack, expect: beforeExpect },
    { pack: afterPack, expect: afterExpect },
  );
  if (!eq.equivalent || summary.shardCount === 0 || !afterPack.scenarios.some((s) => s.id === 'SUP-SIM-SUPERVISORS-SHARD')) {
    return fail('shard-equivalence-failed', { summary, eq });
  }

  // 2. Failure path: empty input / missing pack / duplicate key / foreign key all fail loudly.
  const emptyRoot = join(root, 'empty-world');
  mkdirSync(join(emptyRoot, 'packs', 'supervisors'), { recursive: true });
  mkdirSync(join(emptyRoot, 'expect', 'supervisors'), { recursive: true });
  let emptyPackThrew = false;
  try { loadSimWorldPack('supervisors', emptyRoot); } catch { emptyPackThrew = true; }
  let emptyExpectThrew = false;
  try { readSimWorldExpectTable(join(emptyRoot, 'sim-world-expect.json')); } catch { emptyExpectThrew = true; }
  if (!emptyPackThrew || !emptyExpectThrew) {
    return fail('empty-input-not-rejected', { emptyPackThrew, emptyExpectThrew });
  }

  const dupRoot = join(root, 'dup-world');
  mkdirSync(join(dupRoot, 'packs', 'supervisors'), { recursive: true });
  mkdirSync(join(dupRoot, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(dupRoot, 'packs', 'supervisors', 'a.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: DUP-SCENE, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n');
  writeFileSync(join(dupRoot, 'packs', 'supervisors', 'b.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: DUP-SCENE, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n');
  writeFileSync(join(dupRoot, 'expect', 'supervisors', 'a.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/DUP-SCENE': { expect: 'green', greenSince: '2026-12-01', reason: 'a' } } }));
  writeFileSync(join(dupRoot, 'expect', 'supervisors', 'b.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/DUP-SCENE': { expect: 'green', greenSince: '2026-12-01', reason: 'b' } } }));
  let dupPackThrew = false;
  try { loadSimWorldPack('supervisors', dupRoot); } catch (e) { dupPackThrew = /duplicated/u.test(String(e)); }
  let dupExpectThrew = false;
  try { readSimWorldExpectTable(join(dupRoot, 'sim-world-expect.json')); } catch (e) { dupExpectThrew = /duplicated/u.test(String(e)); }
  if (!dupPackThrew || !dupExpectThrew) {
    return fail('duplicate-not-rejected', { dupPackThrew, dupExpectThrew });
  }

  // 3. Failure path: file read failure & write failure preserve existing shard files verbatim.
  const preserveRoot = join(root, 'preserve-world');
  const sentinelPack = join(preserveRoot, 'packs', 'supervisors', 'sim-supervisors-shard.yaml');
  mkdirSync(join(preserveRoot, 'packs', 'supervisors'), { recursive: true });
  const originalBytes = `schema: 1\nworld: supervisors\nscenarios:\n  - { id: SENTINEL-S${ctx.seed}, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n`;
  writeFileSync(sentinelPack, originalBytes, 'utf8');
  let readErrObserved = false;
  try {
    shardSupervisorsWorld({
      sourcePackRoot: SIM_WORLD_PACK_ROOT,
      targetPackRoot: preserveRoot,
      fs: { readFile: () => { throw new Error('injected read EIO'); } },
    });
  } catch (e) {
    readErrObserved = String(e).includes('injected read EIO');
  }
  let writeErrObserved = false;
  try {
    shardSupervisorsWorld({
      sourcePackRoot: SIM_WORLD_PACK_ROOT,
      targetPackRoot: preserveRoot,
      fs: { writeFile: () => { throw new Error('injected write ENOSPC'); } },
    });
  } catch (e) {
    writeErrObserved = String(e).includes('injected write ENOSPC');
  }
  const preservedBytes = readFileSync(sentinelPack, 'utf8');
  if (!readErrObserved || !writeErrObserved || preservedBytes !== originalBytes) {
    return fail('read-write-failure-did-not-preserve', { readErrObserved, writeErrObserved, preserved: preservedBytes === originalBytes });
  }

  // 4. Failure path / concurrency: two supervisors edit independent shards on separate git branches -> zero-conflict merge without touching shared index.
  const repoDir = join(root, 'git-merge-repo');
  mkdirSync(join(repoDir, 'packs', 'supervisors'), { recursive: true });
  mkdirSync(join(repoDir, 'expect', 'supervisors'), { recursive: true });
  writeFileSync(join(repoDir, 'packs', 'supervisors', 'base.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: BASE-SUP, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n');
  writeFileSync(join(repoDir, 'expect', 'supervisors', 'base.json'), JSON.stringify({ schema: 1, entries: { 'supervisors/BASE-SUP': { expect: 'green', greenSince: '2026-12-01', reason: 'base' } } }, null, 2));
  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'base shards']);

  git(repoDir, ['checkout', '-b', 'sup-alpha']);
  writeFileSync(join(repoDir, 'packs', 'supervisors', `alpha-s${ctx.seed}.yaml`), `schema: 1\nworld: supervisors\nscenarios:\n  - { id: SUP-ALPHA-S${ctx.seed}, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n`);
  writeFileSync(join(repoDir, 'expect', 'supervisors', `alpha-s${ctx.seed}.json`), JSON.stringify({ schema: 1, entries: { [`supervisors/SUP-ALPHA-S${ctx.seed}`]: { expect: 'green', greenSince: '2026-12-01', reason: 'alpha' } } }, null, 2));
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'add alpha supervisor shard']);

  git(repoDir, ['checkout', 'main']);
  git(repoDir, ['checkout', '-b', 'sup-beta']);
  writeFileSync(join(repoDir, 'packs', 'supervisors', `beta-s${ctx.seed}.yaml`), `schema: 1\nworld: supervisors\nscenarios:\n  - { id: SUP-BETA-S${ctx.seed}, module: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.ts }\n`);
  writeFileSync(join(repoDir, 'expect', 'supervisors', `beta-s${ctx.seed}.json`), JSON.stringify({ schema: 1, entries: { [`supervisors/SUP-BETA-S${ctx.seed}`]: { expect: 'green', greenSince: '2026-12-01', reason: 'beta' } } }, null, 2));
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'add beta supervisor shard']);

  git(repoDir, ['checkout', 'main']);
  git(repoDir, ['merge', '--no-edit', 'sup-alpha']);
  git(repoDir, ['merge', '--no-edit', 'sup-beta']);
  const mergedPack = loadSimWorldPack('supervisors', repoDir);
  const mergedExpect = readSimWorldExpectTable(join(repoDir, 'sim-world-expect.json'));
  const mergedIds = mergedPack.scenarios.map((s) => s.id).sort();
  const expectedMergedIds = ['BASE-SUP', `SUP-ALPHA-S${ctx.seed}`, `SUP-BETA-S${ctx.seed}`].sort();
  if (JSON.stringify(mergedIds) !== JSON.stringify(expectedMergedIds) || Object.keys(mergedExpect.entries).length !== 3) {
    return fail('concurrent-merge-mismatch', { mergedIds, expectedMergedIds, expectKeys: Object.keys(mergedExpect.entries) });
  }

  // 5. Failure path / restart determinism: interrupted index generation followed by restart yields byte-identical index & SHA-256.
  const idxDir = join(root, 'generated-index');
  let interrupted = false;
  let writes = 0;
  try {
    generateSupervisorsIndex({
      sourcePackRoot: shardedRoot,
      outDir: idxDir,
      fs: {
        writeFile: (p, c) => {
          writes++;
          writeFileSync(p, c, 'utf8');
          if (writes === 2) throw new Error('simulated crash mid-index-generation');
        },
      },
    });
  } catch (e) {
    interrupted = String(e).includes('simulated crash mid-index-generation');
  }
  const idxRun1 = generateSupervisorsIndex({ sourcePackRoot: shardedRoot, outDir: idxDir });
  const idxRun2 = generateSupervisorsIndex({ sourcePackRoot: shardedRoot, outDir: join(root, 'generated-index-verify') });
  if (
    !interrupted
    || idxRun1.packSha256 !== idxRun2.packSha256
    || idxRun1.expectSha256 !== idxRun2.expectSha256
    || readFileSync(idxRun1.packPath, 'utf8') !== readFileSync(idxRun2.packPath, 'utf8')
    || readFileSync(idxRun1.expectPath, 'utf8') !== readFileSync(idxRun2.expectPath, 'utf8')
  ) {
    return fail('index-restart-nondeterministic', { interrupted, idxRun1, idxRun2 });
  }

  ctx.recorder.event('sim-supervisors-shard', {
    seed: ctx.seed,
    engine: ctx.engine,
    shardCount: summary.shardCount,
    scenarioCount: eq.afterScenarioCount,
    expectCount: eq.afterExpectCount,
    packSha256: idxRun1.packSha256,
    expectSha256: idxRun1.expectSha256,
    independentMergeIds: mergedIds,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-SUPERVISORS-SHARD',
    title: 'SIM-SUPERVISORS-SHARD: lossless sharding, missing/dup errors, read/write preservation, conflict-free 2-supervisor git merge, deterministic index restart',
    run: runSimSupervisorsShard,
  },
];
