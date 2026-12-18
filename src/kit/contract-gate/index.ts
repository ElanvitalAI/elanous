// CONTRACT-GATE-CENTRAL (OP 12-18 20:1x · 대표 «골 저작 요구사항은 언제든 다시 평가 · 그 내용은 중앙화 로직을 통과해 진행») — owner TC.
// S: 12-18 — 32 PRs landed whose cells' contracts named proof scenes, and the judge butler refused them after landing (greens 0/h).
//    The pregate launcher's core-proof step (CELL-CORE-PROOF-AT-READY) asks only whether the scene is REGISTERED on the head (and its
//    expect row says green); nothing before landing RUNS the contract's core scene, so «registered» was read as «proved».
// C: one evaluator — the launcher plans (board ⊕ head registry → the bound cells' core scenes · cell-door prCoreProof), the gate
//    worker runs those scenes on the gate tree (this module) · no second reader of the contract, no numeric ceiling.
// Q: did the PR head actually make its cell's core contract scenes green?
// A: `eln work cell core-proof` prints «contract-scene: <CELL>·<world>/<SCENE>» for every present core scene (the plan) ·
//    the pregate worker hands that plan to `eln work cell contract-scenes --run …` (SimKit on the gate tree) — a red or
//    expected-red scene = RED «contract-scene-red: …» · a run that could not finish = unmeasured (named · never a pass).
// World-general: a cell/contract is a product concept — no host, seat or HQ path literals here.

/** The one grammar (cell-door reads these too · pregate.py CONTRACT_SCENE_LINE is pinned to them by test): a cell id and a scene ref. */
export const CELL_ID_SOURCE = '[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*';
export const SCENE_REF_SOURCE = '([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)';
export const CELL_ID_RE = new RegExp(`^${CELL_ID_SOURCE}$`, 'u');
export const SCENE_REF_RE = new RegExp(`^${SCENE_REF_SOURCE}$`, 'u');
/** `<CELL>·<world>/<SCENE>` — the one token the plan line, the worker argv and the verdict lines share. */
const SCENE_TOKEN = new RegExp(`^(${CELL_ID_SOURCE})·(${SCENE_REF_SOURCE.replace(/\((?!\?)/gu, '(?:')})$`, 'u');

export interface ContractScene { readonly cell: string; readonly ref: string }
export type ContractSceneVerdict = 'green' | 'expected-red' | 'red';
/** Runs one registered scene on the current tree → its verdict · throws when the run could not finish (unmeasured). */
export type ContractSceneRunner = (ref: string) => Promise<ContractSceneVerdict>;

/** The plan line prefix `eln work cell core-proof` prints on a pass (the launcher parses these). */
export const CONTRACT_SCENE_PLAN = 'contract-scene: ';

/** Never prints a token the worker could not read back — a ref outside the grammar throws (core-proof turns it into unmeasured). */
export const formatContractScene = (s: ContractScene): string => { const t = `${s.cell}·${s.ref}`; parseContractScene(t); return t; };

export function parseContractScene(text: string): ContractScene {
  const m = SCENE_TOKEN.exec(text.trim());
  if (!m) throw new Error(`contract-scenes: «${text}» is not <CELL>·<world>/<SCENE>`);
  return { cell: m[1]!, ref: m[2]! };
}

/** The launcher's plan from core-proof stdout — every «contract-scene: …» line (other lines ignored). */
export function contractScenePlan(stdout: string): ContractScene[] {
  return stdout.split(/\r?\n/u).filter(l => l.startsWith(CONTRACT_SCENE_PLAN)).map(l => parseContractScene(l.slice(CONTRACT_SCENE_PLAN.length)));
}

export interface ContractScenesOut {
  /** 0 = every planned scene green (or none planned) · 1 = a scene red / expected-red · 2 = none red but a run unmeasured */
  readonly code: 0 | 1 | 2;
  readonly green: string[];
  readonly red: string[];
  readonly unmeasured: string[];
  /** one line per (cell, scene) in plan order — the step's raw output */
  readonly lines: string[];
}

/** Run the planned core scenes once each (a scene two cells share runs once) and name every verdict per cell. */
export async function runContractScenes(plan: readonly ContractScene[], run: ContractSceneRunner): Promise<ContractScenesOut> {
  const verdicts = new Map<string, ContractSceneVerdict | { error: string }>();
  for (const s of plan) {
    if (verdicts.has(s.ref)) continue;
    try { verdicts.set(s.ref, await run(s.ref)); }
    catch (error) { verdicts.set(s.ref, { error: (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200) }); }
  }
  const green: string[] = []; const red: string[] = []; const unmeasured: string[] = []; const lines: string[] = [];
  for (const s of plan) {
    const v = verdicts.get(s.ref)!; const token = formatContractScene(s);
    if (typeof v === 'object') { unmeasured.push(token); lines.push(`contract-scene-unmeasured: ${token} ${v.error}`); }
    else if (v === 'green') { green.push(token); lines.push(`contract-scene-green: ${token}`); }
    else { red.push(token); lines.push(`contract-scene-red: ${token} (${v})`); }
  }
  if (!plan.length) lines.push('contract-scenes: none planned — no effect');
  return { code: red.length ? 1 : unmeasured.length ? 2 : 0, green, red, unmeasured, lines };
}
