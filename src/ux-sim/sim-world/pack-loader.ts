import { basename, join, resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { parse as parseYaml } from 'yaml';
import { scenePackagesField } from './scene-packages.js';
import { sceneToolsField } from './scene-tools.js';
import { discoverShardPackScenarios } from './shard-registry.js';
import type { SimWorldPack, SimWorldPackId } from './types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, diskPackFiles, discoverSimWorldIds, type PackFiles } from './world-registry.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

export interface SimPackProblem { readonly id?: string; readonly files: readonly string[]; readonly message: string }
const loggedProblems = new Set<string>();

/** One pack's registered scenes (also read by the judge kit: a scene id named in a doneCriterion / PR body is a registered one).
 *  Supports monolithic `sim-world-<world>.yaml` and/or per-supervisor shards under `packs/<world>/*.yaml` (SIM-SUPERVISORS-SHARD). */
export function loadSimWorldPack(world: SimWorldPackId, packRoot: string,
  onScene?: (id: string, source: string, module?: string) => void, files: PackFiles = diskPackFiles,
  onProblem?: (problem: SimPackProblem) => void,
): SimWorldPack {
  const file = join(packRoot, `sim-world-${world}.yaml`);
  const shardDir = join(packRoot, 'packs', world);
  const expectShardDir = join(packRoot, 'expect', world);
  const hasFile = files.exists(file);
  const hasShards = files.exists(shardDir);
  const hasExpectShards = files.exists(expectShardDir);
  if (!hasFile && !hasShards && !hasExpectShards) {
    throw new Error(`sim world pack not found: ${file} (and no ${shardDir} shards)`);
  }
  const ids = new Set<string>();
  const sources = new Map<string, string>();
  const blocked = new Set<string>();
  const scenarios: SimWorldPack['scenarios'][number][] = [];
  const problem = (p: SimPackProblem): void => {
    const key = JSON.stringify([resolve(packRoot), world, p.id, p.files, p.message]);
    if (!loggedProblems.has(key)) {
      loggedProblems.add(key);
      debug.log('ux.sim.pack-loader', 'problem', { world, ...p }, { level: 'warn' });
    }
    if (!onProblem) throw new Error(p.message);
    onProblem(p);
  };
  const loadPackFile = (packPath: string, requireNonEmpty: boolean): void => {
    let value: Partial<SimWorldPack> | null;
    try {
      value = parseYaml(files.read(packPath)) as Partial<SimWorldPack> | null;
      if (!value || value.schema !== 1 || value.world !== world || !Array.isArray(value.scenarios)) throw new Error('invalid pack');
      if (requireNonEmpty && value.scenarios.length === 0) throw new Error('empty shard');
    } catch (error) {
      const id = requireNonEmpty ? basename(packPath, '.yaml').toUpperCase() : undefined;
      problem({ id, files: [packPath], message: `sim world pack is invalid or unreadable: ${packPath}: ${String(error)}` });
      if (id) { ids.add(id); blocked.add(id); }
      return;
    }
    for (const row of value.scenarios!) {
      const id = typeof row?.id === 'string' ? row.id : undefined;
      const prior = id ? sources.get(id) : undefined;
      if (id) {
        onScene?.(id, packPath, typeof row.module === 'string' ? row.module : undefined);
        if (!prior) sources.set(id, packPath);
      }
      if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(id)
        || typeof row.module !== 'string' || !/^src\/ux-sim\/sim-world\/[A-Za-z0-9/_.-]+\.ts$/u.test(row.module) || row.module.includes('..')
        || scenePackagesField(row.packages) === null || sceneToolsField(row.tools) === null || prior) {
        const paths = prior ? [prior, packPath] : [packPath];
        problem({ id, files: paths, message: `sim world pack row is invalid or duplicated in ${paths.join(' and ')}: ${JSON.stringify(row)}` });
        if (id) { ids.add(id); blocked.add(id); }
        continue;
      }
      ids.add(id);
      scenarios.push(row);
    }
  };
  if (hasFile) loadPackFile(file, false);
  if (hasShards) {
    let shardFiles: readonly string[] = [];
    try { shardFiles = files.list(shardDir).filter(name => name.endsWith('.yaml')).sort(); }
    catch (error) { problem({ files: [shardDir], message: `sim world pack shard dir unreadable: ${shardDir}: ${String(error)}` }); }
    if (shardFiles.length === 0) problem({ files: [shardDir], message: `sim world pack shard dir is empty: ${shardDir}` });
    // Names that differ only in capital letters can come out of a merge. A strict load (a scene run) keeps the lower-case file, so one
    // such pair does not stop every scene of the world; a caller with a receiver sees both, and landing refuses the second file.
    const lower = new Set(shardFiles.filter(name => name === name.toLowerCase()));
    for (const name of shardFiles) {
      if (!onProblem && name !== name.toLowerCase() && lower.has(name.toLowerCase())) continue;
      loadPackFile(join(shardDir, name), true);
    }
  }
  if (hasExpectShards) {
    const autoDiscovered = discoverShardPackScenarios(world, packRoot, {
      repoRoot: packRoot === DEFAULT_SIM_WORLD_PACK_ROOT ? REPO_ROOT : resolve(packRoot, '../../..'),
      existingIds: ids, onScene, files,
      ...(onProblem ? { onProblem: (p: { id: string; files: readonly string[]; message: string }) => { problem(p); blocked.add(p.id); } } : {}),
    });
    for (const row of autoDiscovered) {
      ids.add(row.id);
      scenarios.push(row);
    }
  }
  return { schema: 1, world, scenarios: scenarios.filter(row => !blocked.has(row.id)) };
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
export function simPackCollisions(packRoot: string, changed?: ReadonlySet<string>, files: PackFiles = diskPackFiles): SimPackCollision[] {
  const owners = new Map<string, { world: string; source: string; module?: string; touched: boolean }[]>();
  const out: SimPackCollision[] = [];
  for (const world of discoverSimWorldIds(packRoot, files)) {
    loadSimWorldPack(world, packRoot, (id, source, module) => {
      const touched = !changed || changed.has(source) || (module !== undefined && changed.has(module));
      const previous = owners.get(id) ?? [];
      const current = { world, source, ...(module ? { module } : {}), touched };
      for (const owner of previous) {
        if (owner.touched || touched) out.push({ id, kept: owner, added: current });
      }
      previous.push(current);
      owners.set(id, previous);
    }, files, () => {});
  }
  return out;
}
export function lintSimPackOwners(packRoot: string, changed?: ReadonlySet<string>): string[] {
  return simPackCollisions(packRoot, changed).map(c => `Duplicate sim scene ${c.id} in ${c.kept.source} and ${c.added.source}; keep one registration`);
}
