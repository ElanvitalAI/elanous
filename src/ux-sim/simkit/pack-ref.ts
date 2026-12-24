// SimKit pack reference — what `eln sim run <pack>` / `eln sim ab <pack>` name, resolved to registered scenes.
//   <world>                       every scene of a registered world (src/ux-sim/worlds/{sim-world-<w>.yaml,packs/<w>/})
//   <world>/<shard>               the scenes of one pack shard file packs/<world>/<shard>.yaml
//   <world>/<SCENE-ID>            one registered scene
//   <path>.yaml                   a pack shard file (packs/<world>/x.yaml) or a monolithic sim-world-<world>.yaml
//   <shard|SCENE-ID> [--world w]  search w or all worlds. A unique scene ID takes precedence over single-scene aliases.
// Pure over the pack directory: no scene module is imported here.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSimWorldPack } from '../sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from '../sim-world/world-registry.js';

export interface SimKitPackRef {
  readonly ref: string;
  readonly world: string;
  /** Scene ids to run, in pack order. Never empty. */
  readonly scenes: readonly string[];
  /** 'world' when the ref named a whole world (the kernel runs it with no --only). */
  readonly kind: 'world' | 'shard' | 'scene';
}

type Stamped<T> = { readonly stamp: string; readonly value: T };
type WorldScenes = { readonly ordered: readonly string[]; readonly ids: ReadonlySet<string> };
type ShardScenes = { readonly world: string; readonly ids: readonly string[] };

const worldsMemo = new Map<string, Stamped<readonly string[]>>();
const worldMemo = new Map<string, Stamped<WorldScenes>>();
const shardMemo = new Map<string, Stamped<ShardScenes>>();
const aliasesMemo = new Map<string, Stamped<Readonly<Record<string, string>>>>();

/** Exact qualified compatibility refs; targets still must be registered scenes. */
function aliases(packRoot: string): Readonly<Record<string, string>> {
  const file = resolve(packRoot, 'simkit-aliases.json');
  const stamp = packStamp(file);
  const previous = aliasesMemo.get(file);
  if (previous?.stamp === stamp) return previous.value;
  const value: unknown = stamp ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.entries(value).some(([key, target]) => !/^[a-z][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(key) ||
        typeof target !== 'string' || !/^[a-z][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(target))) {
    throw new Error(`simkit: invalid aliases in ${file}`);
  }
  const checked = value as Record<string, string>;
  aliasesMemo.set(file, { stamp, value: checked });
  return checked;
}

function packStamp(path: string): string {
  try {
    const st = statSync(path);
    return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { return ''; }
}

function worldIds(packRoot: string, rootStamp: string): readonly string[] {
  const key = resolve(packRoot);
  const stamp = `${rootStamp}|${packStamp(join(packRoot, 'packs'))}`;
  const previous = worldsMemo.get(key);
  if (previous?.stamp === stamp) return previous.value;
  const value = discoverSimWorldIds(packRoot);
  worldsMemo.set(key, { stamp, value });
  return value;
}

function worldScenes(world: string, packRoot: string, rootStamp: string): WorldScenes {
  const key = resolve(packRoot, world);
  const stamp = [rootStamp, packStamp(join(packRoot, `sim-world-${world}.yaml`)),
    packStamp(join(packRoot, 'packs', world)), packStamp(join(packRoot, 'expect', world))].join('|');
  const previous = worldMemo.get(key);
  if (previous?.stamp === stamp) return previous.value;
  const ordered = Object.freeze(loadSimWorldPack(world, packRoot).scenarios.map(row => row.id));
  const value = { ordered, ids: new Set(ordered) };
  worldMemo.set(key, { stamp, value });
  return value;
}

function shardSceneIds(file: string): ShardScenes {
  const key = resolve(file);
  const st = statSync(file);
  const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
  const previous = shardMemo.get(key);
  if (previous?.stamp === stamp) return previous.value;
  const value = parseYaml(readFileSync(file, 'utf8')) as { schema?: unknown; world?: unknown; scenarios?: unknown } | null;
  if (!value || value.schema !== 1 || typeof value.world !== 'string' || !Array.isArray(value.scenarios))
    throw new Error(`simkit: not a sim world pack file (needs schema: 1, world, scenarios): ${file}`);
  const ids = value.scenarios.map((row) => (row && typeof row === 'object' ? (row as { id?: unknown }).id : undefined));
  if (ids.length === 0 || !ids.every((id): id is string => typeof id === 'string')) throw new Error(`simkit: pack file has no scene ids: ${file}`);
  const scenes = { world: value.world, ids: Object.freeze(ids) };
  shardMemo.set(key, { stamp, value: scenes });
  return scenes;
}

function inWorld(world: string, name: string, packRoot: string, rootStamp: string, ref: string): SimKitPackRef | null {
  const shard = join(packRoot, 'packs', world, `${name}.yaml`);
  if (existsSync(shard)) return { ref, world, scenes: shardSceneIds(shard).ids, kind: 'shard' };
  if (worldScenes(world, packRoot, rootStamp).ids.has(name)) return { ref, world, scenes: [name], kind: 'scene' };
  return null;
}

export function resolveSimKitPackRef(ref: string, options: { readonly world?: string; readonly packRoot?: string } = {}): SimKitPackRef {
  const packRoot = options.packRoot ?? DEFAULT_SIM_WORLD_PACK_ROOT;
  const rootStamp = packStamp(packRoot);
  const worlds = worldIds(packRoot, rootStamp);
  if (options.world !== undefined && !worlds.includes(options.world)) throw new Error(`simkit: --world ${options.world} is not a registered sim world`);
  if (/\.ya?ml$/iu.test(ref)) {
    const file = resolve(ref);
    if (!existsSync(file)) throw new Error(`simkit: pack file not found: ${ref}`);
    const mono = /^sim-world-([a-z0-9-]+)\.yaml$/u.exec(basename(file));
    if (mono && worlds.includes(mono[1]!)) {
      const scenes = worldScenes(mono[1]!, packRoot, rootStamp).ordered;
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
    const target = aliases(packRoot)[ref];
    if (target) {
      const [targetWorld, targetScene] = target.split('/') as [string, string];
      if (!worlds.includes(targetWorld) || !worldScenes(targetWorld, packRoot, rootStamp).ids.has(targetScene))
        throw new Error(`simkit: alias ${ref} targets unregistered scene ${target}`);
      return { ref, world: targetWorld, scenes: [targetScene], kind: 'scene' };
    }
    const found = inWorld(world, name, packRoot, rootStamp, ref);
    if (!found) throw new Error(`simkit: ${world} has no pack shard or scene named ${name}`);
    return found;
  }
  if (options.world === undefined && worlds.includes(ref)) {
    const scenes = worldScenes(ref, packRoot, rootStamp).ordered;
    if (scenes.length === 0) throw new Error(`simkit: world ${ref} has no scenes`);
    return { ref, world: ref, scenes, kind: 'world' };
  }
  const candidates = (options.world !== undefined ? [options.world] : worlds)
    .map((world) => inWorld(world, ref, packRoot, rootStamp, ref)).filter((hit): hit is SimKitPackRef => hit !== null);
  if (candidates.length === 1) return candidates[0]!;
  // A compatibility shard in another world must not hide an existing bare scene ID.
  if (candidates.every(hit => hit.scenes.length === 1)) {
    const exact = candidates.filter(hit => hit.scenes[0] === ref);
    if (exact.length === 1) return exact[0]!;
  }
  if (candidates.length === 0) throw new Error(`simkit: no world, pack shard or scene named ${ref}${options.world ? ` in ${options.world}` : ''}`);
  throw new Error(`simkit: ${ref} is ambiguous — ${candidates.map((hit) => `${hit.world}/${ref}`).join(', ')}; pass --world`);
}
