// ELAN-SIM-SIMKIT-PACK (대표 12-12 15:2x «엘란 시뮬 더 고도화») — 정본 내부 문서 `ELAN-SIM` §6a · §6f.
// S: elan scenes live under <scenes.root>/<agent>/*.yaml and run through `eln sim elan <agent>` only. SimKit (`eln sim run <pack>`),
//    the judge's evidence command (#45568 · doneProof `eln sim run <world>/<SCENE>`) and Weave Play all speak SimKit pack refs.
// C: a SimKit scene is a pack row {id, module} whose module exports simWorldScenarios · the elan runner is one pure function
//    (runElanSimScene → elan-sim-receipt@1).
// Q: how is every elan scene ALSO a SimKit scene — without a fourth runner and without one TS module per scene?
// A: one shared module (sim-world/elan/elan-sim-scenes.ts) turns every registered scene file into a SimWorldScenario that calls the
//    same runElanSimScene · one pack shard lists the ids (a test keeps it equal to the scene files) · the Weave Play seam is the
//    same call by ref: runElanSimPackRef('elan/<SCENE>') → elan-sim-receipt@1 (contract only — the node UI is Weave Play's).
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadElanSimPolicy, ELAN_SIM_POLICY_FILE, REPO_ROOT, type ElanSimPolicy } from './policy.js';
import { folderAgent, parseElanSimScene, sceneFolder } from './scene.js';
import { renderElanSim, runElanSimScene, type ElanSimReceipt } from './run.js';

export interface ElanSimPackPolicy { readonly world: string; readonly shard: string }

/** The `pack` section of graphs/policies/elan-sim.yaml (absent ≠ default). */
export function loadElanSimPackPolicy(path = ELAN_SIM_POLICY_FILE): ElanSimPackPolicy {
  const d = parseYaml(readFileSync(path, 'utf8')) as { pack?: { world?: unknown; shard?: unknown } } | null;
  const w = d?.pack?.world; const s = d?.pack?.shard;
  if (typeof w !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(w)) throw new Error('elan-sim policy: pack.world must be a sim world id');
  if (typeof s !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(s)) throw new Error('elan-sim policy: pack.shard must be a shard name');
  return { world: w, shard: s };
}

export interface RegisteredElanScene { readonly id: string; readonly title: string; readonly agent: string; readonly file: string }

/** Every registered scene file of every agent (and the federation id), sorted by id. A scene that does not parse throws — a
 *  broken registered scene is never silently left out of the pack. */
export function allRegisteredElanScenes(policy: ElanSimPolicy = loadElanSimPolicy(), repoRoot = REPO_ROOT): RegisteredElanScene[] {
  const root = join(repoRoot, policy.scenesRoot);
  if (!existsSync(root)) return [];
  const out: RegisteredElanScene[] = [];
  for (const agent of readdirSync(root).map(folderAgent).sort()) {
    const dir = join(root, sceneFolder(agent));
    if (!statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir).filter(x => /\.ya?ml$/u.test(x)).sort()) {
      const file = join(dir, f);
      const p = parseElanSimScene(readFileSync(file, 'utf8'), f);
      if (!p.scene) throw new Error(`elan-sim pack: ${agent}/${f} does not parse — ${p.errors.slice(0, 2).join(' · ')}`);
      if (p.scene.agent !== agent) throw new Error(`elan-sim pack: ${agent}/${f} names agent ${p.scene.agent}`);
      out.push({ id: p.scene.id, title: p.scene.title, agent, file });
    }
  }
  const seen = new Set<string>();
  for (const s of out) { if (seen.has(s.id)) throw new Error(`elan-sim pack: scene id ${s.id} registered twice`); seen.add(s.id); }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The pack shard file's scene ids (src/ux-sim/worlds/packs/<world>/<shard>.yaml). */
export function packShardIds(pack: ElanSimPackPolicy = loadElanSimPackPolicy(), repoRoot = REPO_ROOT): string[] {
  const d = parseYaml(readFileSync(join(repoRoot, 'src/ux-sim/worlds/packs', pack.world, `${pack.shard}.yaml`), 'utf8')) as { scenarios?: Array<{ id?: unknown }> } | null;
  return (d?.scenarios ?? []).map(r => String(r.id));
}

/**
 * The Weave Play seam (contract elan-sim-node@1): a node names a pack ref `<world>/<SCENE-ID>` (⊕ optional brain stub | replay) and
 * gets the scene's elan-sim-receipt@1 — the same bytes `eln sim elan <agent> --scene <ID>` prints. An unknown ref throws (never a
 * guessed scene). Weave Play reads verdict · expect[] · alarms for the node chip («기대표 3/3»); it never writes the receipt.
 */
// The brain override (replay a recorded cassette) arrives with ELAN-SIM-BRAIN-REPLAY (#45628) — this seam runs the scene's own brain.
export interface ElanSimNodeCall { readonly ref: string }

export async function runElanSimPackRef(call: ElanSimNodeCall, opts: { policy?: ElanSimPolicy; pack?: ElanSimPackPolicy; repoRoot?: string } = {}): Promise<ElanSimReceipt> {
  const policy = opts.policy ?? loadElanSimPolicy();
  const pack = opts.pack ?? loadElanSimPackPolicy();
  const slash = call.ref.indexOf('/');
  const world = slash > 0 ? call.ref.slice(0, slash) : '';
  const id = call.ref.slice(slash + 1);
  if (world !== pack.world) throw new Error(`elan-sim node: ${call.ref} — the elan scenes are pack ${pack.world}/<SCENE-ID>`);
  const hit = allRegisteredElanScenes(policy, opts.repoRoot).find(s => s.id === id);
  if (!hit) throw new Error(`elan-sim node: no registered elan scene ${id}`);
  const scene = parseElanSimScene(readFileSync(hit.file, 'utf8'), hit.file).scene!;
  return runElanSimScene(scene, { policy, ...(opts.repoRoot ? { repoRoot: opts.repoRoot } : {}) });
}

/** One pack scene outcome from a receipt: only «pass» passes (fail · unsupported · error never count · known-defect = its own red reason). */
export function packOutcome(receipt: ElanSimReceipt): { ok: true } | { ok: false; diff: string; reason: string } {
  if (receipt.verdict === 'pass') return { ok: true };
  // a known-defect scene (main's known_defect mark): RED is its expected state — the pack row says red with this exact reason
  if (receipt.verdict === 'known-defect') return { ok: false, reason: 'elan-sim known-defect', diff: renderElanSim([{ file: receipt.scene, receipt, errors: [] }]) };
  return { ok: false, reason: `elan-sim ${receipt.verdict}`, diff: renderElanSim([{ file: receipt.scene, receipt, errors: [] }]) };
}
