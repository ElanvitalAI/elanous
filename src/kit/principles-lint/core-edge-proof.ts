import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { contractFromCard, parseGoalContract, type GoalProof } from '../goal-contract/index.js';
import { readMemory, suggestReResolveEdges } from '../immune/memory-ledger.js';
import { sceneRegisteredIn, deviceWorldRegistered } from '../requirement-judge/sim-evidence-scenes.js';
import { loadSimWorldPack, type SimPackProblem } from '../../ux-sim/sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds, isValidSimWorldId } from '../../ux-sim/sim-world/world-registry.js';
import { SIM_WORLD_IDS } from '../../ux-sim/sim-world/types.js';
import type { PrincipleStage, PrincipleSubject } from './index.js';

const ROOT = resolve(import.meta.dir, '../../..');
interface ContractPolicy {
  schema: number;
  core_max: number;
  scenes_max: number;
  synthetic_prefixes: string[];
  docs_check_scene: string;
  default_device: string;
  device_paths: Record<string, string[]>;
  invalid_scene_drivers: string[];
  edge_catalogue: Record<string, { match: string; cases: Record<string, string> }>;
}

function isFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}
function isDir(dir: string): boolean {
  try { return statSync(dir).isDirectory(); } catch { return false; }
}
const SIM_WORLD_PACK_DIR = (): string => DEFAULT_SIM_WORLD_PACK_ROOT;
const worldExists = (world: string, root: string): boolean => {
  const packs = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
  return (resolve(root) !== ROOT && isDir(packs) ? discoverSimWorldIds(packs) : SIM_WORLD_IDS).includes(world);
};

function proofExists(proof: GoalProof, root: string, policy: ContractPolicy): boolean {
  if (proof.kind === 'synthetic') return policy.synthetic_prefixes.some(prefix => proof.ref === prefix || proof.ref.startsWith(prefix + ' '));
  if (proof.kind === 'sim') {
    const parts = /^([^/]+)\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)$/.exec(proof.ref);
    if (!parts) return false;
    const [, world, scene] = parts;
    if (proof.status === 'new') {
      const packs = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
      if (isFile(join(packs, `sim-world-${world}.yaml`)) || isDir(join(packs, 'packs', world!)) || isDir(join(packs, 'expect', world!))) sceneRow(world!, scene!, root);
      return worldExists(world!, root);
    }
    if (isDir(resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR())))) return !!sceneRow(world!, scene!, root);
    // JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: keyed by world/scene (the flat scene→world index kept one world per id, so
    // ops/BUILD-SIM-DEVICE read «missing» while supervisors held the id) · strict for every row (C0 is handled by rowProofExists)
    return sceneRegisteredIn(world!, scene!);
  }
  if (isAbsolute(proof.ref) || proof.ref.split(/[\\/]/).includes('..')) return false;
  const path = resolve(root, proof.ref);
  return isFile(path) || (proof.kind === 'test' && root === ROOT && inWorkingRepo(proof.ref)) || (proof.status === 'new' && /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) && isFile(path.replace(/\.(test|spec)(?=\.)/, '')));
}

// PROOF-READ-ON-MAIN — S: the conductor asks before a launch whether the proofs a goal names exist. C (12-25): it asked the files of the HQ checkout,
// which nobody moves, so every scene that landed after 12-21 was «unavailable»: 40 goals were sent back up to six times, then carded.
// Q: which tree answers? A: main, by its ref. The files answer only when that ref cannot be read.
interface OnMain { has(proof: GoalProof): boolean; scene(world: string, scene: string): { module: string; source: string; productFiles: readonly string[] } | null }
function onMain(root: string, ref: string): OnMain | null {
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
  const sha = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).stdout?.trim();
  if (!sha) return null;
  const show = (path: string): string | null => { const r = git('show', `${sha}:${path}`); return r.status === 0 ? r.stdout : null; };
  const named = (text: string, dirs: string[]): string[] => {
    const r = git('grep', '-lF', '-e', text, sha, '--', ...dirs);
    if (r.status !== 0 && r.status !== 1) throw new Error(`main is not readable: ${String(r.stderr).slice(0, 160)}`);
    return r.stdout.split('\n').filter(Boolean).map(line => line.slice(sha.length + 1));
  };
  const seen = new Map<string, ReturnType<OnMain['scene']>>();
  const scene: OnMain['scene'] = (world, id) => {
    const key = `${world}/${id}`, packs = 'src/ux-sim/worlds';
    if (seen.has(key)) return seen.get(key)!;
    let row: { module?: string } | undefined;
    const packFiles = named(id, [`${packs}/packs/${world}`, `${packs}/sim-world-${world}.yaml`]);
    const owners: string[] = [];
    for (const file of packFiles) {
      const pack = parse(show(file) ?? '') as { scenarios?: { id?: string; module?: string }[] } | null;
      const found = pack?.scenarios?.filter(s => s?.id === id) ?? [];
      owners.push(...found.map(() => file));
      row ??= found[0];
    }
    if (owners.length > 1) throw new Error(`sim scene ${world}/${id} duplicated in ${owners.join(' and ')}`);
    // A scene its own file names (expect shard + paired module, no pack row) is the same registration the runner loads.
    if (!row) {
      // The scene's own files: expect/<world>/<slug>.json beside sim-world/<world>/<slug>.ts, slug = the id in small letters.
      const slug = id.toLowerCase();
      const module = `src/ux-sim/sim-world/${world}/${slug}.ts`;
      if (show(`${packs}/expect/${world}/${slug}.json`) !== null && show(module) !== null) row = { module };
    }
    const source = row?.module ? show(row.module) : null;
    const productFiles = row ? named(`"${key}"`, [`${packs}/expect/${world}`, `${packs}/sim-world-expect.json`]).flatMap(file =>
      (JSON.parse(show(file) ?? '{}') as { entries?: Record<string, { productFiles?: string[] }> }).entries?.[key]?.productFiles ?? []) : [];
    const found = row?.module && source !== null ? { module: row.module, source, productFiles } : null;
    seen.set(key, found);
    return found;
  };
  return { scene, has: proof => {
    const [world, id] = proof.ref.split('/');
    return proof.kind === 'sim' ? !!world && !!id && scene(world, id) !== null : git('cat-file', '-e', `${sha}:${proof.ref}`).status === 0;
  } };
}

/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: the reserved C0 «build sim device <d>» row (and only it) exists once <d> has a world —
 *  a settled C0 (proof status exists) on graph needs no graph/BUILD-SIM-DEVICE scene; an ordinary row naming it still does. */
const reservedDeviceRow = (row: { id: string; claim?: string; proof: GoalProof }): string | null => {
  if (row.id !== 'C0' || row.proof.kind !== 'sim') return null;
  const m = /^([^/]+)\/BUILD-SIM-DEVICE$/.exec(row.proof.ref);
  return m && row.claim === `build sim device ${m[1]}` ? m[1]! : null;
};
function rowProofExists(row: { id: string; claim?: string; proof: GoalProof }, root: string, policy: ContractPolicy, main?: OnMain | null): boolean {
  const device = reservedDeviceRow(row);
  if (!device && main && row.proof.status !== 'new' && row.proof.kind !== 'synthetic' && !/(?:^[\\/]|\.\.)/.test(row.proof.ref)) return main.has(row.proof);
  if (!device) return proofExists(row.proof, root, policy);
  if (row.proof.status === 'new') return worldExists(device, root);
  if (resolve(root) !== ROOT) {
    // a PR head checkout: the device world must be a loadable pack in THAT checkout (no pack there = not settled)
    const packRoot = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
    return packRows(packRoot, device) !== undefined;
  }
  return deviceWorldRegistered(device);
}

/** CELL-DOOR-TEST-PROOF-REPO (OP 12-09): an installed build ships no *.test.ts, so a door run from the install refused every
 *  existing test proof («proof unavailable») and authors fell back to naming scenes nobody wrote (186/188 open contract cells).
 *  A test proof also exists when the repo the caller works in has it — on disk, or on its main branch (a landed PR's test). */
export function inWorkingRepo(ref: string, cwd: string = process.cwd()): boolean {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 5_000 });
  if (top.status !== 0 || !top.stdout.trim()) return false;
  const repo = top.stdout.trim();
  if (isFile(resolve(repo, ref))) return true;
  for (const rev of ['origin/main', 'main']) {
    if (spawnSync('git', ['cat-file', '-e', `${rev}:${ref}`], { cwd: repo, timeout: 5_000 }).status === 0) return true;
  }
  return false;
}

function targetPaths(subject: PrincipleSubject): string[] {
  const declared = (subject.goalText ?? '').split('## CONTRACT')[0]!.split('\n')
    .filter(line => /^\s*(?:[-*]\s+)?(?:target (?:paths|files)|changed (?:paths|files)|대상 (?:경로|파일)):/i.test(line))
    .flatMap(line => line.slice(line.indexOf(':') + 1).split(/[·,;\s]+/u))
    .map(path => path.replace(/^`+|`+$/g, ''))
    .filter(Boolean);
  return [...new Set([...(subject.targetPaths ?? []), ...declared].map(path => posix.normalize(path)))];
}

type PackRows = ReadonlyMap<string, { module: string }>;
const packMemo = new Map<string, { stamp: string; rows: PackRows; problems: SimPackProblem[] }>();

export function discardProofRows(root: string): void {
  const prefix = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR())) + sep;
  for (const key of packMemo.keys()) if (key.startsWith(prefix)) packMemo.delete(key);
}

function packRows(packRoot: string, world: string): PackRows | undefined {
  if (!isValidSimWorldId(world)) return undefined;
  const key = join(packRoot, world);
  const stamp = [packRoot, join(packRoot, `sim-world-${world}.yaml`),
    join(packRoot, 'packs', world), join(packRoot, 'expect', world)].map(path => {
    try { const st = statSync(path); return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}`; }
    catch { return ''; }
  }).join('|');
  const shards = join(packRoot, 'packs', world);
  let shardStamp = '';
  try { shardStamp = readdirSync(shards).filter(name => name.endsWith('.yaml')).sort().map(name => { const st = statSync(join(shards, name)); return `${name}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`; }).join('|'); } catch { /* loader reports an unreadable directory */ }
  const fullStamp = `${stamp}|${shardStamp}`;
  const previous = packMemo.get(key);
  if (previous?.stamp === fullStamp) return previous.rows;
  try {
    const problems: SimPackProblem[] = [];
    const rows = new Map(loadSimWorldPack(world, packRoot, undefined, undefined, p => problems.push(p)).scenarios.map(row => [row.id, row]));
    packMemo.set(key, { stamp: fullStamp, rows, problems });
    return rows;
  } catch (error) {
    packMemo.delete(key);
    throw error;
  }
}

/** A scene row from the packs of the repo the goal targets (`--repo`). */
function sceneRow(world: string, scene: string, root: string): { module?: string } | undefined {
  const packRoot = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
  if (!isDir(packRoot)) return resolve(root) === ROOT ? undefined : sceneRow(world, scene, ROOT);
  const rows = packRows(packRoot, world);
  const problem = packMemo.get(join(packRoot, world))?.problems.find(p => p.id === scene);
  if (problem) throw new Error(problem.message);
  return rows?.get(scene);
}

const CODE = /\.[cm]?[jt]sx?$/;
/** A declared directory target (`src/kit/foo/` · an existing directory) — a scene covers it by importing any file under it. */
const isDirTarget = (path: string, root: string): boolean => path.endsWith('/') || (!/\.[a-z0-9]+$/i.test(path) && isDir(resolve(root, path)));
/** Targets a scene must import: non-test code files (src/ux-sim included — a scene module covers itself) and declared directories. */
const sourceTargets = (paths: readonly string[], root = ROOT): string[] =>
  paths.filter(path => (CODE.test(path) && !/\.(?:test|spec)\./.test(path)) || isDirTarget(path, root));

/** The targeted source paths a scene module imports · `all` = a planned scene (no module yet) or no source targets. */
export interface SceneReadCache {
  expect: Map<string, { stamp: string; table: ReturnType<typeof import('../../ux-sim/sim-world/expect-load.js').readSimWorldExpectTable> }>;
  sources: Map<string, { stamp: string; imports: readonly string[] }>;
}
export const sceneReadCache = (): SceneReadCache => ({ expect: new Map(), sources: new Map() });

/** A missing or unreadable stamp must never validate an old read. */
function fileStamp(path: string): string {
  const s = statSync(path, { bigint: true });
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}
function expectStamp(legacy: string): string {
  try { return fileStamp(legacy); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const dir = join(dirname(legacy), 'expect');
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  return [fileStamp(dir), ...entries.flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.json')) return [`${path}:${fileStamp(path)}`];
    if (!entry.isDirectory()) return [];
    return [`${path}:${fileStamp(path)}`, ...readdirSync(path).filter(name => name.endsWith('.json')).sort().map(name => `${join(path, name)}:${fileStamp(join(path, name))}`)];
  })].join('|');
}

export function sceneImportedTargets(proof: GoalProof, paths: readonly string[], root = ROOT, main?: OnMain | null, cache?: SceneReadCache): ReadonlySet<string> | 'all' {
  const sourcePaths = sourceTargets(paths, root);
  if (!sourcePaths.length) return 'all';
  const [world, scene] = proof.ref.split('/');
  if (!world || !scene) return new Set();
  const landed = main?.scene(world, scene);
  const row = main && proof.status !== 'new' ? landed ?? undefined : landed ?? sceneRow(world, scene, root);
  // A planned scene is checked once its module exists.
  if (!row) return proof.status === 'new' ? 'all' : new Set();
  if (!row.module) return new Set();
  const module = resolve(root, row.module);
  const stem = (abs: string) => abs.replace(/\.[cm]?[jt]sx?$/, '');
  const files = sourcePaths.filter(path => !isDirTarget(path, root));
  const dirs = sourcePaths.filter(path => isDirTarget(path, root)).map(path => [resolve(root, path).replace(/\/+$/, '') + '/', path] as const);
  const byStem = new Map(files.map(path => [stem(resolve(root, path)), path] as const));
  // the scene module itself counts when it is a target (a goal that writes its own scene under src/ux-sim)
  const hits = (abs: string): string[] => [...(byStem.has(stem(abs)) ? [byStem.get(stem(abs))!] : []), ...dirs.filter(([dir]) => abs.startsWith(dir)).map(([, path]) => path)];
  const scan = (source: string): string[] => new Bun.Transpiler({ loader: 'tsx' }).scanImports(source)
    .filter(ref => ref.path.startsWith('.')).map(ref => ref.path);
  const imports = (refs: readonly string[]): string[] => refs.flatMap(ref => hits(resolve(dirname(module), ref)));
  try {
    if (landed) return new Set([...hits(module), ...landed.productFiles.flatMap(path => hits(resolve(root, path))), ...imports(scan(landed.source))]);
    const { readSimWorldExpectTable } = require('../../ux-sim/sim-world/expect-load.js') as typeof import('../../ux-sim/sim-world/expect-load.js');
    let productFiles: readonly string[] = [];
    try {
      const file = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()), 'sim-world-expect.json');
      let stamp: string | undefined;
      try { stamp = expectStamp(file); } catch { /* read again when the revision is unknown */ }
      const previous = cache?.expect.get(file);
      if (stamp === undefined) cache?.expect.delete(file);
      const table = stamp !== undefined && previous?.stamp === stamp ? previous.table : readSimWorldExpectTable(file);
      if (cache && stamp !== undefined && previous?.stamp !== stamp) cache.expect.set(file, { stamp, table });
      productFiles = table.entries[`${world}/${scene}`]?.productFiles ?? [];
    } catch { /* Missing expectations never add coverage. */ }
    let stamp: string | undefined;
    try { stamp = fileStamp(module); } catch { /* read again when the revision is unknown */ }
    const previous = cache?.sources.get(module);
    if (stamp === undefined) cache?.sources.delete(module);
    const refs = stamp !== undefined && previous?.stamp === stamp ? previous.imports : scan(readFileSync(module, 'utf8'));
    if (cache && stamp !== undefined && previous?.stamp !== stamp) cache.sources.set(module, { stamp, imports: refs });
    return new Set([...hits(module), ...productFiles.flatMap(path => hits(resolve(root, path))), ...imports(refs)]);
  } catch { return new Set(); }
}

export function sceneImportsTarget(proof: GoalProof, paths: readonly string[], root = ROOT, cache?: SceneReadCache): boolean {
  const hit = sceneImportedTargets(proof, paths, root, undefined, cache);
  return hit === 'all' || hit.size > 0;
}

/** CELL-DOOR-NO-KIND-MEANS-CODE (12-12 감사: the door skipped a cell with no dispatchKind while the fleet conductor
 *  (fleet-conductor.yaml board.eligible.unset_dispatch_kind) and supply-refill take that same cell as code — 957 contractless
 *  0.4.13 cells reached the board and 81 goal-rejected rows in 24h landed at conductor verify instead of at add time). The kind a
 *  cell without one is judged as = goal-contract.yaml `unset_dispatch_kind` (default code — the conductor's default) — for a declared
 *  writer (origin set); a refusal throws at the writer (checklist cellDoor → CliUserError with the fix line), never a silent drop. */
export function unsetDispatchKind(root = ROOT): string {
  try {
    const v = (parse(readFileSync(resolve(root, 'graphs/policies/goal-contract.yaml'), 'utf8')) as { unset_dispatch_kind?: unknown } | null)?.unset_dispatch_kind;
    return typeof v === 'string' && v.trim() ? v.trim() : 'code';
  } catch { return 'code'; }
}

export function checkCoreEdgeProof(stage: PrincipleStage, subject: PrincipleSubject): { error?: string; fix?: string; suggestions?: string[] } {
  // a declared writer (CLI hand · agent tool · generator — `origin` set) with no dispatchKind is judged as unset_dispatch_kind · store
  // calls without an origin are test/sim drivers (the same scope as done-proof-required) and keep the declared kind only
  const kind = subject.subject === 'cell' ? subject.dispatchKind ?? (subject.origin ? unsetDispatchKind() : undefined) : undefined;
  if (subject.subject === 'cell' && subject.contract === undefined && kind !== 'code' && !(stage === 'claim' && subject.doneCriterion)) return {};
  if (subject.subject === 'cell' && stage === 'cell-door' && subject.contract === undefined && subject.existingCard) return {};
  const result = subject.subject === 'cell' ? contractFromCard(subject) : subject.contract ?? parseGoalContract(undefined);
  try {
    const policy = parse(readFileSync(resolve(ROOT, 'graphs/policies/goal-contract.yaml'), 'utf8')) as ContractPolicy;
    if (policy?.schema !== 1 || !Number.isSafeInteger(policy.core_max) || policy.core_max < 1 || !Number.isSafeInteger(policy.scenes_max) || policy.scenes_max < 1
      || !Array.isArray(policy.synthetic_prefixes) || policy.synthetic_prefixes.some(p => typeof p !== 'string' || !p.trim()) || typeof policy.docs_check_scene !== 'string' || !policy.docs_check_scene.trim() || !policy.edge_catalogue || !policy.device_paths || !Array.isArray(policy.invalid_scene_drivers) || !SIM_WORLD_IDS.includes(policy.default_device)) {
      return { error: 'Invalid goal-contract proof policy' };
    }
    const paths = targetPaths(subject);
    const docsOnly = paths.length > 0 && paths.every(path => path.startsWith('docs/'));
    const { core, edges, sim, universe, proof_budget } = 'value' in result ? result.value
      : { core: [], edges: [], sim: undefined, universe: undefined, proof_budget: undefined };
    const docsScene = docsOnly && 'value' in result && !!result.value.edges_none_reason && core.some(row => row.proof.kind === 'sim' && row.proof.status === 'exists' && row.proof.ref === policy.docs_check_scene);
    const missing = 'value' in result ? result.incomplete ?? [] : ['sim', 'edges', 'universe'];
    const device = Object.entries(policy.device_paths).find(([, prefixes]) => paths.some(path => prefixes.some(prefix => path.startsWith(prefix))))?.[0] ?? policy.default_device;
    const slug = subject.id.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
    const scene = `${sim?.device ?? device}/GOAL-${slug ? slug + '-' : ''}PROOF`;
    const fix = docsOnly
      ? `Add edges_none_reason and a sim proof for ${policy.docs_check_scene}`
      : `Add sim: {device: ${device}, status: exists} · edges: [{id: E1, case: "Describe an input boundary", expect: pinned, proof: {kind: sim, ref: ${scene}, status: new}}] · universe: [{id: U1, universe: test, event: "Inject a synthetic event at the real entry point", proof: {kind: sim, ref: ${scene}, status: new}}]`;
    const rows = [...core, ...edges, ...(universe ?? [])];
    const main = subject.mainRef ? onMain(subject.repoRoot ?? ROOT, subject.mainRef) : null;
    const errors = rows.flatMap(row => {
      try {
        return rowProofExists(row, subject.repoRoot ?? ROOT, policy, main) ? [] : [`${row.id} proof unavailable: ${row.proof.ref} (missing)`];
      } catch (error) {
        return [`${row.id} proof unavailable: ${row.proof.ref} (unreadable: ${String(error)})`];
      }
    });
    // the command a completion runs must run the ref that was checked (a real test file as ref ⊕ another command is refused · #43818 r4)
    for (const row of rows) {
      const { kind, ref, command } = row.proof;
      if (command && (kind === 'test' || kind === 'sim') && !command.includes(ref)) errors.push(`${row.id} proof command does not run ${ref}: ${command}`);
    }
    if (!docsScene && missing.length) errors.unshift(`Incomplete contract: ${missing.join(', ')}`);
    for (const row of rows) {
      const driver = (row.proof as GoalProof & { driver?: unknown }).driver;
      if (typeof driver === 'string' && policy.invalid_scene_drivers.includes(driver)) errors.push(`${row.id} scene driver ${driver} is not a real entry point`);
    }
    if (!docsOnly) {
      // Every targeted source path needs a scene that imports it — one scene importing the first target does not prove the second.
      const covered = new Set<string>();
      let anySim = false;
      for (const row of rows) {
        if (row.proof.kind !== 'sim' || errors.some(error => error.startsWith(`${row.id} proof unavailable:`))) continue;
        anySim = true;
        // a settled C0 «build sim device» row (proof status exists on an existing device) covers like the planned device it was
        const hit = reservedDeviceRow(row) ? 'all' as const : sceneImportedTargets(row.proof, paths, subject.repoRoot ?? ROOT, main);
        if (hit !== 'all' && hit.size === 0) errors.push(`${row.id} scene must import a targeted entry point`);
        for (const path of hit === 'all' ? sourceTargets(paths, subject.repoRoot ?? ROOT) : hit) covered.add(path);
      }
      const uncovered = anySim ? sourceTargets(paths, subject.repoRoot ?? ROOT).filter(path => !covered.has(path)) : [];
      if (uncovered.length) errors.push(`No sim scene imports ${uncovered.join(', ')}`);
    }
    if (core.length > policy.core_max) errors.unshift(`At most ${policy.core_max} core rows allowed`);
    const scenes = new Set(rows.filter(row => row.proof.kind === 'sim').map(row => row.proof.ref));
    if (scenes.size > (proof_budget?.scenes_max ?? policy.scenes_max)) errors.push('Sim scenes exceed proof_budget.scenes_max');
    const corpus = subject.goalText ?? core.map(row => row.claim).join('\n');
    const suggestions = Object.entries(policy.edge_catalogue).flatMap(([group, entry]) => {
      if (!new RegExp(entry.match, 'i').test(corpus)) return [];
      return Object.entries(entry.cases).filter(([id, name]) => !edges.some(row => row.from_catalogue === `${group}/${id}` || row.case.toLowerCase().includes(name.toLowerCase())))
        .map(([id, name]) => `${name} (${group}/${id})`);
    });
    if (paths.length) {
      for (const suggestion of suggestReResolveEdges(paths, readMemory())) {
        if (!suggestions.includes(suggestion) && !edges.some(row => row.case.toLowerCase().includes(suggestion.toLowerCase()))) suggestions.push(suggestion);
      }
    }
    if ('error' in result) errors.unshift(result.error);
    return { ...(errors.length ? { error: errors.join(' · '), ...(missing.length ? { fix } : {}) } : {}), suggestions };
  } catch (error) {
    return { error: `Cannot read goal-contract proof policy: ${String(error)}` };
  }
}
