import { spawnSync } from 'node:child_process';
import { injectedResultHits, injectedResultWhy, loadInjectedResultPolicy, type InjectedResultPolicy } from './injected-result.js';
import { loadSimWorldPack } from '../../ux-sim/sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, type PackFiles } from '../../ux-sim/sim-world/world-registry.js';
import { SIM_WORLD_IDS } from '../../ux-sim/sim-world/types.js';
import type { SimEvidencePolicy } from './sim-evidence-policy.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { sceneListStore, type SceneRows, type SceneStore } from './scene-index-file.js';

interface SceneIndex {
  byId: ReadonlyMap<string, string>;
  byWorld: ReadonlyMap<string, ReadonlySet<string>>;
  /** «world/scene» → the pack row's repo-relative `module` (JUDGE-RULE-NO-INJECTED-RESULT reads the scene source). */
  moduleOf: ReadonlyMap<string, string>;
  /** «world/scene» → the pack row's executables, sorted (SCENE-TOOL-ROUTED-BEFORE-RUN: the desk routes on these before the run). */
  toolsOf: ReadonlyMap<string, readonly string[]>;
  /** Worlds that could not be read at all. */
  failures: ReadonlyMap<string, unknown>;
}

/** The worlds behind a flat index that was read from packs. An index that a caller made himself has none. */
const worldsOf = new WeakMap<ReadonlyMap<string, string>, SceneIndex['byWorld']>();
const RETRY_AFTER_MS = 10 * 60_000; // not-policy: a list with something left out is read again after this

/** ONE-BAD-ROW-KEEPS-ITS-WORLD: the registered scenes, read once and kept.
 *  S: 12-29 — a landed pull request named one scene in two files. The judge lost all 5,591 scenes of that world, and because a list with a failure was
 *     never kept, it read 8,362 files again at every question: 10–23 s each, 605 s in one step, the round was killed and judged nothing.
 *  A: a bad row leaves out only its own scene (it is not registered, so nothing is proven by it). A list with something left out is kept too, for ten
 *     minutes: a read that failed only for a moment does not last for the life of the process. */
export function createSceneIndex(root: string, worlds: () => readonly string[], files?: PackFiles, now: () => number = Date.now, store?: SceneStore): () => SceneIndex {
  let kept: { readonly index: SceneIndex; readonly until: number } | undefined;
  return () => {
    if (kept && now() < kept.until) return kept.index;
    const names = worlds(), mark = store?.mark(names) ?? null;
    const failures = new Map<string, unknown>();
    let leftOut = 0;
    const read = (): SceneRows => names.flatMap(world => {
      try {
        const rows = loadSimWorldPack(world, root, undefined, files, () => { leftOut++; }).scenarios;
        return [[world, rows.map(({ id, module, tools }) => ({ id, ...(typeof module === 'string' ? { module } : {}), ...(tools?.length ? { tools: [...tools].sort() } : {}) }))] as const];
      } catch (error) { failures.set(world, error); return []; }
    });
    const saved = mark ? store!.read(mark) : null, list = saved ?? read();
    if (mark && !saved && !failures.size && !leftOut && store!.mark(names) === mark) store!.write(mark, list);
    const byId = new Map<string, string>();
    const byWorld = new Map<string, ReadonlySet<string>>();
    const moduleOf = new Map<string, string>();
    const toolsOf = new Map<string, readonly string[]>();
    for (const [world, rows] of list) {
      byWorld.set(world, new Set(rows.map(row => row.id)));
      for (const row of rows) {
        byId.set(row.id, world);
        if (row.module !== undefined) moduleOf.set(`${world}/${row.id}`, row.module);
        if (row.tools) toolsOf.set(`${world}/${row.id}`, row.tools);
      }
    }
    const index = { byId, byWorld, moduleOf, toolsOf, failures };
    worldsOf.set(byId, byWorld);
    kept = { index, until: failures.size || leftOut ? now() + RETRY_AFTER_MS : Infinity };
    return index;
  };
}

const registeredScenes = createSceneIndex(DEFAULT_SIM_WORLD_PACK_ROOT, () => SIM_WORLD_IDS, undefined, undefined, sceneListStore(DEFAULT_SIM_WORLD_PACK_ROOT, elanousStateRoot));

/** JUDGE-RULE-NO-INJECTED-RESULT r1: repo-relative `path` as committed at `head` (the PR head a receipt is bound to) · null =
 *  unreadable. Live: gitSceneSourceAt(<repo>). */
export type SceneSourceAt = (head: string, path: string, pr: number) => string | null;

/** JUDGE-RECEIPT-HEAD-FETCH: the receipt head's commit is not in the repo and could not be fetched, or a path at it could not be
 *  read (timeout · signal · git failure) — infrastructure (nothing was read), never a refusal of the cell and never «absent». */
export class SceneHeadUnavailable extends Error {
  constructor(readonly head: string, readonly pr: number, why: string) { super(`head ${head.slice(0, 12)} (PR #${pr}) 없음 · ${why}`); this.name = 'SceneHeadUnavailable'; }
}

/** The private ref a receipt head is fetched into (never a shared `origin/*` ref — the land train holds those locks). */
export const judgeHeadRef = (pr: number): string => `refs/judge/pr/${pr}`;

/** The live reader: `git cat-file blob <head>:<path>` in `repo` · a head object the repo lacks is fetched once per reader into the
 *  private ref refs/judge/pr/<pr> (no FETCH_HEAD write) · blobs are immutable → a bounded memo. null ONLY for a path confirmed
 *  absent at the head (ls-tree empty) · a head that stays absent after the fetch or a failed read throws SceneHeadUnavailable
 *  (infra — retried, not a refusal). */
export function gitSceneSourceAt(repo: string, timeoutMs = 60_000): SceneSourceAt {
  const memo = new Map<string, string>();
  const fetched = new Map<string, string | null>(); // head → null (present) | the fetch failure
  const git = (args: readonly string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const has = (head: string): boolean => git(['cat-file', '-e', `${head}^{commit}`]).status === 0;
  return (head, path, pr) => {
    const key = `${head}:${path}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    if (!fetched.has(head)) {
      let gone: string | null = null;
      if (!has(head)) {
        if (pr > 0) {
          const f = git(['fetch', '-q', '--no-write-fetch-head', 'origin', `+pull/${pr}/head:${judgeHeadRef(pr)}`]);
          if (!has(head)) gone = f.status === 0 ? `pull/${pr}/head 가 이 head 가 아님` : `fetch rc ${String(f.status)} ${(f.stderr ?? '').trim().slice(0, 120)}`;
        } else gone = 'PR 번호 없음';
      }
      fetched.set(head, gone);
    }
    const gone = fetched.get(head);
    if (gone) throw new SceneHeadUnavailable(head, pr, gone);
    const r = git(['cat-file', 'blob', `${head}:${path}`]);
    if (r.status !== 0 || typeof r.stdout !== 'string') {
      // r1c m1: null = the path is CONFIRMED absent at this head (ls-tree rc 0 · empty) — any other failure (timeout · signal ·
      // another rc · ls-tree failing) is a read failure: infra, never «absent» (a receipt there must not be set aside)
      const t = git(['ls-tree', '--name-only', head, '--', path]);
      if (t.status === 0 && typeof t.stdout === 'string' && t.stdout.trim() === '') return null;
      throw new SceneHeadUnavailable(head, pr, `read ${path} rc ${String(r.status)}${r.signal ? ` ${r.signal}` : ''} · ls-tree rc ${String(t.status)}`);
    }
    if (memo.size >= 512) memo.clear();
    memo.set(key, r.stdout);
    return r.stdout;
  };
}

/** JUDGE-RULE-NO-INJECTED-RESULT: the refusal line when a registered scene's source assigns its measured KPI through a fake
 *  brain / port (judging.yaml `sim_evidence.injected_result`) · null = it computes the KPI from inputs (or the scene has no module).
 *  r1 core 3 (r2): the module is judged ONLY as committed at the receipt's PR head (`at`) — no head, no reader, or a blob it cannot
 *  read is a refusal line; the judge's own checkout is never read. */
export function sceneInjectedResultWhy(world: string | undefined, scene: string, policy: InjectedResultPolicy = loadInjectedResultPolicy(),
  at?: { readonly pr: number; readonly head: string; readonly read?: SceneSourceAt } | null): string | null {
  if (!world || !policy.kpiTokens.length) return null;
  const module = registeredScenes().moduleOf.get(`${world}/${scene}`);
  if (!module) return null;
  const why = (what: string) => `Scene ${scene}: ${module} ${what} — the injected-KPI check reads the receipt head's source only (JUDGE-RULE-NO-INJECTED-RESULT).`;
  if (!at?.head) return why('has no receipt head to be read at');
  if (!at.read) return why(`at receipt head ${at.head.slice(0, 12)} (PR #${at.pr}) has no source reader`);
  let source: string | null = null;
  try { source = at.read(at.head, module, at.pr); } catch (e) { if (e instanceof SceneHeadUnavailable) throw e; source = null; }
  if (source === null) return why(`at receipt head ${at.head.slice(0, 12)} (PR #${at.pr}) is unreadable — fetch the PR head and judge again`);
  return injectedResultWhy(scene, module, injectedResultHits(source, policy), policy);
}

/** JUDGE-RECEIPT-HEAD-FETCH: the registered module path of «world/scene» · null = none (no world · unregistered · no module). */
export function sceneModule(world: string | undefined, scene: string): string | null {
  return world ? registeredScenes().moduleOf.get(`${world}/${scene}`) ?? null : null;
}

/** SCENE-TOOL-ROUTED-BEFORE-RUN: the pack row's executables for «world/scene», sorted.
 *  null = the world pack could not be read, or the world is not a registered pack (nothing was measured —
 *  never «this scene needs no tool»). [] = the row was read and declares none. */
export function sceneTools(world: string | undefined, scene: string): readonly string[] | null {
  if (!world) return [];
  const index = registeredScenes();
  if (index.failures.has(world) || !index.byWorld.has(world)) return null;
  return index.toolsOf.get(`${world}/${scene}`) ?? [];
}

/** Bare scene names used by legacy free-text evidence discovery. */
export function simSceneIndex(): ReadonlyMap<string, string> {
  return registeredScenes().byId;
}

/** Registered scenes in a loadable world. An absent world has no set. */
export function simWorldScenes(world: string): ReadonlySet<string> | undefined {
  const index = registeredScenes();
  if (index.failures.has(world)) throw index.failures.get(world);
  return index.byWorld.get(world);
}

/** The worlds whose packs could not be read: their scenes are unknown, not gone. */
export function unreadSceneWorlds(): ReadonlySet<string> {
  return new Set(registeredScenes().failures.keys());
}

/** Every world with a loadable pack. */
export function simWorldNames(): readonly string[] {
  return [...registeredScenes().byWorld.keys()];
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
  const every = worldsOf.get(index);
  if (every) {
    for (const [world, ids] of every) {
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
