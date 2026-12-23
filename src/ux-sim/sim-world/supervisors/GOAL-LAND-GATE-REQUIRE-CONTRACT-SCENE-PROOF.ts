// 칸: LAND-GATE-REQUIRE-CONTRACT-SCENE · SCENE-AUTHOR-D1A45B6AEAFC40ABD018DCC8
// GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF — the landing gate refuses a PR whose contract proof scene is missing,
// and the refusal hands the author a repair cell that asks for that scene.
// Synthetic events at the real entry point: three open PRs and their pregate receipts (written as receipt.json in
// ctx.universeRoot and read back by the real readPregateReceipt) go through one live tickLand with the real repair-cell
// port, whose policy is the shipped graphs/loop-agents/land-steward/repair-cell.yaml. The incident policy
// (land-steward/policies.yaml) and the pipeline contract (graphs/contracts/pipeline.yaml) are read from their files.
// The proved head lands; the missing-scene and unchecked heads are refused contract-scene-absent, mail as a request,
// sit on the contract-scene landable clause, and get a LAND-REPAIR cell whose core claim names the proof scene —
// not the generic «merges origin/main» claim a missing scene used to inherit.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { landableCoverage, parsePipelineContract } from '../../../kit/pipeline/index.js';
import { PIPELINE_CONTRACT_PATH } from '../../../kit/pipeline/live.js';
import { decideCachePath, readDecideCache } from '../../../land-graph/incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { isActionRequiredRefusal } from '../../../land-graph/refusal-incident.js';
import { loadRepairCellPolicy, type RepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const CLS = 'contract-scene-absent';
const CELL = 'LAND-GATE-REQUIRE-CONTRACT-SCENE';
const SCENE = 'land/LAND-GATE-REQUIRE-CONTRACT-SCENE';

export interface ContractSceneProof {
  readonly landed: number[];
  readonly refused: Record<number, string | null>;
  readonly mail: Record<number, boolean>;
  readonly clause: string | null;
  readonly uncovered: boolean;
  readonly claims: Record<number, string>;
}

/** Drive one live land tick over the synthetic PRs. `policy` = the repair-cell policy the tick reads (the shipped file by default). */
export async function contractSceneProof(root: string, policy: () => RepairCellPolicy = () => loadRepairCellPolicy()): Promise<ContractSceneProof> {
  const prs: PrInfo[] = [1, 2, 3].map(n => ({ number: 48400 + n, head: String(n).repeat(40), base: 'main', draft: false, state: 'OPEN',
    title: `[OP] ${CELL} fixture ${n}`, author: 'TC', files: ['src/land-graph/land-graph.ts'], body: `칸: ${CELL}` }));
  const [proved, missing, unchecked] = prs as [PrInfo, PrInfo, PrInfo];
  const write = (pr: PrInfo, body: Record<string, unknown>, red: boolean): Receipt => {
    const dir = join(root, 'receipts', String(pr.number));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ head: pr.head, pr: pr.number, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'sim',
      focused: ['src/land-graph/land-graph.test.ts'], rawDir: dir, grade: 'L2', steps: [{ name: 'focused', exit: 0 }], ...body }));
    const r = readPregateReceipt(dir, { red, expectedPr: pr.number });
    if (!r) throw new Error(`receipt unreadable: ${dir}`);
    return r;
  };
  const receipts = new Map<number, Receipt>([
    [proved.number, write(proved, { contractScenes: { status: 'green', plan: [`${CELL}·${SCENE}`] }, coreProof: 'pass' }, false)],
    [missing.number, write(missing, { status: 'RED', failure: `core-proof-absent: ${CELL}·${SCENE}`, steps: [{ name: 'core-proof', exit: 1 }] }, true)],
    [unchecked.number, write(unchecked, { coreProof: 'pass', contractScenes: { status: 'running', plan: [] } }, false)],
  ]);
  const landed: number[] = [];
  const added: ChecklistAddInput[] = [];
  const deps: LandDeps = {
    now: () => new Date('2026-12-21T00:00:00Z'), stateRoot: join(root, 'state'), mode: 'live', slots: 3,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: n => receipts.get(n) ?? null, olderReceiptHead: () => null,
    focused: () => ({ pass: 9, fail: 0 }), security: () => [],
    land: async pr => { landed.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
    repairCell: { policy, board: () => ({ version: '0.4.23', ids: new Set<string>() }), add: (_v, input) => { added.push(input); } },
  };
  mkdirSync(deps.stateRoot, { recursive: true });
  const tick = await tickLand(deps);
  const incidents = loadIncidentPolicy();
  const pipeline = parsePipelineContract(readFileSync(PIPELINE_CONTRACT_PATH, 'utf8')).contract;
  const refused: Record<number, string | null> = {};
  const mail: Record<number, boolean> = {};
  for (const d of tick.decisions) {
    if (d.action === 'land') continue;
    refused[d.pr] = d.cls ?? null;
    mail[d.pr] = !!d.cls && !!incidents && isActionRequiredRefusal(d.cls, incidents);
  }
  const claims: Record<number, string> = {};
  for (const input of added) {
    const n = Number(/^PR #(\d+)$/u.exec(input.source ?? '')?.[1]);
    claims[n] = input.contract?.core[0]?.claim ?? '';
  }
  return {
    landed: landed.sort(), refused, mail,
    clause: pipeline?.landable.find(c => c.refuse.includes(CLS))?.id ?? null,
    uncovered: !pipeline || landableCoverage(pipeline, [CLS]).missing.length > 0,
    claims,
  };
}

/** The repair cell's claim asks for the PR's proof scene on a new head (not a merge). */
export const asksForScene = (claim: string | undefined, pr: number): boolean =>
  !!claim && claim.includes(`#${pr}`) && /proof scene/u.test(claim) && !/merges origin\/main/u.test(claim);

export function provedContractScene(p: ContractSceneProof): boolean {
  return p.landed.join() === '48401'
    && p.refused[48402] === CLS && p.refused[48403] === CLS
    && p.mail[48402] === true && p.mail[48403] === true
    && p.clause === 'contract-scene' && !p.uncovered
    && asksForScene(p.claims[48402], 48402) && asksForScene(p.claims[48403], 48403);
}

/** #48401#1 (contract-scenes failed step alone and with status:green) and #48401#2 (stale land-decide-cache/2 invalidated). */
export async function contractSceneStepAndCacheProof(root: string): Promise<{ ok: boolean; reason?: string; detail?: unknown }> {
  const prs: PrInfo[] = [4, 5].map(n => ({
    number: 48400 + n, head: String(n).repeat(40), base: 'main', draft: false, state: 'OPEN',
    title: `[OP] ${CELL} fixture ${n}`, author: 'TC', files: ['src/land-graph/land-graph.ts'], body: `칸: ${CELL}`,
  }));
  const [stepOnly, greenWithFailedStep] = prs as [PrInfo, PrInfo];
  const write = (pr: PrInfo, body: Record<string, unknown>, red: boolean): Receipt => {
    const dir = join(root, 'receipts', String(pr.number));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
      head: pr.head, pr: pr.number, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'sim',
      focused: ['src/land-graph/land-graph.test.ts'], rawDir: dir, grade: 'L2',
      steps: [{ name: 'focused', exit: 0 }, { name: 'contract-scenes', exit: 1 }], ...body,
    }));
    const r = readPregateReceipt(dir, { red, expectedPr: pr.number });
    if (!r) throw new Error(`receipt unreadable: ${dir}`);
    return r;
  };
  const receipts = new Map<number, Receipt>([
    [stepOnly.number, write(stepOnly, {}, true)],
    [greenWithFailedStep.number, write(greenWithFailedStep, { contractScenes: { status: 'green', plan: [`${CELL}·${SCENE}`] } }, true)],
  ]);
  const landed1: number[] = [];
  const state1 = join(root, 'state-step');
  mkdirSync(state1, { recursive: true });
  const tick1 = await tickLand({
    now: () => new Date('2026-12-21T00:00:00Z'), stateRoot: state1, mode: 'live', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: n => receipts.get(n) ?? null, olderReceiptHead: () => null,
    focused: () => ({ pass: 9, fail: 0 }), security: () => [],
    land: async pr => { landed1.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
  });
  const d4 = tick1.decisions.find(d => d.pr === 48404);
  const d5 = tick1.decisions.find(d => d.pr === 48405);
  if (landed1.length !== 0 || d4?.action !== 'refuse' || d4.cls !== CLS || d5?.action !== 'refuse' || d5.cls !== CLS) {
    return { ok: false, reason: '48401#1 failed contract-scenes step not refused contract-scene-absent', detail: { landed1, d4, d5 } };
  }

  // #48401#2: pre-gate land-decide-cache/2 with identical fingerprints must be invalidated and refused on contract-scenes=red
  const cachePr: PrInfo = {
    number: 48406, head: '6'.repeat(40), base: 'main', draft: false, state: 'OPEN',
    title: `[OP] ${CELL} fixture 6`, author: 'TC', files: ['src/land-graph/land-graph.ts'], body: `칸: ${CELL}`,
  };
  const cacheRoot = join(root, 'state-cache');
  mkdirSync(cacheRoot, { recursive: true });
  const baseReceipt = write(cachePr, { contractScenes: { status: 'green', plan: [`${CELL}·${SCENE}`] }, coreProof: 'pass', steps: [{ name: 'focused', exit: 0 }] }, false);
  const landed2: number[] = [];
  const baseDeps: LandDeps = {
    now: () => new Date('2026-12-21T00:00:00Z'), stateRoot: cacheRoot, mode: 'live', slots: 0,
    listPrs: async () => [cachePr], prNow: async n => (n === cachePr.number ? cachePr : null),
    receipt: () => baseReceipt, olderReceiptHead: () => null,
    focused: () => ({ pass: 9, fail: 0 }), security: () => [],
    land: async pr => { landed2.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
    incremental: { mainSha: () => 'a'.repeat(40), mainChangedFiles: () => new Set(), receiptFingerprint: () => 'unchanged' },
  };
  await tickLand(baseDeps);
  const cache = readDecideCache(cacheRoot);
  if (cache.entries[cachePr.number]?.action !== 'land') {
    return { ok: false, reason: '48401#2 setup did not populate land cache', detail: cache.entries[cachePr.number] };
  }
  writeFileSync(decideCachePath(cacheRoot), JSON.stringify({ ...cache, schema: 'land-decide-cache/2' }));
  const tick2 = await tickLand({ ...baseDeps, slots: 1, receipt: () => ({ ...baseReceipt, contractScenes: 'red' }) });
  const d6 = tick2.decisions[0];
  if (landed2.length !== 0 || d6?.action !== 'refuse' || d6.cls !== CLS) {
    return { ok: false, reason: '48401#2 stale land-decide-cache/2 was not invalidated', detail: { landed2, d6 } };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-GATE-REQUIRE-CONTRACT-SCENE-PROOF',
  title: 'A land tick refuses heads with no green contract scene and files a repair cell asking for the scene',
  async run(ctx: SimWorldScenarioContext) {
    const proof = await contractSceneProof(ctx.universeRoot);
    const stepAndCache = await contractSceneStepAndCacheProof(ctx.universeRoot);
    const ok = provedContractScene(proof) && stepAndCache.ok;
    ctx.recorder.event('land.contract-scene-proof', { ...proof, stepAndCache });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: ok ? 3 : 0, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
    return ok ? { ok: true } : { ok: false, reason: stepAndCache.reason, diff: JSON.stringify({ proof, stepAndCache }) };
  },
}];
