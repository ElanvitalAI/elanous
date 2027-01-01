import { parse as parseYaml } from 'yaml';
import type { GitRead } from './scene-packages.js';

// SCENE-TOOL-MISSING (12-22): graph/WEAVE-TEMPLATE-MD-OUTPUTS was green 5/5 on the HQ and red 0/5 on every remote host: they have
// no `typst`. desktop/WSL-DEV-TRIO reads the same without `pwsh`. A scene names the executables it runs on its pack row
// (`tools: [typst]`); a host without one measured nothing (infra-error «tool missing: typst»), so the run goes to another host.
// An undeclared scene gets the same answer only when it failed on an executable-not-found error AND that name is absent here.
// A scene whose tools are all present keeps its red.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TOOL_MISSING = 'tool missing: ';
/** `eln sim run`: every failing run lacked a tool — nothing was measured (sysexits EX_UNAVAILABLE). */
export const TOOL_MISSING_EXIT = 69;

const TOOL_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;
export type Which = (tool: string) => string | null;
const which: Which = tool => Bun.which(tool);

/** The pack row's `tools` value: undefined → []; anything malformed → null (the loader refuses the row). */
export function sceneToolsField(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || !value.every(tool => typeof tool === 'string' && TOOL_RE.test(tool))) return null;
  return [...new Set(value as string[])];
}

export function declaredToolsMissing(tools: unknown, find: Which = which): string | null {
  const missing = (sceneToolsField(tools) ?? []).filter(tool => !find(tool));
  return missing.length ? `${TOOL_MISSING}${missing.join(', ')}` : null;
}

// SCENE-NEEDS-A-DATABASE (12-30): a scene runs without any network, so it can start no PostgreSQL. Without one given it measured nothing, and the member scenes were red
// on every server; what they show is measured by proprietary/members/pg/*.test.ts. Only the pack row says it (`needs: [database]`), before the scene is loaded: never a
// caught error and never a scene's own words. No other server has one either, so the run is not sent on (scene-needs.test.ts holds the whole list).
export const NEEDS_DATABASE = 'not measured here: needs a database';
export const SCENE_DATABASE_ENV = 'MEMBER_DB_TEST_URL';
/** The pack row's `needs` value: undefined → []; anything but `[database]` → null (the loader refuses the row). */
export function sceneNeedsField(value: unknown): string[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.length === 1 && value[0] === 'database' ? ['database'] : null;
}
export function declaredNeedsMissing(needs: unknown, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  return sceneNeedsField(needs)?.length && !env[SCENE_DATABASE_ENV]?.trim() ? NEEDS_DATABASE : null;
}
/** A scene that says it checks types found no place for that on this server: another server measures it. */
export const NO_TYPE_ROOM = 'not measured: no room for a type check';
/** Nothing was measured, by the runner's own word. */
export const UNMEASURED = new RegExp(`^(?:${TOOL_MISSING}|${NEEDS_DATABASE}$)`, 'u');

// The failure must BE the error (from its first character): an error quoted inside a longer diff leaves the red.
const NOT_FOUND = [/^(?:\w*Error: )?Executable not found in \$PATH: "([^"]+)"/u, /^(?:\w*Error: )?spawn(?:Sync)? (\S+) ENOENT\b/u,
  /^(?:\S*sh: )?(?:line )?(?:\d+: )?([\w.+-]+): (?:command )?not found\s*$/u];
/** The executable an undeclared scene's failure names, when this host really lacks it. */
export function undeclaredToolMissing(text: string | null, find: Which = which): string | null {
  for (const pattern of NOT_FOUND) {
    const tool = pattern.exec(text ?? '')?.[1];
    if (tool && TOOL_RE.test(tool) && !find(tool)) return `${TOOL_MISSING}${tool}`;
  }
  return null;
}

/** Desktop scenes draw the real pages; a checkout with only the root packages cannot, and every one of them went red there. */
export const PAGES_PACKAGES = 'pages packages (bun install --cwd apps/pwa)';
const PACKAGE_NOT_FOUND = /^(?:module load failed: )?(?:\w+: )?Cannot find (?:package|module) '((?:@[\w.-]+\/)?[\w.-]+)/u;
/** A failure on a package that apps/pwa declares and this checkout has not installed. An installed or undeclared one keeps the red. */
export function pagesPackagesMissing(text: string | null, root: string): string | null {
  const name = PACKAGE_NOT_FOUND.exec(text ?? '')?.[1];
  if (!name) return null;
  const pages = join(root, 'apps', 'pwa');
  let declared: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try { declared = JSON.parse(readFileSync(join(pages, 'package.json'), 'utf8')) as typeof declared; } catch { return null; }
  if (!declared.dependencies?.[name] && !declared.devDependencies?.[name]) return null;
  return existsSync(join(pages, 'node_modules', name)) ? null : `${TOOL_MISSING}${PAGES_PACKAGES}`;
}

/** The tools a run lacked when they are the only reason it is red: every failing row is infra-error for a missing tool. */
export function onlyToolsMissing(rows: readonly { readonly status: string; readonly verdicts: Readonly<Record<string, string>>; readonly firstDiff: string | null }[]): string | null {
  const failed = rows.filter(row => row.status === 'fail');
  const only = failed.length > 0 && failed.every(row => row.firstDiff && UNMEASURED.test(row.firstDiff)
    && Object.values(row.verdicts).length > 0 && Object.values(row.verdicts).every(verdict => verdict === 'infra-error'));
  return only ? [...new Set(failed.flatMap(row => row.firstDiff!.replace(TOOL_MISSING, '').split(', ')))].join(', ') : null;
}

/** The gate desk's reason for an evidence run that ended in TOOL_MISSING_EXIT: «infra …» re-queues it away from this host; a missing database is missing everywhere. */
export function toolMissingWhy(rc: number | null, output: string): string | null {
  if (rc === TOOL_MISSING_EXIT && output.includes(`UNMEASURED: ${NEEDS_DATABASE}`)) return NEEDS_DATABASE;
  if (rc === TOOL_MISSING_EXIT && output.includes(`UNMEASURED: ${NO_TYPE_ROOM}`)) return `infra ${NO_TYPE_ROOM}`;
  return rc === TOOL_MISSING_EXIT ? `infra ${TOOL_MISSING}${/tool missing: ([\w.+, -]+)/u.exec(output)?.[1]?.trim() ?? '?'}` : null;
}

const WORLDS = 'src/ux-sim/worlds';
const SHA40 = /^[0-9a-f]{40}$/u;
const IDENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
export type SceneToolsAt = { readonly tools: readonly string[] } | { readonly error: string };

/** Read scene declarations from the exact build tree; unknown or unreadable declarations fail closed. */
export function sceneToolsAtCommit(git: GitRead, commit: string, ref: string): SceneToolsAt {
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
  const rows: Array<{ id: string; tools: unknown; file: string }> = [];
  const shardScenes: string[] = [];
  for (const path of packPaths) {
    const text = show(path);
    if (text === null) return { error: `pack ${path} unreadable at ${commit.slice(0, 12)}` };
    let doc: { world?: unknown; scenarios?: unknown } | null;
    try { doc = parseYaml(text) as typeof doc; } catch (e) { return { error: `pack ${path} does not parse at ${commit.slice(0, 12)}: ${(e as Error).message.split('\n')[0]}` }; }
    if (!doc || doc.world !== world || !Array.isArray(doc.scenarios)) return { error: `pack ${path} is not a world ${world} pack at ${commit.slice(0, 12)}` };
    for (const row of doc.scenarios as Array<Record<string, unknown> | null>) {
      if (!row || typeof row.id !== 'string') return { error: `pack ${path} has a row without an id` };
      rows.push({ id: row.id, tools: row.tools, file: path });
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
    return expectOnly ? { tools: [] } : { error: `${ref} is no pack shard or scene at ${commit.slice(0, 12)}` };
  }
  const out = new Set<string>();
  for (const row of rows.filter((r) => scenes.includes(r.id))) {
    const field = sceneToolsField(row.tools);
    if (field === null) return { error: `${row.id} tools: must be a non-empty list of executable names (${row.file})` };
    for (const tool of field) out.add(tool);
  }
  return { tools: [...out].sort() };
}
