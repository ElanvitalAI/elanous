// E4-SCENE-DESKTOP-DEPS (12-17): a scene that loads a workspace package's own dependencies declares that package on its pack
// row (`packages: [apps/desktop]`). A remote isolated checkout installs only the root deps (⊕ apps/pwa for the PWA kinds), so
// such a scene read «Cannot find module 'app-builder-lib'» on every e4-evidence / sim-scene run (DESKTOP-WIN-SIGNED-HOST-FIX:
// 29 runs 12-16~12-17, all rc 1). The remote runners read the declaration AT THE DISPATCHED COMMIT (a PR head may add the scene
// or the declaration) and install exactly those packages — a scene that declares nothing installs nothing.
// Fail closed: an unreadable pack, an unknown ref or a declared directory without a package.json at that commit is a
// declaration error with its reason (never a silent «no packages», never an infra requeue).
import { posix } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** A repo-relative package directory (two or more segments · never the repo root · no `..` · no shell syntax). */
export const SCENE_PACKAGE_DIR_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_.-]*)+$/u;

/** The pack row's `packages` value, validated: undefined → []; anything malformed → null (the loader refuses the row). Pure. */
export function scenePackagesField(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length) return null;
  if (!value.every((dir) => typeof dir === 'string' && SCENE_PACKAGE_DIR_RE.test(dir))) return null;
  return [...new Set(value as string[])];
}

/** Repo-relative worlds directory (where the packs live in every checkout). */
const WORLDS = 'src/ux-sim/worlds';
export type GitRead = (args: readonly string[]) => { status: number | null; stdout: string };
export type ScenePackagesAt = { readonly packages: readonly string[] } | { readonly error: string };

/** The pages' own packages. S: a scene that loads a page of the app needs them, and its row must say so. C (12-30): 9 cells whose rows did not were sent out 29 times
 *  in four hours and measured nothing («tool missing: pages packages»). A: the scene and the helpers it loads already say it, by the page they load. */
const PAGES_DIR = 'apps/pwa', LOADS_A_PAGE = /['"`](?:\.\.\/)+apps\/pwa\//u, HELPER = /(?:from\s+|import\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/gu;
const HELPERS_READ = 24; // not-policy: a scene names its pages itself or in one of its first helpers
function loadsAPage(show: (path: string) => string | null, module: string): boolean {
  const seen = new Set<string>(), next = [module];
  while (next.length && seen.size < HELPERS_READ) {
    const path = next.shift()!; if (seen.has(path)) continue;
    seen.add(path);
    const text = show(path); if (text === null) continue;
    if (LOADS_A_PAGE.test(text)) return true;
    for (const m of text.matchAll(HELPER)) { const to = posix.join(posix.dirname(path), m[1]!).replace(/\.js$/u, ''); if (to.startsWith('src/ux-sim/sim-world/')) next.push(/\.tsx?$/u.test(to) ? to : `${to}.ts`); }
  }
  return false;
}
const SHA40 = /^[0-9a-f]{40}$/u;
const IDENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/**
 * The packages an `<world>/<name>` sim ref declares, read from the commit's own tree — `name` is a pack shard
 * (`packs/<world>/<name>.yaml` · all its scenes) or a scene id (its pack row, or an expect-only scene with no row = none).
 * Every declared dir must hold a package.json at that commit. Any read / parse / lookup failure = `{ error }` with the reason.
 */
export function scenePackagesAtCommit(git: GitRead, commit: string, ref: string): ScenePackagesAt {
  const slash = ref.indexOf('/');
  const world = ref.slice(0, slash);
  const name = ref.slice(slash + 1);
  if (!SHA40.test(commit)) return { error: `commit ${commit} is not a full sha` };
  if (slash <= 0 || !/^[a-z][a-z0-9-]*$/u.test(world) || !IDENT.test(name)) return { error: `ref ${ref} is not <world>/<scene|shard>` };
  if (git(['cat-file', '-e', `${commit}^{commit}`]).status !== 0) return { error: `commit ${commit.slice(0, 12)} not in the repo` };
  const show = (path: string): string | null => { const r = git(['show', `${commit}:${path}`]); return r.status === 0 ? r.stdout : null; };
  // Only the files that can hold the ref are read (one `git grep` · a world has hundreds of shards — one `git show` each was ~9 s).
  const grep = (needle: string, paths: string[]): string[] | null => {
    const r = git(['grep', '-l', '-F', '-e', needle, commit, '--', ...paths]);
    if (r.status === 1) return [];
    if (r.status !== 0) return null;
    return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.slice(commit.length + 1)).sort();
  };
  const shardPath = `${WORLDS}/packs/${world}/${name}.yaml`;
  const candidates = grep(name, [`${WORLDS}/sim-world-${world}.yaml`, `${WORLDS}/packs/${world}/`]);
  if (candidates === null) return { error: `git grep failed reading world ${world} packs at ${commit.slice(0, 12)}` };
  const packPaths = [...new Set([...(show(shardPath) !== null ? [shardPath] : []), ...candidates.filter((p) => p.endsWith('.yaml'))])];
  const rows: Array<{ id: string; packages: unknown; module: unknown; file: string }> = [];
  const shardScenes: string[] = [];
  for (const path of packPaths) {
    const text = show(path);
    if (text === null) return { error: `pack ${path} unreadable at ${commit.slice(0, 12)}` };
    let doc: { world?: unknown; scenarios?: unknown } | null;
    try { doc = parseYaml(text) as typeof doc; } catch (e) { return { error: `pack ${path} does not parse at ${commit.slice(0, 12)}: ${(e as Error).message.split('\n')[0]}` }; }
    if (!doc || doc.world !== world || !Array.isArray(doc.scenarios)) return { error: `pack ${path} is not a world ${world} pack at ${commit.slice(0, 12)}` };
    for (const row of doc.scenarios as Array<Record<string, unknown> | null>) {
      if (!row || typeof row.id !== 'string') return { error: `pack ${path} has a row without an id` };
      rows.push({ id: row.id, packages: row.packages, module: row.module, file: path });
      if (path === shardPath) shardScenes.push(row.id);
    }
  }
  const scenes = shardScenes.length ? shardScenes : rows.some((r) => r.id === name) ? [name] : null;
  if (!scenes) {
    // an expect-only scene (shard-registry auto-discovery: expect/<world>/*.json key «<world>/<name>») has no pack row = no declaration
    const expectFiles = grep(`"${ref}`, [`${WORLDS}/expect/${world}/`]);
    if (expectFiles === null) return { error: `git grep failed reading world ${world} expectations at ${commit.slice(0, 12)}` };
    const expectOnly = expectFiles.some((p) => {
      const t = show(p);
      try { return t !== null && Object.keys((JSON.parse(t) as { entries?: object }).entries ?? {}).some((k) => k.replace(/@(legacy|graph)$/u, '') === ref); } catch { return false; }
    });
    return expectOnly ? { packages: [] } : { error: `${ref} is no pack shard or scene at ${commit.slice(0, 12)}` };
  }
  const out = new Set<string>();
  for (const row of rows.filter((r) => scenes.includes(r.id))) {
    const field = scenePackagesField(row.packages);
    if (field === null) return { error: `${row.id} packages: must be a non-empty list of repo-relative package dirs (${row.file})` };
    for (const dir of field) {
      if (git(['cat-file', '-e', `${commit}:${dir}/package.json`]).status !== 0) return { error: `${row.id} declares ${dir} but ${dir}/package.json is not in ${commit.slice(0, 12)} (${row.file})` };
      out.add(dir);
    }
    if (typeof row.module === 'string' && show(`${PAGES_DIR}/package.json`) !== null && loadsAPage(show, row.module)) out.add(PAGES_DIR);
  }
  return { packages: [...out].sort() };
}

/** The remote setup line for one declared package: install its deps without lifecycle scripts (no Electron or other binary
 *  download — a scene reads JS, it never launches the app) · a failure is an INFRA stage (the directory itself was checked at
 *  the commit before dispatch, so what is left is the install: registry · network · disk). */
export function scenePackageInstallLine(dir: string): string {
  if (!SCENE_PACKAGE_DIR_RE.test(dir)) throw new Error(`scene package dir is not a repo-relative package path: ${dir}`);
  return `(cd '${dir}' && NODE_ENV=development ELECTRON_SKIP_BINARY_DOWNLOAD=1 bun install --ignore-scripts) >>"$W/setup.log" 2>&1 || infra bun-install-scene-package`;
}

/** sim-scene (gate-desk execScene): the declaration is read on the first remote run — AFTER runNamedScene's fetchHead brought a
 *  PR head into the repo — once per job, and handed to `run`; an error never reaches the host (the seed fails with the reason). */
export function withScenePackages<R>(git: GitRead, commit: string | null, ref: string,
  run: (argv: readonly string[], packages: readonly string[]) => R, refused: (why: string) => R): (argv: readonly string[]) => R {
  let at: ScenePackagesAt | null = null;
  return (argv) => {
    at ??= commit ? scenePackagesAtCommit(git, commit, ref) : { error: 'build commit unknown' };
    return 'error' in at ? refused(`scene package declaration error — ${at.error}`) : run(argv, at.packages);
  };
}
