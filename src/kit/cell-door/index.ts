// CELL-DOOR-PROOF-SCAFFOLD (OP 12-09 · 대표 21:0x «칸 등록 절차를 가이드·정책·유틸·장치로») — the cell door makes the right path the easy path.
//   `eln work cell new <ID>`    writes the goal-contract@1 YAML from the policy (graphs/policies/cell-door.yaml), scaffolds every planned
//                            scene (SimKit · red until real) in the repo, writes the E4 command and lists the files the PR must carry.
//   `eln work cell check`    refuses a PR head whose cell names a scene that is not registered there (or is still red) — by name.
//   `eln work cell proof-gaps`    the board's contract cells whose scenes are missing, grouped by owner (supply, not a ceiling).
// World-general: a cell/contract is a product concept (anyone's automations/goals) — no host, seat or HQ path literals here.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import type { Command } from 'commander';
import { parse, stringify } from 'yaml';
import { contractFromCard, missingContractBlocks, parseGoalContract, type GoalContract, type GoalProof } from '../goal-contract/index.js';
import { isCodeCell } from '../contract-intake/draft.js';
import type { ChecklistDispatchKind, ChecklistKind } from '../../release-loop/checklist.js';
import { authorOrgGoalContract } from '../../org/org-contract.js';
import { CELL_ID_RE, CONTRACT_SCENE_PLAN, SCENE_REF_RE, formatContractScene, parseContractScene, runContractScenes, type ContractScene, type ContractSceneVerdict } from '../contract-gate/index.js';
import type { SimWorldPackId } from '../../ux-sim/sim-world/types.js';
import { diskPackFiles, type PackFiles } from '../../ux-sim/sim-world/world-registry.js';

const ROOT = resolve(import.meta.dir, '../../..');
const proofTrace = channel('elanous.cell-proof');
// CONTRACT-GATE-CENTRAL: one grammar for scene refs and cell ids (the plan line · the worker · pregate.py share it)
const SCENE_REF = SCENE_REF_RE;
const CELL_ID = CELL_ID_RE;

export type ProofKindName = 'scene' | 'new-scene' | 'test' | 'synthetic';
const PROOF_KINDS: readonly ProofKindName[] = ['scene', 'new-scene', 'test', 'synthetic'];

export interface CellDoorPolicy {
  readonly proofKinds: Readonly<Record<string, readonly ProofKindName[]>>;
  readonly syntheticCountsGreen: boolean;
  readonly security4: 'post-land' | 'pre-land';
  readonly sceneRegistry: string;
  readonly sceneExpectGreen: boolean;
  readonly e4: { readonly cli: string; readonly scene: string; readonly test: string };
  readonly defaultWorld: string;
  /** contract rows a landed PR's passed focused test may prove (code claims) · the rest keep their scene (behavior · live · edge) */
  readonly testProvesRows: readonly ('core' | 'universe' | 'edges')[];
  /** CONTRACT-GATE-CENTRAL: core-proof also plans the present core scenes for the pregate worker to RUN on the gate tree */
  readonly runCoreScenes?: boolean;
}

export const cellDoorPolicyPath = (root = ROOT): string => join(root, 'graphs', 'policies', 'cell-door.yaml');

/** Parse graphs/policies/cell-door.yaml (pure) — a malformed policy throws (the door never opens on a typo). */
export function parseCellDoorPolicy(src: string): CellDoorPolicy {
  const d = parse(src) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('cell-door policy: schema 1 required');
  const kinds: Record<string, ProofKindName[]> = {};
  for (const [k, v] of Object.entries(d.proof_kinds ?? {})) {
    if (!Array.isArray(v) || !v.length || v.some(x => !PROOF_KINDS.includes(x))) throw new Error(`cell-door policy: proof_kinds.${k} must list ${PROOF_KINDS.join('|')}`);
    kinds[k] = v as ProofKindName[];
  }
  if (!kinds.default) throw new Error('cell-door policy: proof_kinds.default required');
  const str = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`cell-door policy: ${name} required`); return v; };
  if (d.security4 !== 'post-land' && d.security4 !== 'pre-land') throw new Error('cell-door policy: security4 must be post-land|pre-land');
  return {
    proofKinds: kinds, syntheticCountsGreen: d.synthetic_counts_green === true, security4: d.security4,
    sceneRegistry: str(d.scene_registry, 'scene_registry'), sceneExpectGreen: d.scene_expect_green !== false,
    e4: { cli: str(d.e4?.cli, 'e4.cli'), scene: str(d.e4?.scene, 'e4.scene'), test: str(d.e4?.test, 'e4.test') }, defaultWorld: str(d.default_world, 'default_world'),
    runCoreScenes: d.contract_gate?.run_core_scenes === true,
    testProvesRows: (() => { const v = d.retarget?.test_proves; if (!Array.isArray(v) || !v.length || v.some((x: unknown) => x !== 'core' && x !== 'universe' && x !== 'edges')) throw new Error('cell-door policy: retarget.test_proves must list core|universe|edges'); return v; })(),
  };
}
export const loadCellDoorPolicy = (root = ROOT): CellDoorPolicy => parseCellDoorPolicy(readFileSync(cellDoorPolicyPath(root), 'utf8'));

// ── scene registry of a checkout (packs ⊕ expect shards of the repo the PR targets) ───────────────────────────────────────
export interface SceneRow { readonly world: string; readonly expect: 'green' | 'red' | null; readonly problem?: string }
/** scene id → { world, expect } read from `<root>/<policy.scene_registry>` — the PR head's own tree when root is its checkout. */
export function sceneRegistry(root: string, policy: CellDoorPolicy, files: PackFiles = diskPackFiles): ReadonlyMap<string, SceneRow> {
  const out = new Map<string, SceneRow>();
  const packRoot = join(root, policy.sceneRegistry);
  if (!files.exists(packRoot)) return out;
  const kernel = require('../../ux-sim/sim-world/kernel.js') as typeof import('../../ux-sim/sim-world/kernel.js');
  const { discoverSimWorldIds } = require('../../ux-sim/sim-world/world-registry.js') as typeof import('../../ux-sim/sim-world/world-registry.js');
  const expects = expectRows(packRoot, files);
  for (const world of discoverSimWorldIds(packRoot, files)) {
    const problems: import('../../ux-sim/sim-world/pack-loader.js').SimPackProblem[] = [];
    const rows = kernel.loadSimWorldPack(world, packRoot, undefined, files, p => problems.push(p)).scenarios;
    for (const problem of problems) {
      if (!problem.id) continue;
      const row: SceneRow = { world, expect: null, problem: problem.message };
      out.set(`${world}/${problem.id}`, row);
      if (!out.has(problem.id)) out.set(problem.id, row);
    }
    // A pack with no scene row is still a device world, as read by settledDeviceRow.
    out.set(`${world}/`, { world, expect: null });
    for (const row of rows) {
      const scene = { world, expect: expects.get(`${world}/${row.id}`) ?? null };
      out.set(`${world}/${row.id}`, scene);
      // A bare id is only a fallback; qualified keys preserve every world's registration.
      if (!out.has(row.id)) out.set(row.id, scene);
    }
  }
  return out;
}
/** The registry row of `world/scene` — by the pair (every world of a shared id), then a bare-keyed registry whose row is that world. */
export function sceneAt(registry: ReadonlyMap<string, SceneRow>, world: string, scene: string): SceneRow | undefined {
  const pair = registry.get(`${world}/${scene}`);
  if (pair) return pair;
  const bare = registry.get(scene);
  return bare?.world === world ? bare : undefined;
}
/** A world with at least one registered scene in `registry`. */
const worldIn = (registry: ReadonlyMap<string, SceneRow>, world: string): boolean => registry.has(`${world}/`) || [...registry.values()].some(row => row.world === world);
/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE: the reserved C0 «build sim device <d>» row is settled when <d> already has a world. */
const settledDeviceRow = (row: { id: string; proof: GoalProof }, registry: ReadonlyMap<string, SceneRow>): boolean => {
  const m = row.id === 'C0' && row.proof.kind === 'sim' ? /^([a-z][a-z0-9-]*)\/BUILD-SIM-DEVICE$/u.exec(row.proof.ref) : null;
  return !!m && worldIn(registry, m[1]!);
};
function expectRows(packRoot: string, from: PackFiles): Map<string, 'green' | 'red'> {
  const out = new Map<string, 'green' | 'red'>();
  const dir = join(packRoot, 'expect');
  if (!from.exists(dir)) return out;
  const files: string[] = [];
  for (const name of from.list(dir)) {
    const p = join(dir, name);
    if (name.endsWith('.json')) files.push(p);
    else if (!from.isFile(p)) for (const f of from.list(p)) if (f.endsWith('.json')) files.push(join(p, f));
  }
  for (const file of files) {
    // A missing/unreadable shard is an I/O failure, not an absent expectation.
    const text = from.read(file);
    try {
      const t = JSON.parse(text) as { entries?: Record<string, { expect?: string }> };
      for (const [key, row] of Object.entries(t.entries ?? {})) {
        const k = key.replace(/@(legacy|graph)$/u, '');
        if (row?.expect === 'green' || row?.expect === 'red') { if (out.get(k) !== 'red') out.set(k, row.expect); }
      }
    } catch { /* a malformed shard is the sim kernel's finding, not this door's */ }
  }
  return out;
}

// ── gaps: the contract's scene proofs that cannot settle on a tree ─────────────────────────────────────────────────────────
export interface SceneGap { readonly ref: string; readonly why: 'unregistered' | 'red' | 'wrong-world'; readonly detail?: string }

/** A split child must not register a proof that is merely a name. Planned scenes
 * must already have all their shards and be listed among the child's PR files. */
export function splitProofRefusal(contract: GoalContract, repo: string, files: readonly string[], policy: CellDoorPolicy): string | null {
  const registry = sceneRegistry(repo, policy);
  for (const { proof: rawProof } of proofRows(contract)) {
    const proof = splitResolvedProof(rawProof, contract, policy);
    if (proof.kind === 'test') {
      if (!existingSplitTest(repo, proof.ref)) return `test proof not found: ${proof.ref} — supply an existing test`;
      continue;
    }
    if (proof.kind !== 'sim') return `unsupported split proof: ${proof.ref} — supply an existing scene or test, or plan a scene`;
    const match = SCENE_REF.exec(proof.ref);
    if (!match) return `invalid scene proof: ${proof.ref} — use <world>/<SCENE>`;
    const row = sceneAt(registry, match[1]!, match[2]!);
    if (row?.problem) return row.problem;
    if (row?.world === match[1] && proof.status === 'exists') {
      if (!existingSplitScene(repo, policy, match[1]!, match[2]!)) return `scene module not found: ${proof.ref} — restore the registered scene`;
      continue;
    }
    const slug = match[2]!.toLowerCase();
    const world = match[1]!;
    const shards = [`src/ux-sim/sim-world/${world}/${slug}.ts`, `${policy.sceneRegistry}/packs/${world}/${slug}.yaml`, `${policy.sceneRegistry}/expect/${world}/${slug}.json`];
    if (row?.world !== world || !shards.every(file => files.includes(file) && existsSync(join(repo, file)))) return `scene proof not registered: ${proof.ref} — scaffold its shards and include them in the implementing PR`;
  }
  return null;
}
const proofRows = (c: GoalContract): { id: string; proof: GoalProof }[] => [...c.core, ...c.edges, ...(c.universe ?? [])];

function splitResolvedProof(proof: GoalProof, contract: GoalContract, policy: CellDoorPolicy): GoalProof {
  if (proof.kind !== 'synthetic') return proof;
  const test = proofRows(contract).find(row => row.proof.kind === 'test' && policy.e4.test.replace('{ref}', row.proof.ref) === proof.ref);
  if (test) return test.proof;
  const match = /^eln sim run ([a-z][a-z0-9-]*\/[A-Z][A-Z0-9-]*)(?:\s|$)/u.exec(proof.ref);
  if (!match) return proof;
  const ref = match[1]!;
  const planned = proofRows(contract).some(row => row.proof.kind === 'sim' && row.proof.ref === ref && row.proof.status === 'new');
  return { kind: 'sim', ref, status: planned ? 'new' : 'exists' };
}

function existingSplitScene(repo: string, policy: CellDoorPolicy, world: string, scene: string): boolean {
  try {
    const kernel = require('../../ux-sim/sim-world/kernel.js') as typeof import('../../ux-sim/sim-world/kernel.js');
    const row = kernel.loadSimWorldPack(world as SimWorldPackId, join(repo, policy.sceneRegistry), undefined, undefined, () => {}).scenarios.find(item => item.id === scene);
    return !!row && existingSplitFile(repo, row.module);
  } catch { return false; }
}

function existingSplitTest(repo: string, ref: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(ref) && existingSplitFile(repo, ref);
}

function existingSplitFile(repo: string, ref: string): boolean {
  try {
    const root = realpathSync(repo);
    const path = realpathSync(resolve(root, ref));
    return path.startsWith(root + '/') && statSync(path).isFile();
  } catch { return false; }
}

/** Resolve child proofs against the target checkout. Only explicitly planned
 * scenes may be scaffolded; an unregistered `exists` reference is refused. */
export function planSplitProofs(contract: GoalContract, repo: string, policy: CellDoorPolicy): { scenes: string[]; files: string[] } {
  const registry = sceneRegistry(repo, policy);
  const { planSimKitScene, sceneFileInAnySpelling } = require('../../ux-sim/simkit/scaffold.js') as typeof import('../../ux-sim/simkit/scaffold.js');
  const scenes = new Set<string>();
  const files = new Set<string>();
  for (const { proof: rawProof } of proofRows(contract)) {
    const proof = splitResolvedProof(rawProof, contract, policy);
    if (proof.kind === 'test') {
      if (!existingSplitTest(repo, proof.ref)) throw new Error(`test proof not found: ${proof.ref} — supply an existing test`);
      continue;
    }
    if (proof.kind !== 'sim') throw new Error(`unsupported split proof: ${proof.ref} — supply an existing scene or test, or plan a scene`);
    const match = SCENE_REF.exec(proof.ref);
    if (!match) throw new Error(`invalid scene proof: ${proof.ref} — use <world>/<SCENE>`);
    const row = sceneAt(registry, match[1]!, match[2]!);
    if (row?.problem) throw new Error(row.problem);
    if (row?.world === match[1]) {
      if (!existingSplitScene(repo, policy, match[1]!, match[2]!)) throw new Error(`scene module not found: ${proof.ref} — restore the registered scene`);
      if (proof.status === 'new') {
        const slug = match[2]!.toLowerCase();
        const shards = [`src/ux-sim/sim-world/${match[1]}/${slug}.ts`, `${policy.sceneRegistry}/packs/${match[1]}/${slug}.yaml`, `${policy.sceneRegistry}/expect/${match[1]}/${slug}.json`];
        for (const file of shards) {
          if (!existingSplitFile(repo, file)) throw new Error(`scene scaffold missing: ${file} — restore the planned shard`);
          files.add(file);
        }
      }
      continue;
    }
    if (row || proof.status !== 'new') throw new Error(`scene proof not registered: ${proof.ref} — use a registered scene or explicitly plan a new scene`);
    if (scenes.has(proof.ref)) continue;
    const plan = planSimKitScene(proof.ref, { repoRoot: repo, packRoot: join(repo, policy.sceneRegistry) });
    for (const path of Object.keys(plan.files)) {
      // in any spelling: a Linux server would not see `MY-SCENE.ts` when it asks for `my-scene.ts`
      const here = sceneFileInAnySpelling(path);
      if (here) throw new Error(`scene scaffold would overwrite ${relative(repo, here)} — resolve the conflict first`);
      files.add(relative(repo, path));
    }
    scenes.add(proof.ref);
  }
  return { scenes: [...scenes], files: [...files] };
}

/** Materialize exactly the planned shards inside the implementing checkout. */
export function scaffoldSplitProofs(contract: GoalContract, repo: string, policy: CellDoorPolicy, expectedFiles: readonly string[]): string[] {
  const plan = planSplitProofs(contract, repo, policy);
  if (plan.files.some(file => !expectedFiles.includes(file))) throw new Error('split proof scaffold is absent from the implementing PR file list');
  const { writeSimKitScene } = require('../../ux-sim/simkit/scaffold.js') as typeof import('../../ux-sim/simkit/scaffold.js');
  for (const scene of plan.scenes) writeSimKitScene(scene, { repoRoot: repo, packRoot: join(repo, policy.sceneRegistry), cell: contract.goal });
  return plan.files;
}

/** Every sim proof of the contract that is not a registered scene of `registry` (or is still red there) — named, deduplicated. */
export function contractSceneGaps(contract: GoalContract, registry: ReadonlyMap<string, SceneRow>, policy: Pick<CellDoorPolicy, 'sceneExpectGreen'>): SceneGap[] {
  const seen = new Map<string, SceneGap>();
  for (const r of proofRows(contract)) {
    const { proof } = r;
    if (proof.kind !== 'sim' || seen.has(proof.ref) || settledDeviceRow(r, registry)) continue;
    const m = SCENE_REF.exec(proof.ref);
    const row = m ? sceneAt(registry, m[1]!, m[2]!) ?? registry.get(m[2]!) : undefined;
    if (row?.problem) seen.set(proof.ref, { ref: proof.ref, why: 'unregistered', detail: row.problem });
    else if (!m || !row) seen.set(proof.ref, { ref: proof.ref, why: 'unregistered' });
    else if (row.world !== m[1]) seen.set(proof.ref, { ref: proof.ref, why: 'wrong-world' });
    else if (policy.sceneExpectGreen && row.expect !== 'green') seen.set(proof.ref, { ref: proof.ref, why: 'red' });
  }
  return [...seen.values()];
}

/** CELL-CORE-PROOF-AT-READY: the scene registry of a PR head, read from `repo` without a checkout (the registry files ⊕ the
 *  sim-world names, in memory) — the one reader dev-review post-impl and the pregate core-proof step share. Throws when the head is unreadable. */
export function headSceneRegistry(repo: string, head: string, policy: CellDoorPolicy): ReadonlyMap<string, SceneRow> {
  proofTrace.publish('headSceneRegistry');
  // git archive rejects even one unmatched pathspec. An empty but readable tree
  // has no registered scenes, while an unknown commit remains unmeasured.
  const files = headPackFiles(repo, head, policy);
  return files ? sceneRegistry(HEAD_ROOT, policy, files) : new Map();
}
export const HEAD_ROOT = '/pr-head';   // a name for the commit in memory, never a folder on this machine
const GIT_READ_MAX_BYTES = 512 * 1024 * 1024;   // not-policy: the room of one git answer · 12-25: 12,400 registry files are 60 MB
/** HEAD-REGISTRY-IN-MEMORY: the names under the registry and sim-world, and the registry files' text, by two git reads. Until 12-25 the commit
 *  was unpacked into a temp folder: 22,700 files written and deleted again for each PR read, every few minutes on HQ. null = no registry there. */
export function headPackFiles(repo: string, head: string, policy: Pick<CellDoorPolicy, 'sceneRegistry'>, world?: string): PackFiles | null {
  const git = (args: string[], input?: string): Buffer => {
    const r = spawnSync('git', args, { cwd: repo, maxBuffer: GIT_READ_MAX_BYTES, ...(input === undefined ? {} : { input }) });
    if (r.status !== 0) throw new Error('PR head scene registry unavailable');
    return r.stdout;
  };
  const text = new Map<string, string>(), names = new Map<string, Set<string>>(), wanted: { path: string; sha: string }[] = [];
  if (world !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(world)) throw new Error('invalid scene world');
  const registryPaths = world === undefined ? [policy.sceneRegistry] : [
    `${policy.sceneRegistry}/sim-world-${world}.yaml`, `${policy.sceneRegistry}/packs/${world}`, `${policy.sceneRegistry}/expect/${world}`,
  ];
  for (const row of git(['ls-tree', '-r', '-z', head, '--', ...registryPaths, 'src/ux-sim/sim-world']).toString('utf8').split('\0')) {
    const [, sha, rel] = /^\d+ blob ([0-9a-f]+)\t(.+)$/su.exec(row) ?? [];
    if (!sha || !rel) continue;
    const path = join(HEAD_ROOT, rel);
    text.set(path, '');
    if (rel.startsWith(`${policy.sceneRegistry}/`) && /\.(yaml|json)$/u.test(rel)) wanted.push({ path, sha });
    for (let at = path; at !== HEAD_ROOT;) {
      const dir = dirname(at), known = names.get(dir);
      if (known) { known.add(basename(at)); break; }
      names.set(dir, new Set([basename(at)])); at = dir;
    }
  }
  if (!names.has(join(HEAD_ROOT, policy.sceneRegistry))) return null;
  const said = git(['cat-file', '--batch'], wanted.map(w => `${w.sha}\n`).join(''));
  let at = 0;
  for (const w of wanted) {
    const line = said.indexOf(10, at), size = Number(/ blob (\d+)$/u.exec(said.toString('utf8', at, line))?.[1] ?? NaN);
    if (line < 0 || !Number.isFinite(size) || line + 1 + size > said.length) throw new Error('PR head scene registry unavailable');
    text.set(w.path, said.toString('utf8', line + 1, line + 1 + size)); at = line + 1 + size + 1;
  }
  const read = (path: string): string => { const t = text.get(path); if (t === undefined) throw new Error(`${names.has(path) ? 'EISDIR: a folder stands where a file is read' : 'ENOENT: not in this commit'}: ${path}`); return t; };
  return { exists: p => text.has(p) || names.has(p), list: d => [...names.get(d) ?? []], isFile: p => text.has(p), read };
}

/** CELL-CORE-PROOF-AT-READY: one cell's contract scene check on a registry — `core` = the core rows only (the claim's own proof ·
 *  the pregate gate) · `all` = every proof row (dev-review post-impl). Same gaps function, same refusal line. */
export function cellProofCheck(cell: string, contract: GoalContract, registry: ReadonlyMap<string, SceneRow>, policy: Pick<CellDoorPolicy, 'sceneExpectGreen'>,
  opts: { scope: 'core' | 'all'; e4Missing?: boolean }): { gaps: SceneGap[]; refusal: string | null } {
  proofTrace.publish(`cellProofCheck ${opts.scope} ${cell}`);
  const scoped = opts.scope === 'core' ? { ...contract, edges: [], universe: [] } : contract;
  const gaps = contractSceneGaps(scoped, registry, policy);
  return { gaps, refusal: cellCheckRefusal(cell, gaps, opts.e4Missing === true) };
}

export interface CoreProofOut {
  /** cells the PR names that are on the board */
  readonly cells: string[];
  /** of those, the ones with a readable contract (the only ones checked — no contract / no cell = no effect) */
  readonly checked: string[];
  readonly unreadable: string[];
  /** `core-proof-absent: <cell>·<scene>` per missing core scene */
  readonly absent: string[];
  /** sha256 of the bound cells' contracts as read now (id-sorted) — the RED lane keeps it; the same head relaunched with the same
   *  hash is refused from that lane without reading the head again (a changed contract is checked again) */
  readonly contractHash: string;
  /** CONTRACT-GATE-CENTRAL: the checked cells' core scenes that ARE registered on the head — the pregate worker runs them */
  readonly scenes?: ContractScene[];
}
/** CONTRACT-GATE-CENTRAL: a contract's core sim rows that are registered (settled) on `registry` — the scenes to RUN. The reserved
 *  C0 «build sim device» row is a world, not a scene, and an unregistered row is core-proof's own absent line (never planned). */
export function coreContractScenes(cell: string, contract: GoalContract, registry: ReadonlyMap<string, SceneRow>, policy: Pick<CellDoorPolicy, 'sceneExpectGreen'>): ContractScene[] {
  const gaps = new Set(contractSceneGaps({ ...contract, edges: [], universe: [] }, registry, policy).map(g => g.ref));
  const out: ContractScene[] = [];
  for (const r of contract.core) {
    if (r.proof.kind !== 'sim' || gaps.has(r.proof.ref) || settledDeviceRow(r, registry) || !SCENE_REF.test(r.proof.ref)) continue;
    if (!out.some(s => s.ref === r.proof.ref)) out.push({ cell, ref: r.proof.ref });
  }
  return out;
}
/** CELL-CORE-PROOF-AT-READY: the board cells a PR binds — its declared «칸:» cells, else the board ids in its title. */
export function prBoundCells(pr: { readonly title: string; readonly body?: string | null; readonly headRef?: string | null }, board: readonly BoardCell[]): string[] {
  const { prCellBinding } = require('../../land-graph/cell-link.js') as typeof import('../../land-graph/cell-link.js');
  const b = prCellBinding(pr, board.map(({ id }) => ({ id }))); // only declared and title names are read here
  return [...new Set(b.declared.length ? b.declared : b.title)].filter(id => board.some(i => i.id === id)).sort();
}
/** sha256 over the bound cells' contracts as stored now (id-sorted · a cell without one counts as null) ⊕ the policy value the check reads. */
export function coreProofContractHash(cells: readonly string[], board: readonly BoardCell[], policy: Pick<CellDoorPolicy, 'sceneExpectGreen'>): string {
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  // the judgment's inputs: the contracts ⊕ the policy value the check reads (#47182 r1e should — a policy change re-checks)
  return createHash('sha256').update(JSON.stringify({ sceneExpectGreen: policy.sceneExpectGreen, cells: cells.map(id => [id, board.find(i => i.id === id)?.contract ?? null]) })).digest('hex');
}

/** CELL-CORE-PROOF-AT-READY: the PR's bound cells (prCellBinding · its declared «칸:» cells, else the board ids in its title — a
 *  declaration wins, so a title that merely mentions another cell never binds it) → their core contract scenes on the PR head. */
export function prCoreProof(pr: { readonly title: string; readonly body?: string | null; readonly headRef?: string | null }, board: readonly BoardCell[],
  registry: () => ReadonlyMap<string, SceneRow>, policy: Pick<CellDoorPolicy, 'sceneExpectGreen'>): CoreProofOut {
  const cells = prBoundCells(pr, board);
  const contractHash = coreProofContractHash(cells, board, policy);
  const checked: string[] = []; const unreadable: string[] = []; const absent: string[] = []; const scenes: ContractScene[] = [];
  let reg: ReadonlyMap<string, SceneRow> | null = null;
  for (const id of cells) {
    const raw = board.find(i => i.id === id)?.contract;
    if (!raw) continue;
    const parsed = parseGoalContract(raw);
    if (!('value' in parsed)) { unreadable.push(id); continue; }
    checked.push(id);
    reg ??= registry();
    for (const g of cellProofCheck(id, parsed.value, reg, policy, { scope: 'core' }).gaps) absent.push(`core-proof-absent: ${id}·${g.ref}${g.detail ? ` (${g.detail})` : g.why === 'unregistered' ? '' : ` (${g.why})`}`);
    scenes.push(...coreContractScenes(id, parsed.value, reg, policy));
  }
  return { cells, checked, unreadable, absent, contractHash, scenes };
}

/** CELL-CORE-PROOF-AT-READY: the `eln work cell core-proof` body (gh and the board are its ports — the scene mocks only gh).
 *  code 1 = a valid contract's core scene absent (RED · its lines · an unreadable contract beside it is named on stderr) ·
 *  0 = pass or no contract cell bound · 2 = unmeasured (an unreadable contract · gh / head / registry failure) — never a pass. */
export async function corePrProofRun(o: { pr: string; head: string; repo: string; ifHash?: string }, ports: { prView(pr: string): string | null; board(): Promise<BoardCell[]> | BoardCell[] }):
  Promise<{ code: 0 | 1 | 2 | 3; stdout: string; stderr: string; out?: CoreProofOut }> {
  try {
    if (!/^[1-9][0-9]*$/u.test(o.pr) || !/^[0-9a-f]{40}$/u.test(o.head)) throw new Error('core-proof: --pr <n> --head <40-hex sha>');
    const raw = ports.prView(o.pr);
    if (raw === null) throw new Error(`core-proof: gh pr view ${o.pr} failed`);
    const pr = JSON.parse(raw) as { title: string; body?: string; headRefName?: string; headRefOid?: string };
    if (pr.headRefOid && pr.headRefOid !== o.head) throw new Error(`core-proof: PR head moved (${pr.headRefOid.slice(0, 12)} ≠ ${o.head.slice(0, 12)})`);
    const policy = loadCellDoorPolicy();
    const board = await ports.board();
    const view = { title: pr.title, body: pr.body ?? '', headRef: pr.headRefName ?? null };
    // code 3 = the bound contracts are exactly the ones a RED lane of this head was judged on — the launcher refuses from that lane
    // (no head read) · any change → the full check below
    const hash = coreProofContractHash(prBoundCells(view, board), board, policy);
    if (o.ifHash && o.ifHash === hash) return { code: 3, stdout: `core-proof-unchanged ${hash}`, stderr: '' };
    const out = prCoreProof(view, board, () => headSceneRegistry(o.repo, o.head, policy), policy);
    const unreadable = out.unreadable.length ? `core-proof unmeasured: contract unreadable ${out.unreadable.join(' ')}` : '';
    if (out.absent.length) return { code: 1, stdout: [...out.absent, `core-proof-contract ${out.contractHash}`].join('\n'), stderr: unreadable, out };
    if (out.unreadable.length) return { code: 2, stdout: '', stderr: unreadable, out };
    // CONTRACT-GATE-CENTRAL: the plan — the present core scenes the pregate worker runs on the gate tree (policy contract_gate)
    const plan = policy.runCoreScenes ? (out.scenes ?? []).map(s => `${CONTRACT_SCENE_PLAN}${formatContractScene(s)}`) : [];
    return { code: 0, stdout: [`PASS core-proof #${o.pr}: ${out.checked.length ? `core scenes present (${out.checked.join(' ')})` : 'no contract cell bound — no effect'}`, ...plan].join('\n'), stderr: '', out };
  } catch (error) {
    return { code: 2, stdout: '', stderr: `core-proof unmeasured: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The refusal line of a PR head — the exact scene ids, never a bare «incomplete». Empty = pass. */
export function cellCheckRefusal(cell: string, gaps: readonly SceneGap[], e4Missing: boolean): string | null {
  if (!gaps.length && !e4Missing) return null;
  const parts = [
    ...(gaps.some(g => g.why === 'unregistered') ? [`scene not registered on this head: ${gaps.filter(g => g.why === 'unregistered').map(g => g.detail ? `${g.ref} (${g.detail})` : g.ref).join(', ')} (write it in this PR · eln sim new <world>/<SCENE>)`] : []),
    ...(gaps.some(g => g.why === 'red') ? [`scene still red: ${gaps.filter(g => g.why === 'red').map(g => g.ref).join(', ')} (make run() real · flip the expect row to green)`] : []),
    ...(gaps.some(g => g.why === 'wrong-world') ? [`scene in another world: ${gaps.filter(g => g.why === 'wrong-world').map(g => g.ref).join(', ')}`] : []),
    ...(e4Missing ? ['no E4 proof command on the cell (eln release checklist set <ID> --proof-universe … --proof-command …)'] : []),
  ];
  return `REFUSE cell ${cell}: ${parts.join(' · ')}`;
}

// ── board backfill: cells whose contract scenes are missing, by owner ───────────────────────────────────────────────────────
export interface BoardCell { readonly id: string; readonly title?: string; readonly owner?: string; readonly status?: string; readonly dispatchKind?: ChecklistDispatchKind; readonly kind?: ChecklistKind; readonly disposition?: string; readonly contract?: unknown; readonly doneProof?: { universe: string; command: string }; readonly evidence?: string; readonly doneCriterion?: string }
export interface ProofGapsReport { readonly cells: number; readonly gapCells: number; readonly noE4: number; readonly byOwner: Record<string, { cells: string[]; scenes: number; noE4: string[] }> }
export function proofGaps(items: readonly BoardCell[], registry: ReadonlyMap<string, SceneRow>, policy: CellDoorPolicy, opts: { includeRed?: boolean } = {}): ProofGapsReport {
  const byOwner: ProofGapsReport['byOwner'] = {};
  let cells = 0, gapCells = 0, noE4 = 0;
  for (const item of items) {
    if (!item.contract || item.status === 'green' || item.status === 'done') continue;
    const parsed = parseGoalContract(item.contract);
    if (!('value' in parsed)) continue;
    cells++;
    const gaps = contractSceneGaps(parsed.value, registry, { sceneExpectGreen: !!opts.includeRed && policy.sceneExpectGreen });
    const missingE4 = !item.doneProof?.command?.trim();
    if (!gaps.length && !missingE4) continue;
    const owner = (item.owner ?? '').split('/')[0] || '(none)';
    const row = byOwner[owner] ??= { cells: [], scenes: 0, noE4: [] };
    if (gaps.length) { gapCells++; row.cells.push(item.id); row.scenes += gaps.length; }
    if (missingE4) { noE4++; row.noE4.push(item.id); }
  }
  return { cells, gapCells, noE4, byOwner };
}

// ── `eln cell new`: contract ⊕ scene scaffolds ⊕ E4 from flags ─────────────────────────────────────────────────────────────
// ── retarget: a landed PR's passed focused test proves a code claim (OP 12-09 22:0x · 186/188 cells had unwritten scenes) ─────
export type RetargetClass = 'green-capable' | 'needs-scene' | 'no-landed-test';
export interface RetargetRow { readonly cell: string; readonly owner: string; readonly cls: RetargetClass; readonly changes: readonly string[]; readonly scenesStillMissing: readonly string[]; readonly contract?: GoalContract; readonly e4?: string }
/** Rewrite the contract's unregistered-scene rows the policy lets a test prove (core · universe) to the bound landed PRs' passed
 *  focused tests (exactly what the judge counts: a receipt with focused exit 0). Edges keep their scene. Pure. */
export function retargetCell(cell: BoardCell, contract: GoalContract, registry: ReadonlyMap<string, SceneRow>, passedTests: readonly string[], policy: Pick<CellDoorPolicy, 'testProvesRows' | 'e4'>): RetargetRow {
  const owner = (cell.owner ?? '').split('/')[0] || '(none)';
  // the test the cell itself already names (evidence · done-when · E4) first, then the rest in path order
  const named = `${cell.evidence ?? ''}\n${cell.doneCriterion ?? ''}\n${cell.doneProof?.command ?? ''}`;
  const tests = [...new Set(passedTests)].sort((a, b) => Number(named.includes(b)) - Number(named.includes(a)) || a.localeCompare(b));
  const gaps = contractSceneGaps(contract, registry, { sceneExpectGreen: false });
  const unregistered = new Set(gaps.filter(g => g.why === 'unregistered').map(g => g.ref));
  const sceneOf = (p: GoalProof): string | undefined => p.kind === 'sim' ? p.ref : p.kind === 'synthetic' ? /^(?:eln|elanous) sim run ['"]?([\w-]+\/[A-Z][A-Z0-9-]*)\b/u.exec(p.ref)?.[1] : undefined;
  const changes: string[] = [];
  const e4 = tests.length ? policy.e4.test.replaceAll('{ref}', tests[0]!) : '';
  let universeSwapped = false;
  const swap = <R extends { id: string; proof: GoalProof }>(rows: readonly R[], block: 'core' | 'universe' | 'edges'): R[] => rows.map(row => {
    const scene = sceneOf(row.proof);
    // C0 is the contract's «build the sim device» row (goal-contract validator) — it stays a scene
    if (!scene || !unregistered.has(scene) || !policy.testProvesRows.includes(block) || !tests.length || row.id === 'C0') return row;
    // a universe row is an event (the contract validator takes sim|synthetic there): the test universe run of that file · E4 = its command
    if (block === 'universe') { universeSwapped = true; changes.push(`${row.id}: ${scene} → synthetic ${e4}`); return { ...row, proof: { kind: 'synthetic', ref: e4, status: 'exists' } as GoalProof }; }
    changes.push(`${row.id}: ${scene} → test ${tests[0]}`);
    return { ...row, proof: { kind: 'test', ref: tests[0]!, status: 'exists' } as GoalProof };
  });
  const next: GoalContract = { ...contract, core: swap(contract.core, 'core'), edges: swap(contract.edges, 'edges'), ...(contract.universe ? { universe: swap(contract.universe, 'universe') } : {}) };
  const left = [...new Set([...next.core, ...next.edges, ...(next.universe ?? [])].flatMap(r => { const s = sceneOf(r.proof); return s && unregistered.has(s) ? [s] : []; }))];
  // no edge rows (edges_none_reason) never settles outside docs-only — an edge scene is still owed
  if (!next.edges.length) left.push('(edges: none · an edge scene is owed)');
  left.push(...gaps.filter(g => g.why === 'wrong-world').map(g => `${g.ref} (registered in another world)`));
  const cls: RetargetClass = left.length ? (tests.length ? 'needs-scene' : 'no-landed-test') : 'green-capable';
  return { cell: cell.id, owner, cls, changes, scenesStillMissing: left, ...(changes.length ? { contract: next } : {}), ...(universeSwapped ? { e4 } : {}) };
}

export function isCompleteGoalContract(raw: unknown): boolean {
  if (!raw) return false;
  const parsed = parseGoalContract(raw);
  return 'value' in parsed && !parsed.legacy && !parsed.incomplete?.length;
}

export type BackfillOutcome = 'backfilled' | 'non-placeable' | 'already-non-placeable';
export interface BackfillRow {
  readonly cell: string;
  readonly owner: string;
  readonly outcome: BackfillOutcome;
  readonly reason: string;
  readonly contract?: GoalContract;
  readonly e4?: string;
  readonly e4Universe?: 'sim' | 'test';
}
export interface BackfillReport {
  readonly total: number;
  readonly backfilled: number;
  readonly nonPlaceable: number;
  readonly alreadyNonPlaceable: number;
  readonly rows: readonly BackfillRow[];
}

export function backfillContractlessCell(
  cell: BoardCell,
  registry: ReadonlyMap<string, SceneRow>,
  passedTests: readonly string[],
  policy: Pick<CellDoorPolicy, 'testProvesRows' | 'e4' | 'defaultWorld' | 'proofKinds'>,
  resolveCommand?: (cell: BoardCell) => string | null,
): BackfillRow {
  const owner = (cell.owner ?? '').split('/')[0] || '(none)';
  if (cell.disposition === 'block' || cell.disposition === 'move') {
    return { cell: cell.id, owner, outcome: 'already-non-placeable', reason: `disposition already ${cell.disposition}` };
  }
  const named = `${cell.evidence ?? ''}\n${cell.doneCriterion ?? ''}\n${cell.doneProof?.command ?? ''}`;
  const tests = [...new Set(passedTests)].sort((a, b) => Number(named.includes(b)) - Number(named.includes(a)) || a.localeCompare(b));
  const defaultResolve = (c: BoardCell): string | null => {
    const { evidenceCommandResolution } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    return evidenceCommandResolution(c).command;
  };
  const cmd = (resolveCommand ?? defaultResolve)(cell);

  let proofSpec: string | null = null;
  let e4 = '';
  let e4Universe: 'sim' | 'test' = 'test';
  let world: string | undefined;

  if (tests.length > 0) {
    proofSpec = `test:${tests[0]!}`;
    e4 = policy.e4.test.replaceAll('{ref}', tests[0]!);
    e4Universe = 'test';
  } else if (cmd) {
    const { parseEvidenceRunCommand } = require('../../release-loop/checklist-evidence-run.js') as typeof import('../../release-loop/checklist-evidence-run.js');
    const parsedCmd = parseEvidenceRunCommand(cmd);
    if (!('refused' in parsedCmd)) {
      if (parsedCmd.argv[0] === 'eln' && parsedCmd.argv[1] === 'sim' && parsedCmd.argv[2] === 'run' && parsedCmd.argv[3]) {
        const ref = parsedCmd.argv[3];
        const m = SCENE_REF.exec(ref);
        if (m && sceneAt(registry, m[1]!, m[2]!)) {
          proofSpec = `scene:${ref}`;
          world = m[1]!;
        } else {
          proofSpec = `synthetic:${cmd}`;
        }
        e4 = cmd;
        e4Universe = 'sim';
      } else if (parsedCmd.argv[0] === 'bun' && parsedCmd.argv[1] === 'test' && parsedCmd.argv[2]) {
        proofSpec = `test:${parsedCmd.argv[2]}`;
        e4 = cmd;
        e4Universe = 'test';
      } else {
        proofSpec = `synthetic:${cmd}`;
        e4 = cmd;
        e4Universe = 'sim';
      }
    }
  }

  if (!proofSpec) {
    return { cell: cell.id, owner, outcome: 'non-placeable', reason: 'no runnable command or landed test' };
  }

  const fallbackCore = (): GoalContract['core'] => {
    const claim = (cell.doneCriterion ?? cell.title ?? cell.id).replace(/\s+/gu, ' ').trim() || cell.id;
    const plan = planCellNew({
      id: cell.id,
      claims: [claim],
      proofs: [proofSpec!],
      edges: ['a cell whose done-when has no runnable command'],
      ...(world ? { world } : {}),
      dispatchKind: 'code',
      universeEvent: `synthetic event at the real entry point — ${e4}`,
    }, policy, registry);
    return plan.contract.core.map(row => ({ ...row, security4: 'unknown' as const }));
  };
  let parsed = cell.contract ? parseGoalContract(cell.contract) : contractFromCard(cell);
  if (cell.contract && 'error' in parsed) {
    let raw: unknown = cell.contract;
    if (typeof raw === 'string') { try { raw = parse(raw); } catch { raw = null; } }
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).contract === 'goal-contract@1') {
      const rec = raw as Record<string, unknown>;
      if (!Array.isArray(rec.core) || rec.core.length === 0) {
        parsed = parseGoalContract({ ...rec, core: fallbackCore() });
      }
    }
  }
  let contract: GoalContract;
  if ('value' in parsed) {
    const retargeted = tests.length ? retargetCell(cell, parsed.value, registry, tests, policy).contract ?? parsed.value : parsed.value;
    const targetWorld = (world ?? retargeted.sim?.device ?? policy.defaultWorld) as SimWorldPackId;
    const edgeScene = `${targetWorld}/${cell.id}`;
    const sim = retargeted.sim ?? { device: targetWorld, status: 'exists' as const };
    const edges = retargeted.edges.length && !retargeted.edges_none_reason
      ? retargeted.edges
      : [{ id: 'E1', case: 'a cell whose done-when has no runnable command', expect: 'pinned' as const,
        proof: { kind: 'sim' as const, ref: edgeScene, status: (sceneAt(registry, targetWorld, cell.id) ? 'exists' : 'new') as GoalProof['status'] } }];
    const universe = retargeted.universe?.length
      ? retargeted.universe
      : [{ id: 'U1', universe: 'test' as const, event: `synthetic event at the real entry point — ${e4}`,
        proof: { kind: 'synthetic' as const, ref: e4, status: 'exists' as const } }];
    const core = retargeted.core.length ? retargeted.core : fallbackCore();
    contract = {
      contract: 'goal-contract@1',
      ...(retargeted.goal ? { goal: retargeted.goal } : { goal: cell.id }),
      core,
      sim,
      edges,
      universe,
      ...(retargeted.live_proof ? { live_proof: retargeted.live_proof } : {}),
      ...(retargeted.proof_budget ? { proof_budget: retargeted.proof_budget } : {}),
    };
  } else {
    contract = {
      contract: 'goal-contract@1',
      goal: cell.id,
      core: fallbackCore(),
      sim: { device: (world ?? policy.defaultWorld) as SimWorldPackId, status: 'exists' },
      edges: [{ id: 'E1', case: 'a cell whose done-when has no runnable command', expect: 'pinned',
        proof: { kind: 'sim', ref: `${world ?? policy.defaultWorld}/${cell.id}`, status: (sceneAt(registry, world ?? policy.defaultWorld, cell.id) ? 'exists' : 'new') as GoalProof['status'] } }],
      universe: [{ id: 'U1', universe: 'test', event: `synthetic event at the real entry point — ${e4}`,
        proof: { kind: 'synthetic', ref: e4, status: 'exists' } }],
    };
  }

  if (!isCompleteGoalContract(contract)) {
    return { cell: cell.id, owner, outcome: 'non-placeable', reason: 'generated contract incomplete' };
  }

  return {
    cell: cell.id,
    owner,
    outcome: 'backfilled',
    reason: tests.length ? `landed test ${tests[0]!}` : 'runnable command',
    contract,
    e4,
    e4Universe,
  };
}

export function backfillContractlessCells(
  items: readonly BoardCell[],
  registry: ReadonlyMap<string, SceneRow>,
  passedTestsByCell: ReadonlyMap<string, readonly string[]>,
  policy: Pick<CellDoorPolicy, 'testProvesRows' | 'e4' | 'defaultWorld' | 'proofKinds'>,
  resolveCommand?: (cell: BoardCell) => string | null,
): BackfillReport {
  const rows: BackfillRow[] = [];
  for (const item of items) {
    if (item.status !== 'yellow' || !isCodeCell(item) || isCompleteGoalContract(item.contract)) continue;
    rows.push(backfillContractlessCell(item, registry, passedTestsByCell.get(item.id) ?? [], policy, resolveCommand));
  }
  return {
    total: rows.length,
    backfilled: rows.filter(r => r.outcome === 'backfilled').length,
    nonPlaceable: rows.filter(r => r.outcome === 'non-placeable').length,
    alreadyNonPlaceable: rows.filter(r => r.outcome === 'already-non-placeable').length,
    rows,
  };
}

export interface CellNewInput {
  readonly id: string;
  readonly claims: readonly string[];
  /** one per claim (same order) — `scene:<world>/<SCENE>` · `new-scene[:<world>/<SCENE>]` · `test:<path>` · `synthetic:<command>` · missing = new-scene */
  readonly proofs?: readonly string[];
  readonly edges?: readonly string[];
  readonly world?: string;
  readonly dispatchKind?: string;
  readonly universeEvent?: string;
  readonly sceneId?: string;
  readonly original?: GoalContract;
  readonly bindGoal?: boolean;
  readonly universeUsesScene?: boolean;
  readonly proofBudget?: GoalContract['proof_budget'];
}
export interface CellNewPlan {
  readonly contract: GoalContract;
  readonly newScenes: readonly string[];
  readonly e4: { readonly universe: 'sim' | 'test'; readonly command: string };
  readonly doneCriterion: string;
}
export function planCellNew(input: CellNewInput, policy: Pick<CellDoorPolicy, 'e4' | 'proofKinds' | 'defaultWorld'>, registry: ReadonlyMap<string, SceneRow> = new Map()): CellNewPlan {
  if (!CELL_ID.test(input.id)) throw new Error(`cell new: id must be UPPER-KEBAB (A-Z0-9-): ${input.id}`);
  if (!input.claims.length) throw new Error('cell new: at least one --claim (what must be true when the cell is done)');
  // settlement (kit/goal-contract/settled.ts) never passes the edges slot on edges_none_reason outside docs-only — a cell without an
  // edge could never go green, so the door asks for one boundary instead of writing a contract that cannot settle
  if (!input.edges?.length) throw new Error('cell new: at least one --edge (an input boundary · proved by a scene) — a contract without edges never settles');
  if (input.original && !missingContractBlocks(input.original).length) {
    const original = input.original;
    const proofs = original.core.map(row => row.proof);
    const scene = proofs.find(proof => proof.kind === 'sim');
    const proof = proofs.find(row => row.kind === 'test') ?? proofs[0]!;
    const e4 = scene
      ? { universe: 'sim' as const, command: `${policy.e4.cli} ${fill(policy.e4.scene, scene.ref, input.id)}` }
      : { universe: 'test' as const, command: proof.command ?? (proof.kind === 'test' ? policy.e4.test.replaceAll('{ref}', proof.ref) : proof.ref) };
    return {
      contract: authorOrgGoalContract(original),
      newScenes: [],
      e4,
      doneCriterion: `${original.core.map(row => row.claim).join(' · ')} · 완료 경계 증거 명령: ${e4.command}`,
    };
  }
  const world = input.world ?? policy.defaultWorld;
  const allowed = policy.proofKinds[input.dispatchKind ?? 'default'] ?? policy.proofKinds.default!;
  const fallbackScene = `${world}/${input.sceneId ?? input.id}`;
  const newScenes = new Set<string>();
  const toProof = (spec: string | undefined): GoalProof => {
    const raw = spec?.trim() || 'new-scene';
    const colon = raw.indexOf(':');
    const kind = (colon < 0 ? raw : raw.slice(0, colon)) as ProofKindName;
    const ref = colon < 0 ? '' : raw.slice(colon + 1).trim();
    if (!PROOF_KINDS.includes(kind)) throw new Error(`cell new: proof kind ${kind} — one of ${PROOF_KINDS.join('|')}`);
    if (!allowed.includes(kind)) throw new Error(`cell new: proof kind ${kind} is not allowed for a ${input.dispatchKind ?? 'default'} cell (graphs/policies/cell-door.yaml proof_kinds)`);
    if (kind === 'scene' || kind === 'new-scene') {
      const target = ref || fallbackScene;
      const m = SCENE_REF.exec(target);
      if (!m) throw new Error(`cell new: scene must be <world>/<SCENE-ID>: ${target}`);
      const row = sceneAt(registry, m[1]!, m[2]!);
      if (kind === 'scene' && (!row || row.world !== m[1])) throw new Error(`cell new: scene ${target} is not registered — use new-scene:${target} (the PR writes it)`);
      if (kind === 'new-scene' && row) throw new Error(`cell new: scene ${target} already exists — use scene:${target}`);
      if (kind === 'new-scene') newScenes.add(target);
      return { kind: 'sim', ref: target, status: kind === 'scene' ? 'exists' : 'new' };
    }
    if (!ref) throw new Error(`cell new: ${kind} needs a ref (${kind}:<…>)`);
    if (kind === 'test') return { kind: 'test', ref, status: existsSync(resolve(ref)) ? 'exists' : 'new', command: policy.e4.test.replaceAll('{ref}', ref) };
    return { kind: 'synthetic', ref, status: 'exists' };
  };
  const core = input.claims.map((claim, i) => ({ id: `C${i + 1}`, claim, security4: 'none' as const, proof: toProof(input.proofs?.[i]) }));
  const firstScene = core.find(r => r.proof.kind === 'sim')?.proof.ref;
  const edgeScene = firstScene ?? fallbackScene;
  const edgeRow = sceneAt(registry, edgeScene.split('/')[0]!, edgeScene.split('/')[1]!);
  if (!firstScene && !edgeRow) newScenes.add(edgeScene);
  const edges = (input.edges ?? []).map((c, i) => ({ id: `E${i + 1}`, case: c, expect: 'pinned' as const,
    proof: { kind: 'sim' as const, ref: edgeScene, status: (edgeRow ? 'exists' : 'new') as GoalProof['status'] } }));
  const e4 = firstScene
    ? { universe: 'sim' as const, command: `${policy.e4.cli} ${fill(policy.e4.scene, firstScene, input.id)}` }
    : (() => { const t = core.find(r => r.proof.kind === 'test') ?? core.find(r => r.proof.kind === 'synthetic');
      return { universe: 'test' as const, command: t!.proof.kind === 'test' ? policy.e4.test.replaceAll('{ref}', t!.proof.ref) : t!.proof.ref }; })();
  const universe = [{ id: 'U1', universe: 'test' as const, event: input.universeEvent ?? `synthetic event at the real entry point — ${e4.command}`,
    proof: input.universeUsesScene ? edges[0]!.proof : { kind: 'synthetic' as const, ref: e4.command, status: 'exists' as const } }];
  const contract = authorOrgGoalContract({
    ...(input.bindGoal === false ? {} : { goal: input.id }),
    core,
    sim: { device: (firstScene?.split('/')[0] ?? world) as SimWorldPackId, status: 'exists' },
    edges, universe,
    ...(input.proofBudget ? { proof_budget: input.proofBudget } : {}),
  });
  const doneCriterion = `${input.claims.join(' · ')} · 완료 경계 증거 명령: ${e4.command}`;
  return { contract, newScenes: [...newScenes], e4, doneCriterion };
}
function fill(template: string, sceneRef: string, cell: string): string {
  const [world, scene] = sceneRef.split('/');
  return template.replaceAll('{world}', world!).replaceAll('{scene}', scene!).replaceAll('{cell}', cell);
}

const gitTop = (cwd: string): string => {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : cwd;
};
const shq = (s: string): string => /^[A-Za-z0-9_./:@=+-]+$/u.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;

/** `eln work cell …` — registered on the `work` group (the light entry loads only work-cli for `eln work …`). */
type CellSceneRunner = (options: { ref: string }) => Promise<{ receipt: { verdict: string; totals: { runs: number }; events: readonly string[] } }>;

export function registerCellCommands(parent: Command, deps: { runSimKit?: CellSceneRunner } = {}): void {
  const cell = parent.command('cell').description('Cell door — write a cell\'s goal contract, scaffold its proof scenes, check a PR head, list proof gaps (graphs/policies/cell-door.yaml)');
  cell.command('new <id>')
    .description('Write the goal-contract@1 YAML · scaffold every planned scene (red until real) · fill the E4 command · list the files the PR must carry')
    .requiredOption('--claim <text>', 'a core claim (repeat · in order)', collect, [])
    .option('--proof <spec>', 'proof per claim, same order: scene:<world>/<SCENE> · new-scene[:<world>/<SCENE>] · test:<path> · synthetic:<command> (default new-scene)', collect, [])
    .option('--edge <case>', 'an input boundary (repeat) — proved by the cell\'s first scene', collect, [])
    .option('--world <id>', 'world for planned scenes (default: policy default_world)')
    .option('--kind <dispatchKind>', 'code|ops|measure|decision|umbrella — picks the allowed proof kinds')
    .option('--event <text>', 'the synthetic universe event (U1)')
    .option('--title <text>', 'cell title (for the printed registration line)')
    .option('--owner <seat>', 'owner (for the printed registration line)')
    .option('--priority <p>', 'priority (for the printed registration line)')
    .option('--out <file>', 'contract file (default ./<ID>.contract.yaml)')
    .option('--repo <dir>', 'checkout to scaffold scenes into (default: the git top of cwd)')
    .option('--no-scaffold', 'write the contract only')
    .option('--json', 'structured output')
    .action((id: string, o: { claim: string[]; proof: string[]; edge: string[]; world?: string; kind?: string; event?: string; title?: string; owner?: string; priority?: string; out?: string; repo?: string; scaffold: boolean; json?: boolean }) => {
      try {
        const repo = resolve(o.repo ?? gitTop(process.cwd()));
        const policy = loadCellDoorPolicy();
        const plan = planCellNew({ id, claims: o.claim, proofs: o.proof, edges: o.edge, ...(o.world ? { world: o.world } : {}), ...(o.kind ? { dispatchKind: o.kind } : {}), ...(o.event ? { universeEvent: o.event } : {}) }, policy, sceneRegistry(repo, policy));
        const out = resolve(o.out ?? `${id}.contract.yaml`);
        if (existsSync(out)) throw new Error(`cell new: refusing to overwrite ${out}`);
        const files: string[] = [];
        if (o.scaffold) {
          const { writeSimKitScene } = require('../../ux-sim/simkit/scaffold.js') as typeof import('../../ux-sim/simkit/scaffold.js');
          for (const target of plan.newScenes) {
            const claim = plan.contract.core.find(r => r.proof.ref === target)?.claim;
            files.push(...writeSimKitScene(target, { cell: id, repoRoot: repo, packRoot: join(repo, policy.sceneRegistry), ...(claim ? { title: claim } : {}) }).files.map(f => f.startsWith(repo + '/') ? f.slice(repo.length + 1) : f));
          }
        }
        writeFileSync(out, `# ${id} — written by eln cell new (graphs/policies/cell-door.yaml) · the PR that closes this cell carries every file below.\n${stringify(plan.contract)}`);
        const register = ['eln release checklist add', shq(id), shq(o.title ?? id), '--contract', shq(out), '--done', shq(plan.doneCriterion),
          '--proof-universe', plan.e4.universe, '--proof-command', shq(plan.e4.command), ...(o.owner ? ['--owner', shq(o.owner)] : []), ...(o.priority ? ['--priority', shq(o.priority)] : []), ...(o.kind ? ['--kind', shq(o.kind)] : [])].join(' ');
        const mustInclude = [...files, ...plan.contract.core.filter(r => r.proof.kind === 'test' && r.proof.status === 'new').map(r => r.proof.ref)];
        if (o.json) { console.log(JSON.stringify({ id, contract: out, newScenes: plan.newScenes, e4: plan.e4, prMustInclude: mustInclude, register })); return; }
        console.log(`cell new ${id}: contract ${out}`);
        console.log(`  E4 (${plan.e4.universe}): ${plan.e4.command}`);
        if (mustInclude.length) { console.log('  the PR must include:'); for (const f of mustInclude) console.log(`    + ${f}`); }
        if (plan.newScenes.length) console.log(`  next: make run() real · flip the expect row(s) to green · eln work cell check ${id} --contract ${shq(out)}`);
        console.log(`  register: ${register}`);
      } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
    });
  // CELL-CORE-PROOF-AT-READY: the pregate launcher's core-proof step (seat-state/RES/tools/pregate.py) — exit 1 = RED with each
  // «core-proof-absent: <cell>·<scene>» line · 0 = pass (or no contract cell) · 2 = unmeasured (the launcher records it, never a pass)
  cell.command('core-proof')
    .description('PR 이 묶인 칸의 계약 코어 장면이 PR head 등록부에 있는지 — 없으면 core-proof-absent 줄 · rc 1 (계약 없는 칸 · 칸 없는 PR 은 rc 0 · 못 읽은 계약은 rc 2)')
    .requiredOption('--pr <n>', 'PR number').requiredOption('--head <sha>', 'the PR head the pregate runs')
    .option('--repo <dir>', 'git repo holding the head (default: the HQ repo)').option('--version <v>', 'board version (default: the active board)')
    .option('--if-hash <sha256>', '이 head 의 RED 레인이 판정한 계약 해시 — 지금도 같으면 rc 3(core-proof-unchanged · head 를 다시 읽지 않음)')
    .option('--json', 'structured output')
    .action(async (o: { pr: string; head: string; repo?: string; version?: string; ifHash?: string; json?: boolean }) => {
      const { runGhCliWithResult } = await import('../../git-fs/gh-cli.js');
      const { HQ_REPO_DIR } = await import('../../release-loop/green-triage.js');
      const repo = o.repo ?? HQ_REPO_DIR;
      const r = await corePrProofRun({ pr: o.pr, head: o.head, repo, ...(o.ifHash ? { ifHash: o.ifHash } : {}) }, {
        prView: pr => { const v = runGhCliWithResult(['pr', 'view', pr, '--json', 'title,body,headRefName,headRefOid'], { cwd: repo, timeoutMs: 30_000 }); return v.exitCode === 0 ? String(v.stdout) : null; },
        board: () => boardItems(o.version),
      });
      if (o.json && r.out) console.log(JSON.stringify(r.out)); else if (r.stdout) console.log(r.stdout);
      if (r.stderr) console.error(r.stderr);
      process.exitCode = r.code;
    });
  // CONTRACT-GATE-CENTRAL: the pregate worker's contract-scenes step — runs the launcher's plan (core-proof «contract-scene:» lines) on
  // the gate tree · exit 0 every scene green · 1 a scene red / expected-red (RED) · 2 a run could not finish (unmeasured · never a pass)
  cell.command('contract-scenes')
    .description('계약 코어 장면을 이 트리에서 실제로 돌린다(SimKit) — <CELL>·<world>/<SCENE> 마다 green/red 줄 · red 면 rc 1 · 못 돈 장면은 rc 2(미측정)')
    .requiredOption('--run <scene...>', '<CELL>·<world>/<SCENE> (core-proof 의 contract-scene 줄)')
    .option('--json', 'structured output')
    .action(async (o: { run: string[]; json?: boolean }) => {
      let plan: ContractScene[];
      try { plan = o.run.flatMap(t => t.split(',')).filter(t => t.trim()).map(parseContractScene); }
      catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; return; }
      const runSimKit = deps.runSimKit ?? (await import('../../ux-sim/simkit/run.js')).runSimKit;
      const out = await runContractScenes(plan, async (ref): Promise<ContractSceneVerdict> => {
        const { receipt } = await runSimKit({ ref });
        // a setup failure (scene not on this tree · pack unreadable) runs nothing — that is «could not run», never a verdict
        if (receipt.totals.runs === 0) throw new Error(receipt.events.find(e => e.startsWith('setup:')) ?? 'simkit: no run');
        if (receipt.verdict !== 'green' && receipt.verdict !== 'red' && receipt.verdict !== 'expected-red') {
          throw new Error(`simkit: ${receipt.verdict || 'unknown verdict'}`);
        }
        return receipt.verdict;
      });
      if (o.json) console.log(JSON.stringify(out)); else for (const l of out.lines) console.log(l);
      process.exitCode = out.code;
    });
  cell.command('check <id>')
    .description('Refuse when the cell\'s contract names a scene this checkout (a PR head) does not register, or still red · names each scene')
    .option('--contract <file>', 'contract YAML (default: the board cell\'s contract)')
    .option('--repo <dir>', 'the PR head checkout (default: the git top of cwd)')
    .option('--version <v>', 'board version (default: the active board)')
    .option('--json', 'structured output')
    .action(async (id: string, o: { contract?: string; repo?: string; version?: string; json?: boolean }) => {
      try {
        const repo = resolve(o.repo ?? gitTop(process.cwd()));
        const policy = loadCellDoorPolicy();
        let raw: unknown; let e4Missing = false;
        if (o.contract) raw = parse(readFileSync(o.contract, 'utf8'));
        else {
          const item = (await boardItems(o.version)).find(i => i.id === id);
          if (!item) throw new Error(`cell check: no cell ${id} on the board`);
          raw = item.contract; e4Missing = !item.doneProof?.command?.trim();
        }
        if (!raw) { console.log(`cell ${id}: no goal contract — nothing to check`); return; }
        const parsed = parseGoalContract(raw);
        if (!('value' in parsed)) throw new Error(`cell check: contract unreadable: ${parsed.error}`);
        const gaps = contractSceneGaps(parsed.value, sceneRegistry(repo, policy), policy);
        const refusal = cellCheckRefusal(id, gaps, e4Missing);
        if (o.json) console.log(JSON.stringify({ cell: id, ok: !refusal, gaps, e4Missing, ...(refusal ? { refusal } : {}) }));
        else console.log(refusal ?? `PASS cell ${id}: every contract scene is registered and green on this head`);
        if (refusal) process.exitCode = 1;
      } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
    });
  cell.command('proof-gaps')
    .description('Open contract cells whose proof scenes are not registered (or have no E4 command), grouped by owner · --retarget proposes test proofs from landed PRs')
    .option('--repo <dir>', 'checkout whose scene registry is the truth (default: the git top of cwd — use a main checkout)')
    .option('--version <v>', 'board version (default: the active board)')
    .option('--include-red', 'count registered-but-red scenes as gaps too')
    .option('--retarget', 'per gap cell: rewrite core/universe scene rows to the bound landed PRs\' passed focused tests (dry-run)')
    .option('--apply', 'with --retarget: write each green-capable contract through `release checklist set --contract`')
    .option('--facts-dir <dir>', 'the judge\'s PR facts cache (pr-facts.json ⊕ pr-meta.json · default: the judge butler home)')
    .option('--out-dir <dir>', 'with --retarget: where proposed contracts are written (default: a temp dir)')
    .option('--json', 'structured output')
    .action(async (o: { repo?: string; version?: string; includeRed?: boolean; retarget?: boolean; apply?: boolean; factsDir?: string; outDir?: string; json?: boolean }, cmd: Command) => {
      try {
        const repo = resolve(o.repo ?? gitTop(process.cwd()));
        const policy = loadCellDoorPolicy();
        if (o.retarget) { process.exitCode = await runRetarget(repo, policy, o, cmd); return; }
        const report = proofGaps(await boardItems(o.version), sceneRegistry(repo, policy), policy, { includeRed: !!o.includeRed });
        if (o.json) { console.log(JSON.stringify(report)); return; }
        console.log(`proof-gaps · contract cells ${report.cells} · scene gaps ${report.gapCells} · no E4 ${report.noE4}`);
        for (const [owner, r] of Object.entries(report.byOwner).sort((a, b) => b[1].cells.length - a[1].cells.length)) {
          console.log(`  ${owner}: ${r.cells.length} cell(s) · ${r.scenes} scene(s)${r.noE4.length ? ` · no E4 ${r.noE4.length}` : ''}${r.cells.length ? ` — ${r.cells.join(' ')}` : ''}`);
        }
      } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
    });
}
/** Bound landed PRs ⊕ their passed focused tests, read from the judge's own cache (the same facts it signs with). */
async function passedTestsByCell(items: readonly BoardCell[], factsDir: string): Promise<Map<string, string[]>> {
  const read = (f: string): Record<string, any> => { try { return JSON.parse(readFileSync(join(factsDir, f), 'utf8')); } catch { return {}; } };
  const facts = read('pr-facts.json'); const meta = read('pr-meta.json');
  const { bindingOf, boundPrs } = await import('../../land-graph/pr-binding.js');
  const cells = items.map(i => ({ id: i.id }));
  const rows = Object.values(facts).map((r: any) => r?.facts).filter((f: any) => f && f.merged === true && typeof f.pr === 'number');
  const byPr = new Map<number, any>(rows.map((f: any) => [f.pr, f]));
  const bindings = new Map(rows.map((f: any) => [f.pr, bindingOf(f.pr, { title: meta[String(f.pr)]?.title ?? '', body: f.body ?? meta[String(f.pr)]?.body ?? '', headRef: f.headRef ?? null }, { cells })]));
  const out = new Map<string, string[]>();
  for (const item of items) {
    const { bound } = boundPrs(item.id, [...byPr.keys()], pr => bindings.get(pr) ?? null);
    const tests = bound.flatMap(pr => { const r = byPr.get(pr)?.receipt; return r?.focusedExit === 0 && Array.isArray(r.focusedList) ? r.focusedList as string[] : []; });
    if (tests.length) out.set(item.id, tests);
  }
  return out;
}
async function runRetarget(repo: string, policy: CellDoorPolicy, o: { version?: string; apply?: boolean; factsDir?: string; outDir?: string; json?: boolean }, cmd: Command): Promise<number> {
  const { activeBoardVersion } = await import('../../ops-dashboard/current-version.js');
  const version = o.version ?? activeBoardVersion();
  const items = await boardItems(version);
  // --apply writes through the checklist's own write guard (HQ lease · isolated universes) and its contract validator
  const writer = o.apply ? await (async () => {
    const { mayWriteReleaseChecklist } = await import('../../cli/release-checklist-write.js');
    if (!mayWriteReleaseChecklist(cmd)) return null;
    const { requireChecklistContract, setItem } = await import('../../release-loop/checklist.js');
    const by = process.env.ELANOUS_TRACK?.trim() || 'cell-door';
    return {
      contract: (id: string, text: string, e4: string | undefined, e4Universe: 'sim' | 'test' = 'test') =>
        setItem(version, id, { contract: requireChecklistContract(text), ...(e4 ? { doneProof: { universe: e4Universe, command: e4 } } : {}), origin: { by: 'hand', via: 'cli' } }, by),
      nonPlaceable: (id: string) => setItem(version, id, { disposition: 'block' }, by),
    };
  })() : undefined;
  if (o.apply && !writer) return 1;
  const registry = sceneRegistry(repo, policy);
  const factsDir = o.factsDir ?? (await import('../../judge-butler/memory.js')).butlerHome((await import('../../instance/resolve.js')).effectiveInstanceRoot());
  const tests = await passedTestsByCell(items, factsDir);
  const rows: RetargetRow[] = [];
  for (const item of items) {
    if (!item.contract || item.status === 'green' || item.status === 'done') continue;
    const parsed = parseGoalContract(item.contract);
    if (!('value' in parsed) || parsed.legacy || parsed.incomplete?.length || !contractSceneGaps(parsed.value, registry, { sceneExpectGreen: false }).length) continue;
    rows.push(retargetCell(item, parsed.value, registry, tests.get(item.id) ?? [], policy));
  }
  const backfill = backfillContractlessCells(items, registry, tests, policy);
  const outDir = o.outDir ?? (await import('node:fs')).mkdtempSync(join((await import('node:os')).tmpdir(), 'cell-retarget-'));
  const applied: string[] = []; const failed: string[] = [];
  const backfillApplied: string[] = []; const nonPlaceableApplied: string[] = [];
  for (const r of rows) {
    if (r.cls !== 'green-capable' || !r.contract) continue;
    const file = join(outDir, `${r.cell}.contract.yaml`);
    writeFileSync(file, `# ${r.cell} — eln work cell proof-gaps --retarget (${r.changes.join(' · ')})\n${stringify(r.contract)}`);
    if (!writer) continue;
    try { writer.contract(r.cell, readFileSync(file, 'utf8'), r.e4); applied.push(r.cell); }
    catch (e) { failed.push(`${r.cell}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  for (const r of backfill.rows) {
    if (r.outcome === 'backfilled' && r.contract) {
      const file = join(outDir, `${r.cell}.contract.yaml`);
      writeFileSync(file, `# ${r.cell} — eln work cell proof-gaps --retarget backfill (${r.reason})\n${stringify(r.contract)}`);
      if (!writer) continue;
      try { writer.contract(r.cell, readFileSync(file, 'utf8'), r.e4, r.e4Universe); backfillApplied.push(r.cell); }
      catch (e) { failed.push(`${r.cell}: ${e instanceof Error ? e.message : String(e)}`); }
    } else if (r.outcome === 'non-placeable' && writer) {
      try { writer.nonPlaceable(r.cell); nonPlaceableApplied.push(r.cell); }
      catch (e) { failed.push(`${r.cell}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  const count = (c: RetargetClass) => rows.filter(r => r.cls === c).length;
  const backfillSummary = {
    total: backfill.total,
    backfilled: backfill.backfilled,
    nonPlaceable: backfill.nonPlaceable,
    alreadyNonPlaceable: backfill.alreadyNonPlaceable,
    applied: backfillApplied,
    nonPlaceableApplied,
    rows: backfill.rows.map(({ contract: _c, ...r }) => r),
  };
  if (o.json) { console.log(JSON.stringify({ gapCells: rows.length, greenCapable: count('green-capable'), needsScene: count('needs-scene'), noLandedTest: count('no-landed-test'), outDir, applied, failed, rows: rows.map(({ contract: _c, ...r }) => r), backfill: backfillSummary })); return failed.length ? 1 : 0; }
  console.log(`proof-gaps --retarget${o.apply ? ' --apply' : ' (dry-run)'} · gap cells ${rows.length} · green-capable ${count('green-capable')} · needs scene ${count('needs-scene')} · no landed test ${count('no-landed-test')} · contracts ${outDir}`);
  console.log(`  backfill contractless ${backfill.total} · backfilled ${backfill.backfilled} · non-placeable ${backfill.nonPlaceable} · already non-placeable ${backfill.alreadyNonPlaceable}`);
  const byOwner = new Map<string, Record<RetargetClass, number>>();
  for (const r of rows) { const b = byOwner.get(r.owner) ?? { 'green-capable': 0, 'needs-scene': 0, 'no-landed-test': 0 }; b[r.cls]++; byOwner.set(r.owner, b); }
  for (const [owner, b] of [...byOwner].sort((x, y) => y[1]['green-capable'] - x[1]['green-capable'])) console.log(`  ${owner}: green-capable ${b['green-capable']} · needs scene ${b['needs-scene']} · no landed test ${b['no-landed-test']}`);
  for (const r of rows.filter(x => x.cls === 'needs-scene')) console.log(`  needs scene ${r.cell} (${r.owner}): ${r.scenesStillMissing.join(', ')}`);
  if (o.apply) console.log(`  applied ${applied.length} · backfill applied ${backfillApplied.length} · non-placeable marked ${nonPlaceableApplied.length}${failed.length ? ` · failed ${failed.length}: ${failed.join(' | ')}` : ''}`);
  return failed.length ? 1 : 0;
}
async function boardItems(version?: string): Promise<BoardCell[]> {
  const { listChecklist } = await import('../../release-loop/checklist.js');
  const { activeBoardVersion } = await import('../../ops-dashboard/current-version.js');
  return listChecklist(version ?? activeBoardVersion()).items as BoardCell[];
}
function collect(value: string, previous: string[]): string[] { return [...previous, value]; }
