// SIM-WORLD-REGISTRY-NO-SHARED-EDIT: directory-discovery world registry.
// Worlds self-register by placing `sim-world-<world>.yaml` and/or `packs/<world>/*.yaml`
// under the worlds directory (with expectations in `expect/<world>.json` or `expect/<world>/*.json`).
// Adding a new world never requires editing a shared registry list, regex, or kernel test literal.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Where the packs are read from: the disk, or a commit held in memory (cell-door reads a PR head that way). */
export interface PackFiles {
  exists(path: string): boolean;
  /** names in a folder, no order promised */
  list(dir: string): readonly string[];
  isFile(path: string): boolean;
  read(path: string): string;
}
export const diskPackFiles: PackFiles = {
  exists: existsSync, list: dir => readdirSync(dir), isFile: path => lstatSync(path).isFile(), read: path => readFileSync(path, 'utf8'),
};

/** Canonical world slug syntax (lowercase kebab-case; `'all'` is reserved for the meta-run). */
export const SIM_WORLD_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

const PACK_FILE_PATTERN = /^sim-world-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.yaml$/u;

/** Default worlds directory in this checkout (`src/ux-sim/worlds`). */
export const DEFAULT_SIM_WORLD_PACK_ROOT = resolve(import.meta.dir, '../worlds');

/** True iff `id` is a valid non-reserved world slug (`'all'` is excluded). */
export function isValidSimWorldId(id: string): boolean {
  return id !== 'all' && SIM_WORLD_ID_PATTERN.test(id);
}

/**
 * Discover registered sim-world ids from `packRoot` in deterministic lexicographical order:
 *   1. Monolithic packs: `<packRoot>/sim-world-<world>.yaml`
 *   2. Sharded packs:    `<packRoot>/packs/<world>/*.yaml` (at least one `.yaml` shard)
 * Non-pack files (e.g. `secret-*.yaml`) and `'all'` are ignored.
 */
export function discoverSimWorldIds(packRoot: string = DEFAULT_SIM_WORLD_PACK_ROOT, files: PackFiles = diskPackFiles): readonly string[] {
  if (!files.exists(packRoot)) return [];
  const discovered = new Set<string>();
  for (const name of files.list(packRoot)) {
    const world = PACK_FILE_PATTERN.exec(name)?.[1];
    if (world && isValidSimWorldId(world) && files.isFile(join(packRoot, name))) discovered.add(world);
  }
  const packsDir = join(packRoot, 'packs');
  if (files.exists(packsDir)) {
    for (const world of files.list(packsDir)) {
      const worldDir = join(packsDir, world);
      if (!isValidSimWorldId(world) || files.isFile(worldDir)) continue;
      if (files.list(worldDir).some((name) => name.endsWith('.yaml'))) {
        discovered.add(world);
      }
    }
  }
  return [...discovered].sort();
}
