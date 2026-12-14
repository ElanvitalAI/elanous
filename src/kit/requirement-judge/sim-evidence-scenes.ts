import type { SimEvidencePolicy } from './sim-evidence-policy.js';

let sceneIndexMemo: {
  byId: ReadonlyMap<string, string>;
  byWorld: ReadonlyMap<string, ReadonlySet<string>>;
} | undefined;

function registeredScenes() {
  if (sceneIndexMemo) return sceneIndexMemo;
  const byId = new Map<string, string>();
  const byWorld = new Map<string, ReadonlySet<string>>();
  try {
    // Deferred: only the kernel's pack loader can establish registration.
    const loader = require('../../ux-sim/sim-world/pack-loader.js') as typeof import('../../ux-sim/sim-world/pack-loader.js');
    const { DEFAULT_SIM_WORLD_PACK_ROOT } = require('../../ux-sim/sim-world/world-registry.js') as typeof import('../../ux-sim/sim-world/world-registry.js');
    const { SIM_WORLD_IDS } = require('../../ux-sim/sim-world/types.js') as typeof import('../../ux-sim/sim-world/types.js');
    for (const world of SIM_WORLD_IDS) {
      try {
        const ids = loader.loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.map(row => row.id);
        byWorld.set(world, new Set(ids));
        for (const id of ids) byId.set(id, world);
      } catch { /* absent or unreadable pack */ }
    }
  } catch { /* no kernel → no registered scenes */ }
  return sceneIndexMemo = { byId, byWorld };
}

/** Bare scene names used by legacy free-text evidence discovery. */
export function simSceneIndex(): ReadonlyMap<string, string> {
  return registeredScenes().byId;
}

/** Registered scenes in a loadable world. An absent world has no set. */
export function simWorldScenes(world: string): ReadonlySet<string> | undefined {
  return registeredScenes().byWorld.get(world);
}

/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE (대표 OP 12-12 정본): the reserved scene id of a contract's C0 «build sim device <device>» row. */
export const DEVICE_SCENE = 'BUILD-SIM-DEVICE';
/** Is `world/scene` registered — keyed by the PAIR (one scene id lives in several worlds: BUILD-SIM-DEVICE in desktop·op·ops·
 *  supervisors). Strict for every row: an ordinary proof naming graph/BUILD-SIM-DEVICE needs that scene. `byWorld` = injected registry. */
export function sceneRegisteredIn(world: string, scene: string, byWorld: (w: string) => ReadonlySet<string> | undefined = simWorldScenes): boolean {
  return byWorld(world)?.has(scene) === true;
}
/** The reserved C0 «build sim device <d>» row ONLY: settled once <d>'s world pack is on main (scenes or not) — only a device with no
 *  world yet is the cell's own work. Never used for ordinary rows (they keep sceneRegisteredIn). */
export function deviceWorldRegistered(device: string, byWorld: (w: string) => ReadonlySet<string> | undefined = simWorldScenes): boolean {
  return byWorld(device) !== undefined;
}

/** The registered scene ids that appear as whole tokens in `text` (registry ∩ text · no pattern guessing). */
export function scenesNamed(text: string, index: ReadonlyMap<string, string>): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const id of index.keys()) {
    let at = text.indexOf(id);
    while (at >= 0) {
      const before = text[at - 1] ?? ' '; const after = text[at + id.length] ?? ' ';
      if (!/[A-Za-z0-9_-]/u.test(before) && !/[A-Za-z0-9_-]/u.test(after)) { out.push(id); break; }
      at = text.indexOf(id, at + 1);
    }
  }
  return out.sort();
}

/** The sim world a repo-relative scene/pack/expect file belongs to (null = shared or non-world path). */
function worldOfScenePath(path: string, worlds: ReadonlySet<string>): string | null {
  const pack = /^src\/ux-sim\/worlds\/sim-world-([a-z0-9-]+)\.yaml$/u.exec(path)?.[1];
  if (pack && worlds.has(pack)) return pack;
  const shard = /^src\/ux-sim\/worlds\/packs\/([a-z0-9-]+)\//u.exec(path)?.[1];
  if (shard && worlds.has(shard)) return shard;
  const expectFile = /^src\/ux-sim\/worlds\/expect\/([a-z0-9-]+)(?:\.json|\/)/u.exec(path)?.[1];
  if (expectFile && worlds.has(expectFile)) return expectFile;
  const codeDir = /^src\/ux-sim\/sim-world\/([a-z0-9-]+)\//u.exec(path)?.[1];
  if (codeDir && worlds.has(codeDir)) return codeDir;
  return null;
}

/**
 * World-scoped scene extraction over a PR's own unified diff (`ownChangeLines`).
 * Files belonging to a specific sim world (`src/ux-sim/sim-world/<w>/...`, pack/expect for `<w>`) only match scenes
 * registered in `<w>` so short identifiers in another world (e.g. `const C2` in `memory/recall-jev-live.ts` colliding
 * with `capsule-events/C2`) never bind a foreign world's scene. When `policy` is given, only files under `policy.scenePaths`
 * are scanned; without `policy`, headerless test snippets fall back to flat `scenesNamed`.
 */
export function scenesInOwnDiff(ownChange: string, index: ReadonlyMap<string, string>, policy?: Pick<SimEvidencePolicy, 'scenePaths'>): string[] {
  if (!ownChange) return [];
  const lines = ownChange.split('\n');
  if (!lines.some(l => l.startsWith('diff --git '))) return policy ? [] : scenesNamed(ownChange, index);
  const worlds = new Set(index.values());
  const byWorld = new Map<string, Map<string, string>>();
  for (const [id, world] of index) {
    let sub = byWorld.get(world);
    if (!sub) { sub = new Map(); byWorld.set(world, sub); }
    sub.set(id, world);
  }
  // JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: the flat index keeps ONE world per scene id — on the live registry a world file sees every
  // scene registered in it (the pair index), so BUILD-SIM-DEVICE edited under ops/ binds even when the flat index says supervisors
  if (sceneIndexMemo && index === sceneIndexMemo.byId) {
    for (const [world, ids] of sceneIndexMemo.byWorld) {
      worlds.add(world);
      const sub = byWorld.get(world) ?? new Map<string, string>();
      for (const id of ids) sub.set(id, world);
      byWorld.set(world, sub);
    }
  }
  const found = new Set<string>();
  let on = false;
  let activeIndex: ReadonlyMap<string, string> = index;
  let bucket: string[] = [];
  const flush = () => {
    if (!bucket.length) return;
    for (const id of scenesNamed(bucket.join('\n'), activeIndex)) found.add(id);
    bucket = [];
  };
  for (const l of lines) {
    if (l.startsWith('diff --git ')) {
      flush();
      const path = /^diff --git a\/(\S+) b\//u.exec(l)?.[1] ?? '';
      on = !path.endsWith('.test.ts') && (policy ? policy.scenePaths.some(p => path.startsWith(p)) : true);
      const w = worldOfScenePath(path, worlds);
      activeIndex = w ? (byWorld.get(w) ?? new Map()) : index;
      continue;
    }
    if (!on || l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+') || l.startsWith('-')) bucket.push(l.slice(1));
  }
  flush();
  return [...found].sort();
}
