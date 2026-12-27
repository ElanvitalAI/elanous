/**
 * SIM-SUPERVISOR-OPS-GRAPHS-SHARD (0.4.3 P0 · TC):
 * Zero-shared-file supervisor shard auto-discovery, canonical derived-field expect shard generator,
 * and hot-file freeze audit (`ops-graphs.ts`, `sim-world-supervisors.yaml`, `expect/supervisors.json`).
 *
 * A new supervisor simulation PR adds ONLY:
 *   1) `src/ux-sim/sim-world/<world>/<slug>.ts` (exporting `simWorldScenarios`)
 *   2) `src/ux-sim/worlds/expect/<world>/<slug>.json` (generated via `buildExpectShardDocument`)
 * `loadSimWorldPack` discovers the paired module automatically with zero edits to shared registries.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { diskPackFiles, discoverSimWorldIds, type PackFiles } from './world-registry.js';
import { parseSimWorldExpectTable } from './expect.js';
import type { SimWorldExpectEntry, SimWorldExpectTable, SimWorldPack, SimWorldPackId } from './types.js';

export type SimWorldPackScenarioEntry = SimWorldPack['scenarios'][number];

export interface ExpectShardGeneratorInput {
  readonly world: SimWorldPackId;
  readonly id: string;
  readonly expect: 'green' | 'red';
  readonly reason: string;
  readonly greenSince?: string;
  readonly redReason?: string;
  readonly now?: Date;
}

/**
 * Generate a canonical `schema: 1` per-supervisor expect shard JSON document.
 * Derived fields such as `greenSince` are populated automatically when omitted so PRs never
 * hand-edit shared expectation tables or collide on derived metadata.
 */
export function buildExpectShardDocument(input: ExpectShardGeneratorInput): SimWorldExpectTable {
  const key = `${input.world}/${input.id}`;
  const dateTag = (input.now ?? new Date()).toISOString().slice(0, 10);
  const entry: SimWorldExpectEntry = input.expect === 'green'
    ? {
        expect: 'green',
        greenSince: input.greenSince?.trim() || `${dateTag} ${input.id}`,
        reason: input.reason.trim(),
      }
    : {
        expect: 'red',
        reason: input.reason.trim(),
        redReason: (input.redReason ?? '').trim(),
      };
  return parseSimWorldExpectTable(JSON.stringify({ schema: 1, entries: { [key]: entry } }));
}

/**
 * Auto-discover scenario pack references from per-scenario expect shards under
 * `<packRoot>/expect/<world>/<slug>.json` whose paired implementation module
 * `<repoRoot>/src/ux-sim/sim-world/<world>/<slug>.ts` exists on disk.
 *
 * Skips any scenario ID already registered in `existingIds` (from monolithic YAML or explicit
 * `packs/<world>/*.yaml` shards) so discovery is 100% additive and idempotent.
 */
export function discoverShardPackScenarios(
  world: SimWorldPackId,
  packRoot: string,
  opts: {
    readonly repoRoot?: string;
    readonly existingIds?: ReadonlySet<string>;
    readonly onScene?: (id: string, source: string, module: string) => void;
    readonly files?: PackFiles;
    /** With it, a broken expect file or a scene that two files name is reported and only that scene is left out. */
    readonly onProblem?: (problem: { id: string; files: readonly string[]; message: string }) => void;
  } = {},
): SimWorldPackScenarioEntry[] {
  const expectShardDir = join(packRoot, 'expect', world);
  const files = opts.files ?? diskPackFiles;
  if (!files.exists(expectShardDir)) return [];
  const repoRoot = opts.repoRoot ?? resolve(packRoot, '../../..');
  const seen = new Set(opts.existingIds ?? []);
  const discovered: SimWorldPackScenarioEntry[] = [];

  const shardFiles = files.list(expectShardDir)
    .filter(name => name.endsWith('.json'))
    .sort();

  // Worlds of this tree, not of the checkout the process was started in: a fixture names its own.
  const knownWorlds = discoverSimWorldIds(packRoot, files);
  const claimed = new Map<string, string>();
  for (const fileName of shardFiles) {
    const slug = fileName.slice(0, -'.json'.length);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(slug)) continue;
    const relModule = `src/ux-sim/sim-world/${world}/${slug}.ts`;
    const absModule = join(repoRoot, relModule);
    if (!files.exists(absModule)) continue;

    const shardPath = join(expectShardDir, fileName);
    // A scene file that is there but cannot be read is named. Leaving it out would register the scene as absent.
    let table: ReturnType<typeof parseSimWorldExpectTable>;
    try {
      let text: string;
      try { text = files.read(shardPath); }
      catch (error) { throw new Error(`scene file cannot be read: ${shardPath}: ${error instanceof Error ? error.message : String(error)}`); }
      table = parseSimWorldExpectTable(text, { knownWorlds });
    } catch (error) {
      if (!opts.onProblem) throw error;
      opts.onProblem({ id: slug.toUpperCase(), files: [shardPath], message: `scene file is broken: ${shardPath}: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    const scenarioIds = new Set<string>();
    for (const key of Object.keys(table.entries)) {
      if (!key.startsWith(`${world}/`)) continue;
      const rawId = key.slice(`${world}/`.length).replace(/@(legacy|graph)$/u, '');
      if (/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(rawId)) scenarioIds.add(rawId);
    }
    for (const id of [...scenarioIds].sort()) {
      const prior = claimed.get(id);
      // Two files that name one scene: both paths, in file order, never a silent keep of the first.
      if (prior && prior.toLowerCase() !== shardPath.toLowerCase()) {
        const both = [prior, shardPath].sort(), message = `scene ${id} is named by ${both.join(' and ')}`;
        if (!opts.onProblem) throw new Error(message);
        opts.onProblem({ id, files: both, message });
        continue;
      }
      claimed.set(id, shardPath);
      if (seen.has(id)) continue;
      seen.add(id);
      discovered.push({ id, module: relModule });
      opts.onScene?.(id, shardPath, absModule);
    }
  }

  return discovered;
}

export interface HotFileAuditResult {
  readonly ok: boolean;
  readonly opsGraphsCount: number;
  readonly opsGraphsMax: number;
  readonly packYamlCount: number;
  readonly expectJsonCount: number;
  readonly violations: readonly string[];
}

const frozenOpsGraphsScenarioCap = 6; // 출처: 내부 문서 `CONDUCTOR` (OPS-SCRIPTS-TO-GRAPHS 6 frozen scenes)

/**
 * Audit monolithic supervisor hot files so new supervisor simulations live in per-supervisor shard
 * files instead of appending to `ops-graphs.ts`.
 */
export function auditMonolithicSupervisorHotFiles(repoRoot: string): HotFileAuditResult {
  const opsPath = join(repoRoot, 'src/ux-sim/sim-world/supervisors/ops-graphs.ts');
  const packPath = join(repoRoot, 'src/ux-sim/worlds/sim-world-supervisors.yaml');
  const expectPath = join(repoRoot, 'src/ux-sim/worlds/expect/supervisors.json');

  const opsText = existsSync(opsPath) ? readFileSync(opsPath, 'utf8') : '';
  const opsIds = opsText.match(/^\s*id:\s*'[A-Z0-9-]+'/gmu) ?? [];
  const packText = existsSync(packPath) ? readFileSync(packPath, 'utf8') : '';
  const packRows = packText.match(/^\s*-\s*\{\s*id:\s*[A-Za-z0-9_-]+/gmu) ?? [];
  const expectObj = existsSync(expectPath)
    ? (JSON.parse(readFileSync(expectPath, 'utf8')) as { entries?: Record<string, unknown> })
    : { entries: {} };
  const expectCount = Object.keys(expectObj.entries ?? {}).length;

  const violations: string[] = [];
  if (opsIds.length > frozenOpsGraphsScenarioCap) {
    violations.push(`ops-graphs.ts grew to ${opsIds.length} scenarios (frozen at ${frozenOpsGraphsScenarioCap}; add new supervisor sims as standalone supervisors/<slug>.ts shards)`);
  }

  return {
    ok: violations.length === 0,
    opsGraphsCount: opsIds.length,
    opsGraphsMax: frozenOpsGraphsScenarioCap,
    packYamlCount: packRows.length,
    expectJsonCount: expectCount,
    violations,
  };
}
