import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { scenePackagesField } from './scene-packages.js';
import { sceneToolsField } from './scene-tools.js';
import { discoverShardPackScenarios } from './shard-registry.js';
import type { SimWorldPack, SimWorldPackId } from './types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from './world-registry.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

/** One pack's registered scenes (also read by the judge kit: a scene id named in a doneCriterion / PR body is a registered one).
 *  Supports monolithic `sim-world-<world>.yaml` and/or per-supervisor shards under `packs/<world>/*.yaml` (SIM-SUPERVISORS-SHARD). */
export function loadSimWorldPack(world: SimWorldPackId, packRoot: string,
  onScene?: (id: string, source: string, module?: string) => void,
): SimWorldPack {
  const file = join(packRoot, `sim-world-${world}.yaml`);
  const shardDir = join(packRoot, 'packs', world);
  const expectShardDir = join(packRoot, 'expect', world);
  const hasFile = existsSync(file);
  const hasShards = existsSync(shardDir);
  const hasExpectShards = existsSync(expectShardDir);
  if (!hasFile && !hasShards && !hasExpectShards) {
    throw new Error(`sim world pack not found: ${file} (and no ${shardDir} shards)`);
  }
  const ids = new Set<string>();
  const scenarios: SimWorldPack['scenarios'][number][] = [];
  const loadPackFile = (packPath: string, requireNonEmpty: boolean): void => {
    const value = parseYaml(readFileSync(packPath, 'utf8')) as Partial<SimWorldPack> | null;
    if (!value || value.schema !== 1 || value.world !== world || !Array.isArray(value.scenarios)) {
      throw new Error(`sim world pack is invalid (needs schema: 1, world: ${world}, scenarios: []): ${packPath}`);
    }
    if (requireNonEmpty && value.scenarios.length === 0) {
      throw new Error(`sim world pack shard is empty: ${packPath}`);
    }
    for (const row of value.scenarios) {
      if (!row || typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(row.id) || ids.has(row.id)
        || typeof row.module !== 'string' || !/^src\/ux-sim\/sim-world\/[A-Za-z0-9/_.-]+\.ts$/u.test(row.module) || row.module.includes('..')
        || scenePackagesField(row.packages) === null || sceneToolsField(row.tools) === null) {
        throw new Error(`sim world pack row is invalid or duplicated in ${packPath}: ${JSON.stringify(row)}`);
      }
      ids.add(row.id);
      scenarios.push(row);
      onScene?.(row.id, packPath);
    }
  };
  if (hasFile) loadPackFile(file, false);
  if (hasShards) {
    const shardFiles = readdirSync(shardDir).filter((name) => name.endsWith('.yaml')).sort();
    if (shardFiles.length === 0) {
      throw new Error(`sim world pack shard dir is empty: ${shardDir}`);
    }
    for (const name of shardFiles) {
      loadPackFile(join(shardDir, name), true);
    }
  }
  if (hasExpectShards) {
    const autoDiscovered = discoverShardPackScenarios(world, packRoot, {
      repoRoot: packRoot === DEFAULT_SIM_WORLD_PACK_ROOT ? REPO_ROOT : resolve(packRoot, '../../..'),
      existingIds: ids, onScene,
    });
    for (const row of autoDiscovered) {
      ids.add(row.id);
      scenarios.push(row);
    }
  }
  return { schema: 1, world, scenarios };
}

// Use the kernel's final registrations, including implicit expect/module pairs.
// A pregate diff selects owners to check, never the set of possible peers.
/** One cross-pack collision: `kept` was registered first (in world order) · `added` is the second registration of the same id. */
export interface SimPackCollision {
  readonly id: string;
  readonly kept: { readonly world: string; readonly source: string; readonly module?: string; readonly touched: boolean };
  readonly added: { readonly world: string; readonly source: string; readonly module?: string; readonly touched: boolean };
}
/** The structured form of the owner lint (SIM-DUP-SCENE-DRAFT-SUPERSEDE): every collision a changed registration takes part in. */
export function simPackCollisions(packRoot: string, changed?: ReadonlySet<string>): SimPackCollision[] {
  const owners = new Map<string, { world: string; source: string; module?: string; touched: boolean }>();
  const out: SimPackCollision[] = [];
  for (const world of discoverSimWorldIds(packRoot)) {
    loadSimWorldPack(world, packRoot, (id, source, module) => {
      const touched = !changed || changed.has(source) || (module !== undefined && changed.has(module));
      const previous = owners.get(id);
      if (previous && (previous.touched || touched)) {
        out.push({ id, kept: { world: previous.world, source: previous.source, ...(previous.module ? { module: previous.module } : {}), touched: previous.touched },
          added: { world, source, ...(module ? { module } : {}), touched } });
      }
      if (!previous || touched) owners.set(id, { world, source, ...(module ? { module } : {}), touched });
    });
  }
  return out;
}
export function lintSimPackOwners(packRoot: string, changed?: ReadonlySet<string>): string[] {
  return simPackCollisions(packRoot, changed).map(c => `Duplicate sim scene ${c.id} in ${c.kept.source} and ${c.added.source}; keep one registration`);
}
