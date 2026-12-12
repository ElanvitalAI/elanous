import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { discoverShardPackScenarios } from './shard-registry.js';
import type { SimWorldPack, SimWorldPackId } from './types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './world-registry.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

/** One pack's registered scenes (also read by the judge kit: a scene id named in a doneCriterion / PR body is a registered one).
 *  Supports monolithic `sim-world-<world>.yaml` and/or per-supervisor shards under `packs/<world>/*.yaml` (SIM-SUPERVISORS-SHARD). */
export function loadSimWorldPack(world: SimWorldPackId, packRoot: string): SimWorldPack {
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
        || typeof row.module !== 'string' || !/^src\/ux-sim\/sim-world\/[A-Za-z0-9/_.-]+\.ts$/u.test(row.module) || row.module.includes('..')) {
        throw new Error(`sim world pack row is invalid or duplicated in ${packPath}: ${JSON.stringify(row)}`);
      }
      ids.add(row.id);
      scenarios.push(row);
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
      existingIds: ids,
    });
    for (const row of autoDiscovered) {
      ids.add(row.id);
      scenarios.push(row);
    }
  }
  return { schema: 1, world, scenarios };
}
