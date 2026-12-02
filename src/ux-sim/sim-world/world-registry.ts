// SIM-WORLD-REGISTRY-NO-SHARED-EDIT: directory-discovery world registry.
// Worlds self-register by placing `sim-world-<world>.yaml` and/or `packs/<world>/*.yaml`
// under the worlds directory (with expectations in `expect/<world>.json` or `expect/<world>/*.json`).
// Adding a new world never requires editing a shared registry list, regex, or kernel test literal.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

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
export function discoverSimWorldIds(packRoot: string = DEFAULT_SIM_WORLD_PACK_ROOT): readonly string[] {
  if (!existsSync(packRoot)) return [];
  const discovered = new Set<string>();
  for (const entry of readdirSync(packRoot, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = PACK_FILE_PATTERN.exec(entry.name);
    const world = match?.[1];
    if (world && isValidSimWorldId(world)) discovered.add(world);
  }
  const packsDir = join(packRoot, 'packs');
  if (existsSync(packsDir)) {
    for (const entry of readdirSync(packsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidSimWorldId(entry.name)) continue;
      const worldDir = join(packsDir, entry.name);
      if (readdirSync(worldDir).some((name) => name.endsWith('.yaml'))) {
        discovered.add(entry.name);
      }
    }
  }
  return [...discovered].sort();
}
