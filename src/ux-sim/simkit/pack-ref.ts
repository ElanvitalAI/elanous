// SimKit pack reference — what `eln sim run <pack>` / `eln sim ab <pack>` name, resolved to registered scenes.
//   <world>                       every scene of a registered world (src/ux-sim/worlds/{sim-world-<w>.yaml,packs/<w>/})
//   <world>/<shard>               the scenes of one pack shard file packs/<world>/<shard>.yaml
//   <world>/<SCENE-ID>            one registered scene
//   <path>.yaml                   a pack shard file (packs/<world>/x.yaml) or a monolithic sim-world-<world>.yaml
//   <shard|SCENE-ID> [--world w]  the same, searched in w — or in every world when the match is unique
// Pure over the pack directory: no scene module is imported here.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../sim-world/kernel.js';
import { discoverSimWorldIds } from '../sim-world/world-registry.js';

export interface SimKitPackRef {
  readonly ref: string;
  readonly world: string;
  /** Scene ids to run, in pack order. Never empty. */
  readonly scenes: readonly string[];
  /** 'world' when the ref named a whole world (the kernel runs it with no --only). */
  readonly kind: 'world' | 'shard' | 'scene';
}

function shardSceneIds(file: string): { world: string; ids: string[] } {
  const value = parseYaml(readFileSync(file, 'utf8')) as { schema?: unknown; world?: unknown; scenarios?: unknown } | null;
  if (!value || value.schema !== 1 || typeof value.world !== 'string' || !Array.isArray(value.scenarios))
    throw new Error(`simkit: not a sim world pack file (needs schema: 1, world, scenarios): ${file}`);
  const ids = value.scenarios.map((row) => (row && typeof row === 'object' ? (row as { id?: unknown }).id : undefined));
  if (ids.length === 0 || !ids.every((id): id is string => typeof id === 'string')) throw new Error(`simkit: pack file has no scene ids: ${file}`);
  return { world: value.world, ids };
}

function inWorld(world: string, name: string, packRoot: string, ref: string): SimKitPackRef | null {
  const shard = join(packRoot, 'packs', world, `${name}.yaml`);
  if (existsSync(shard)) return { ref, world, scenes: shardSceneIds(shard).ids, kind: 'shard' };
  const pack = loadSimWorldPack(world, packRoot);
  if (pack.scenarios.some((row) => row.id === name)) return { ref, world, scenes: [name], kind: 'scene' };
  return null;
}

export function resolveSimKitPackRef(ref: string, options: { readonly world?: string; readonly packRoot?: string } = {}): SimKitPackRef {
  const packRoot = options.packRoot ?? SIM_WORLD_PACK_ROOT;
  const worlds = discoverSimWorldIds(packRoot);
  if (options.world !== undefined && !worlds.includes(options.world)) throw new Error(`simkit: --world ${options.world} is not a registered sim world`);
  if (/\.ya?ml$/iu.test(ref)) {
    const file = resolve(ref);
    if (!existsSync(file)) throw new Error(`simkit: pack file not found: ${ref}`);
    const mono = /^sim-world-([a-z0-9-]+)\.yaml$/u.exec(basename(file));
    if (mono && worlds.includes(mono[1]!)) {
      const scenes = loadSimWorldPack(mono[1]!, packRoot).scenarios.map((row) => row.id);
      if (scenes.length === 0) throw new Error(`simkit: world ${mono[1]} has no scenes`);
      return { ref, world: mono[1]!, scenes, kind: 'world' };
    }
    const { world, ids } = shardSceneIds(file);
    if (!worlds.includes(world) || basename(dirname(file)) !== world)
      throw new Error(`simkit: ${ref} is not under a registered world's packs/<world>/ directory (declares world ${world})`);
    return { ref, world, scenes: ids, kind: 'shard' };
  }
  const slash = ref.indexOf('/');
  if (slash > 0) {
    const world = ref.slice(0, slash);
    const name = ref.slice(slash + 1);
    if (!worlds.includes(world)) throw new Error(`simkit: ${world} is not a registered sim world (worlds: ${worlds.join(' ')})`);
    if (options.world !== undefined && options.world !== world) throw new Error(`simkit: ${ref} names world ${world}, not --world ${options.world}`);
    const found = inWorld(world, name, packRoot, ref);
    if (!found) throw new Error(`simkit: ${world} has no pack shard or scene named ${name}`);
    return found;
  }
  if (options.world === undefined && worlds.includes(ref)) {
    const scenes = loadSimWorldPack(ref, packRoot).scenarios.map((row) => row.id);
    if (scenes.length === 0) throw new Error(`simkit: world ${ref} has no scenes`);
    return { ref, world: ref, scenes, kind: 'world' };
  }
  const candidates = (options.world !== undefined ? [options.world] : worlds)
    .map((world) => inWorld(world, ref, packRoot, ref)).filter((hit): hit is SimKitPackRef => hit !== null);
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) throw new Error(`simkit: no world, pack shard or scene named ${ref}${options.world ? ` in ${options.world}` : ''}`);
  throw new Error(`simkit: ${ref} is ambiguous — ${candidates.map((hit) => `${hit.world}/${ref}`).join(', ')}; pass --world`);
}
