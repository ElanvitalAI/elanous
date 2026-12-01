// SIM-WORLD supervisors · SIM-SUPERVISOR-OPS-GRAPHS-SHARD (0.4.3 P0 · TC):
// Registered purely via zero-YAML auto-discovery (`supervisors/sim-supervisor-ops-graphs-shard.ts`
// + `worlds/expect/supervisors/sim-supervisor-ops-graphs-shard.json`) with zero edits to
// `ops-graphs.ts`, `sim-world-supervisors.yaml`, or `expect/supervisors.json`.
// Proves: (1) auto-discovery finds paired supervisor shards with 0 manual array edits;
// (2) two concurrent branches adding independent supervisor shards + generated expect JSONs merge
// cleanly in git with 0 conflict; (3) monolithic hot-file freeze audit passes.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack } from '../kernel.js';
import { auditMonolithicSupervisorHotFiles, buildExpectShardDocument } from '../shard-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function git(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 30_000, // 출처: 내부 문서 `HAND-CONTRACT` §13 (local temp git repo op bound)
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

async function sceneSimSupervisorOpsGraphsShard(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const repoDir = join(ctx.universeRoot, `shard-merge-s${seed}`);
  mkdirSync(join(repoDir, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
  mkdirSync(join(repoDir, 'src/ux-sim/worlds/expect/supervisors'), { recursive: true });

  // Verify the live repository's monolithic hot-file audit is clean.
  const audit = auditMonolithicSupervisorHotFiles(REPO_ROOT);
  if (!audit.ok) return fail('hot-file-audit', `seed ${seed}: ${audit.violations.join('; ')}`);

  // Initialize temp git repo simulating base + two concurrent supervisor PR branches.
  if (git(repoDir, ['init', '-q', '-b', 'main']).status !== 0) return fail('git-init', `seed ${seed}`);
  git(repoDir, ['config', 'user.email', 'sim@example.test']);
  git(repoDir, ['config', 'user.name', 'Sim Test']);

  const baseId = `SUP-BASE-S${seed}`;
  const baseSlug = `base-s${seed}`;
  writeFileSync(
    join(repoDir, `src/ux-sim/sim-world/supervisors/${baseSlug}.ts`),
    `export const simWorldScenarios = [{ id: '${baseId}', title: 'base', run: async () => ({ ok: true }) }];\n`,
  );
  writeFileSync(
    join(repoDir, `src/ux-sim/worlds/expect/supervisors/${baseSlug}.json`),
    `${JSON.stringify(buildExpectShardDocument({ world: 'supervisors', id: baseId, expect: 'green', reason: 'base shard', now: new Date('2026-12-01T00:00:00Z') }), null, 2)}\n`,
  );
  git(repoDir, ['add', '.']);
  if (git(repoDir, ['commit', '-q', '-m', 'base']).status !== 0) return fail('git-commit-base', `seed ${seed}`);

  // Branch A adds supervisor A purely as standalone shard files (0 shared edits)
  const idA = `SUP-ALPHA-AUTO-S${seed}`;
  const slugA = `alpha-auto-s${seed}`;
  git(repoDir, ['checkout', '-q', '-b', 'branch-a']);
  writeFileSync(
    join(repoDir, `src/ux-sim/sim-world/supervisors/${slugA}.ts`),
    `export const simWorldScenarios = [{ id: '${idA}', title: 'alpha', run: async () => ({ ok: true }) }];\n`,
  );
  writeFileSync(
    join(repoDir, `src/ux-sim/worlds/expect/supervisors/${slugA}.json`),
    `${JSON.stringify(buildExpectShardDocument({ world: 'supervisors', id: idA, expect: 'green', reason: 'alpha auto-discovered shard', now: new Date('2026-12-01T00:00:00Z') }), null, 2)}\n`,
  );
  git(repoDir, ['add', '.']);
  if (git(repoDir, ['commit', '-q', '-m', 'add alpha']).status !== 0) return fail('git-commit-a', `seed ${seed}`);

  // Branch B from main adds supervisor B purely as standalone shard files (0 shared edits)
  const idB = `SUP-BETA-AUTO-S${seed}`;
  const slugB = `beta-auto-s${seed}`;
  git(repoDir, ['checkout', '-q', 'main']);
  git(repoDir, ['checkout', '-q', '-b', 'branch-b']);
  writeFileSync(
    join(repoDir, `src/ux-sim/sim-world/supervisors/${slugB}.ts`),
    `export const simWorldScenarios = [{ id: '${idB}', title: 'beta', run: async () => ({ ok: true }) }];\n`,
  );
  writeFileSync(
    join(repoDir, `src/ux-sim/worlds/expect/supervisors/${slugB}.json`),
    `${JSON.stringify(buildExpectShardDocument({ world: 'supervisors', id: idB, expect: 'green', reason: 'beta auto-discovered shard', now: new Date('2026-12-01T00:00:00Z') }), null, 2)}\n`,
  );
  git(repoDir, ['add', '.']);
  if (git(repoDir, ['commit', '-q', '-m', 'add beta']).status !== 0) return fail('git-commit-b', `seed ${seed}`);

  // Merge both branches into main: must succeed with 0 merge conflicts.
  git(repoDir, ['checkout', '-q', 'main']);
  const m1 = git(repoDir, ['merge', '--no-edit', 'branch-a']);
  const m2 = git(repoDir, ['merge', '--no-edit', 'branch-b']);
  if (m1.status !== 0 || m2.status !== 0) {
    return fail('concurrent-merge-conflict', `seed ${seed}: m1=${m1.status} m2=${m2.status} ${m2.stderr}`);
  }

  // Zero-YAML auto-discovery must discover all 3 scenarios and expect table must carry all 3 with derived greenSince.
  const worldsRoot = join(repoDir, 'src/ux-sim/worlds');
  const pack = loadSimWorldPack('supervisors', worldsRoot);
  const discoveredIds = pack.scenarios.map(s => s.id).sort();
  const expectedIds = [baseId, idA, idB].sort();
  if (JSON.stringify(discoveredIds) !== JSON.stringify(expectedIds)) {
    return fail('auto-discovery-mismatch', `seed ${seed}: got=${JSON.stringify(discoveredIds)} want=${JSON.stringify(expectedIds)}`);
  }

  const table = readSimWorldExpectTable(join(worldsRoot, 'sim-world-expect.json'));
  for (const id of expectedIds) {
    const row = table.entries[`supervisors/${id}`];
    if (!row || row.expect !== 'green' || !row.greenSince?.startsWith('2026-12-01')) {
      return fail('derived-green-since-missing', `seed ${seed}: id=${id} row=${JSON.stringify(row)}`);
    }
  }

  ctx.recorder.event('sup:sim-supervisor-ops-graphs-shard', {
    seed,
    discoveredIds,
    opsGraphsCount: audit.opsGraphsCount,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD',
    title: 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD: zero-YAML auto-discovery of per-supervisor shards, generated greenSince, zero-conflict concurrent merges, and ops-graphs freeze audit',
    run: sceneSimSupervisorOpsGraphsShard,
  },
];
