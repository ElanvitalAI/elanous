import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { contractFromCard, parseGoalContract, type GoalProof } from '../goal-contract/index.js';
import { readMemory, suggestReResolveEdges } from '../immune/memory-ledger.js';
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
const SIM_WORLD_PACK_DIR = (): string => (require('../../ux-sim/sim-world/kernel.js') as typeof import('../../ux-sim/sim-world/kernel.js')).SIM_WORLD_PACK_ROOT;

function proofExists(proof: GoalProof, root: string, policy: ContractPolicy): boolean {
  if (proof.kind === 'synthetic') return policy.synthetic_prefixes.some(prefix => proof.ref === prefix || proof.ref.startsWith(prefix + ' '));
  if (proof.kind === 'sim') {
    const parts = /^([^/]+)\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)$/.exec(proof.ref);
    if (!parts) return false;
    const [, world, scene] = parts;
    if (proof.status === 'new') return SIM_WORLD_IDS.some(id => id === world);
    if (resolve(root) !== ROOT && isDir(resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR())))) return !!sceneRow(world!, scene!, root);
    // JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: keyed by world/scene (the flat scene→world index kept one world per id, so
    // ops/BUILD-SIM-DEVICE read «missing» while supervisors held the id) · strict for every row (C0 is handled by rowProofExists)
    const { sceneRegisteredIn } = require('../requirement-judge/sim-evidence-scenes.js') as typeof import('../requirement-judge/sim-evidence-scenes.js');
    return sceneRegisteredIn(world!, scene!);
  }
  if (isAbsolute(proof.ref) || proof.ref.split(/[\\/]/).includes('..')) return false;
  const path = resolve(root, proof.ref);
  return isFile(path) || (proof.kind === 'test' && root === ROOT && inWorkingRepo(proof.ref)) || (proof.status === 'new' && /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) && isFile(path.replace(/\.(test|spec)(?=\.)/, '')));
}

/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: the reserved C0 «build sim device <d>» row (and only it) exists once <d> has a world —
 *  a settled C0 (proof status exists) on graph needs no graph/BUILD-SIM-DEVICE scene; an ordinary row naming it still does. */
const reservedDeviceRow = (row: { id: string; claim?: string; proof: GoalProof }): string | null => {
  if (row.id !== 'C0' || row.proof.kind !== 'sim') return null;
  const m = /^([^/]+)\/BUILD-SIM-DEVICE$/.exec(row.proof.ref);
  return m && row.claim === `build sim device ${m[1]}` ? m[1]! : null;
};
function rowProofExists(row: { id: string; claim?: string; proof: GoalProof }, root: string, policy: ContractPolicy): boolean {
  const device = reservedDeviceRow(row);
  if (!device) return proofExists(row.proof, root, policy);
  if (row.proof.status === 'new') return SIM_WORLD_IDS.some(id => id === device);
  if (resolve(root) !== ROOT) {
    // a PR head checkout: the device world must be a loadable pack in THAT checkout (no pack there = not settled)
    const packRoot = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
    return packRows(packRoot, device) !== undefined;
  }
  const { deviceWorldRegistered } = require('../requirement-judge/sim-evidence-scenes.js') as typeof import('../requirement-judge/sim-evidence-scenes.js');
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
  return [...(subject.targetPaths ?? []), ...declared].map(path => posix.normalize(path));
}

type PackRows = ReadonlyMap<string, { module: string }>;
const packMemo = new Map<string, { stamp: string; rows: PackRows }>();

function packRows(packRoot: string, world: string): PackRows | undefined {
  const worldId = SIM_WORLD_IDS.find(id => id === world);
  if (!worldId) return undefined;
  const key = join(packRoot, world);
  const stamp = [packRoot, join(packRoot, `sim-world-${world}.yaml`),
    join(packRoot, 'packs', world), join(packRoot, 'expect', world)].map(path => {
    try { const st = statSync(path); return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}`; }
    catch { return ''; }
  }).join('|');
  const previous = packMemo.get(key);
  if (previous?.stamp === stamp) return previous.rows;
  const { loadSimWorldPack } = require('../../ux-sim/sim-world/pack-loader.js') as typeof import('../../ux-sim/sim-world/pack-loader.js');
  try {
    const rows = new Map(loadSimWorldPack(worldId, packRoot).scenarios.map(row => [row.id, row]));
    packMemo.set(key, { stamp, rows });
    return rows;
  } catch {
    packMemo.delete(key);
    return undefined;
  }
}

/** A scene row from the packs of the repo the goal targets (`--repo`). */
function sceneRow(world: string, scene: string, root: string): { module?: string } | undefined {
  const packRoot = resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()));
  if (!isDir(packRoot)) return resolve(root) === ROOT ? undefined : sceneRow(world, scene, ROOT);
  return packRows(packRoot, world)?.get(scene);
}

const CODE = /\.[cm]?[jt]sx?$/;
/** A declared directory target (`src/kit/foo/` · an existing directory) — a scene covers it by importing any file under it. */
const isDirTarget = (path: string, root: string): boolean => path.endsWith('/') || (!/\.[a-z0-9]+$/i.test(path) && isDir(resolve(root, path)));
/** Targets a scene must import: non-test code files (src/ux-sim included — a scene module covers itself) and declared directories. */
const sourceTargets = (paths: readonly string[], root = ROOT): string[] =>
  paths.filter(path => (CODE.test(path) && !/\.(?:test|spec)\./.test(path)) || isDirTarget(path, root));

/** The targeted source paths a scene module imports · `all` = a planned scene (no module yet) or no source targets. */
export function sceneImportedTargets(proof: GoalProof, paths: readonly string[], root = ROOT): ReadonlySet<string> | 'all' {
  const sourcePaths = sourceTargets(paths, root);
  if (!sourcePaths.length) return 'all';
  const [world, scene] = proof.ref.split('/');
  if (!world || !scene) return new Set();
  const row = sceneRow(world, scene, root);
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
  try {
    const { readSimWorldExpectTable } = require('../../ux-sim/sim-world/expect-load.js') as typeof import('../../ux-sim/sim-world/expect-load.js');
    let productFiles: readonly string[] = [];
    try {
      const table = readSimWorldExpectTable(resolve(root, relative(ROOT, SIM_WORLD_PACK_DIR()), 'sim-world-expect.json'));
      productFiles = table.entries[`${world}/${scene}`]?.productFiles ?? [];
    } catch { /* Missing expectations never add coverage. */ }
    return new Set([...hits(module), ...productFiles.flatMap(path => hits(resolve(root, path))), ...new Bun.Transpiler({ loader: 'tsx' }).scanImports(readFileSync(module, 'utf8'))
      .filter(ref => ref.path.startsWith('.'))
      .flatMap(ref => hits(resolve(dirname(module), ref.path)))]);
  } catch { return new Set(); }
}

export function sceneImportsTarget(proof: GoalProof, paths: readonly string[], root = ROOT): boolean {
  const hit = sceneImportedTargets(proof, paths, root);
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
    const errors = rows.filter(row => !rowProofExists(row, subject.repoRoot ?? ROOT, policy)).map(row => `${row.id} proof unavailable: ${row.proof.ref}`);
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
        if (row.proof.kind !== 'sim' || !rowProofExists(row, subject.repoRoot ?? ROOT, policy)) continue;
        anySim = true;
        // a settled C0 «build sim device» row (proof status exists on an existing device) covers like the planned device it was
        const hit = reservedDeviceRow(row) ? 'all' as const : sceneImportedTargets(row.proof, paths, subject.repoRoot ?? ROOT);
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
