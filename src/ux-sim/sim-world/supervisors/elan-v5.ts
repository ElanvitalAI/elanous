// SIM-WORLD supervisors · ELAN (loop agent v5 · 대표 22:4x 이름 «엘란» · 은유 «살아 있는 세포») (대표 12-02 22:0x «시뮬레이션을 통해서 이것들이 다 가능한지 확인해 주세요» ·
// 22:2x «엘란은 넥서스 세계 안내(주인 수호자)를 받고 움직이며 환경 고유 형태로 만들지 않는다»). Design page = the v5 loop agent:
// a work capsule that sleeps, wakes with scoped secrets, supervises/executes/remembers, cleanses and sleeps again, while it trades
// signals with the existing supervisors. RFC = 내부 문서 `LOOP-AGENT-V5`.
//
// Each scene runs seeds 1–5 and writes one VERDICT row per design claim: result PASS/FAIL · who carried it (now = the shipped kit ·
// proto = elan-v5-proto.ts · partial = shipped kit + a proto seam · missing = neither) · the piece still needed · the
// environment-specific assumption that remains in today's code. A scene is green when its rows equal the literal table below
// (rule 11: expectations are literals written here, never read back from the code under test) — a FAIL row is a FINDING, kept
// literal so a later fix flips it on purpose.
//   S1  life: dormant → wake (scoped secret · value 0) → tick → cheapest capsule → done-when → cleanse (leftovers 0 · secrets 0) →
//       lesson → dormant
//   S2  warm reuse: the same template's second job skips the remembered-ineffective step · another domain is out of memory range
//   S3  receptors through the WORLD GUIDE: guide answer → normalized world → signal owner · the org line changes → next wake follows ·
//       an ownerless signal → one first-class case to the escalation
//   S4  coordination: same work → the worker-registry owner lock · same resource → the guardian arbitrates
//   S5  division · homeostasis: a flood → more instances inside the COS desired count · saturation grows · failure grows 0
//   S6  apoptosis: over budget (the graph runner's USD budget) · repeated failure → cleanse and sleep
//   S7  ARG: L1/L2 inside the cap self-applied · L3 → proposal envelope · parent cap inherited
//   S8  self-generation: instance auto · variant inside the cap · new template stops at the gate · depth limit · agent.yaml mode
//   S9  verbs 7 in one workflow (graph runner · fake providers) · per-verb operational handler status
//   S10 scale-out three ways: instances N · graph branches + join · remote capsule leases · cost KPI GB·h · idle 0
//   S11 one elan code, two world models (federation · single PC) · no guide → minimal world
//   S12 multi-surface · S13 colony · S14 fusion · S15 remote federation · S16 map-reduce (대표 23:3x)
//   S17 swarm without an assigner: stigmergy · thresholds · recruitment · trails · robustness · vs DSP push (대표 23:5x) · main evidence =
//       response time ⊕ specialization · an experience-acceleration-0 variant next to it (대표 20:5x)
//   S7  (대표 20:5x decision) L2 = a node add inside the verb vocabulary is self-applied with a receipt (what · why · signal · graph hash
//       before/after) · one-command rollback · the supervisor tick rolls a bad change back (S7.f · S7.g) · L3 stays a proposal
//   S18 weight classes: feather → normal → heavy → feather · body nucleus → organs → membrane · identity/memory/pack/secret/signals kept ·
//       dormant = organs 0 (대표 20:5x)
//   P1 land-repair elan · P2 HQ-mover elan · P3 mission elan (대표 «파일럿 셋도 시뮬레이션») — synthetic events · done · leftovers 0 ·
//       receipts · human interventions · GB·h next to the hand-tab / TA baselines
//   S19 a pack carries its own graph and calls skills · an environment without the skill → stop with an install proposal (대표 20:5x)
// Placeholder hosts only · LLM 0 · no ssh · no mail · universe-local state.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { revokeSupply, supply, type SupplyDeps } from '../../../secret/supply.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import {
  emptyFiveLayerSnapshot, loadFiveLayerMemory, recordLessonAndPromotePolicy, saveFiveLayerMemory, selectLadderActionWithMemory, type EffectRecord,
} from '../../../loop-agent/v3/memory-v34.js';
import { lintAgentYaml, type AgentMemoryConfig, type AgentScalePolicy } from '../../../loop-agent/v3/agent-yaml.js';
import { accountableOf, parseLiaisonMap, type LiaisonMap } from '../../../kit/liaison/index.js';
import { loadOpsWorkPolicy, opsArgDecision, type ArgChange, type OpsHeader, type OpsWorkPolicy } from '../../../kit/ops-work/index.js';
import { readArgLedger } from '../../../kit/ops-work/supervise.js';
import { parseSkillMd } from '../../../skills/skill-manifest.js';
import { createHash } from 'node:crypto';
import { parseTaLandPack, prescriptionFor } from '../../../kit/ta-land/index.js';
import { saveAttachmentBlob, resolveAttachmentPath } from '../../../boot/attachment-store.js';
import { parseArgOpenProposal } from '../../../graph-runner/arg-open-proposal.js';
import { parseStageSlotsPolicy, planStageCap, type StageSignal } from '../../../kit/stage-slots/index.js';
import { desiredCapsuleCount, leaseWorkerIdFor, shardKeyFor, type ScaleWorkItem } from '../../../kit/loop-scale-out/index.js';
import { decideGraphApproval, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { defaultProductionInProcessHandlers, type InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import {
  apoptosis, ArgBook, gapOutcome, signReceipts, verifySignature, type GapOutcome, type MoveGap, classFor, cleanseOk, effectTick, graphHash, growBody, nodeAddLevel, receiptComplete, runColony, skillPreflight, type GraphDoc, type Nucleus, type WeightClass, type ColonyParams, type ColonyStats, divide, gbHours, minimalWorld, pickCapsule, receptorOwner, signalRow, spawnDecision, worldFromGuide,
  SIGNAL_KINDS, type BoardRow, type CleanseReceipt, type SignalKind, type WorldGuideAnswer, type WorldModel,
} from './elan-v5-proto.js';
import { WORKER_KINDS, WORKER_OPERATIONS } from '../../../worker/contract.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // not-policy: scenario clock unit
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export type Carried = 'now' | 'proto' | 'partial' | 'missing';
export interface Verdict {
  readonly id: string;
  readonly scene: string;
  readonly claim: string;
  readonly result: 'PASS' | 'FAIL';
  readonly carried: Carried;
  /** the piece still needed (size: S ≤ 1 day · M ≤ 3 days · L = a elan of its own) — '' when nothing */
  readonly piece: string;
  /** environment-specific assumption left in today's code ('' = none) */
  readonly env: string;
  readonly why: string;
}

/** Every verdict any scene wrote during this process (the report and the HTML table read it). */
export const VERDICTS: Verdict[] = [];

/** LITERAL expectations: `<id> <result> <carried>` per claim (OPS-RULES 11). */
export const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  S1: ['S1.a PASS partial', 'S1.b PASS now', 'S1.c PASS now', 'S1.d PASS proto', 'S1.e PASS partial', 'S1.f FAIL partial', 'S1.g PASS now', 'S1.h PASS now'],
  S2: ['S2.a PASS now', 'S2.b PASS now', 'S2.c PASS partial'],
  S3: ['S3.a PASS proto', 'S3.b PASS now', 'S3.c PASS partial', 'S3.d PASS partial', 'S3.e PASS proto'],
  S4: ['S4.a PASS now', 'S4.b PASS proto'],
  S5: ['S5.a PASS partial', 'S5.b PASS now', 'S5.c PASS partial'],
  S6: ['S6.a PASS partial', 'S6.b PASS proto', 'S6.c PASS proto'],
  S7: ['S7.a PASS now', 'S7.b PASS now', 'S7.c PASS partial', 'S7.d PASS now', 'S7.e PASS now', 'S7.f PASS partial', 'S7.g PASS proto'],
  S8: ['S8.a PASS proto', 'S8.b PASS partial', 'S8.c PASS partial', 'S8.d PASS proto', 'S8.e FAIL missing'],
  S9: ['S9.a PASS now', 'S9.b PASS now', 'S9.c PASS now', 'S9.d PASS now', 'S9.e PASS now', 'S9.f PASS now', 'S9.g PASS now', 'S9.h PASS now'],
  S10: ['S10.a PASS now', 'S10.b PASS now', 'S10.c PASS partial', 'S10.d PASS proto'],
  S11: ['S11.a PASS proto', 'S11.b PASS proto', 'S11.c PASS proto'],
  S12: ['S12.a PASS now', 'S12.b PASS now', 'S12.c PASS partial'],
  S13: ['S13.a PASS partial', 'S13.b PASS now', 'S13.c PASS proto'],
  S14: ['S14.a PASS partial', 'S14.b PASS proto', 'S14.c PASS partial'],
  S15: ['S15.a PASS proto', 'S15.b PASS now', 'S15.c PASS now'],
  S16: ['S16.a PASS partial', 'S16.b PASS now', 'S16.c PASS proto', 'S16.d PASS proto'],
  S17: ['S17.a PASS partial', 'S17.b PASS proto', 'S17.c PASS proto', 'S17.d PASS partial', 'S17.e PASS partial', 'S17.f PASS proto', 'S17.g PASS proto', 'S17.h PASS proto'],
  S18: ['S18.a PASS proto', 'S18.b PASS partial', 'S18.c PASS partial'],
  S19: ['S19.a PASS partial', 'S19.b PASS partial', 'S19.c PASS proto'],
  P1: ['P1.a PASS partial', 'P1.b PASS now', 'P1.c PASS partial', 'P1.d PASS partial', 'P1.e PASS partial', 'P1.f PASS proto'],
  P2: ['P2.a PASS now', 'P2.b PASS partial', 'P2.c PASS partial', 'P2.d PASS proto', 'P2.e PASS proto', 'P2.f PASS proto'],
  P3: ['P3.a PASS proto', 'P3.b PASS proto', 'P3.c PASS now', 'P3.d PASS partial', 'P3.e PASS proto'],
};

/** Run one scene body over seeds 1–5 · the verdicts of every seed must agree · the agreed rows must equal EXPECTED[scene]. */
async function scene(ctx: SimWorldScenarioContext, id: string, body: (seed: number, root: string) => Promise<Verdict[]>): Promise<SimWorldScenarioOutcome> {
  let first: Verdict[] | null = null;
  for (const seed of seeds(ctx.seed)) {
    const root = join(ctx.universeRoot, `v5-${id}-s${seed}`);
    mkdirSync(root, { recursive: true });
    let rows: Verdict[];
    try { rows = await body(seed, root); } catch (e) { return fail('crash', `${id} seed ${seed}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
    const line = rows.map(r => `${r.id} ${r.result} ${r.carried}`);
    if (!first) first = rows;
    else if (JSON.stringify(first.map(r => `${r.id} ${r.result} ${r.carried}`)) !== JSON.stringify(line)) return fail('seed-disagree', `${id} seed ${seed}: ${JSON.stringify(line)} · ${rows.filter((r, k) => `${r.id} ${r.result} ${r.carried}` !== `${first![k]?.id} ${first![k]?.result} ${first![k]?.carried}`).map(r => `${r.id}: ${r.why} (first seed: ${first!.find(f => f.id === r.id)?.why})`).join(' | ')}`);
  }
  for (const r of first!) { const i = VERDICTS.findIndex(v => v.id === r.id); if (i >= 0) VERDICTS.splice(i, 1, r); else VERDICTS.push(r); }
  ctx.recorder.event(`elan:${id}`, { rows: first!.map(r => `${r.id} ${r.result} ${r.carried} — ${r.why}`) });
  const got = first!.map(r => `${r.id} ${r.result} ${r.carried}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED[id])) return fail('verdict-table', `${id}: got ${JSON.stringify(got)} want ${JSON.stringify(EXPECTED[id])} · ${first!.filter(r => !EXPECTED[id]!.includes(`${r.id} ${r.result} ${r.carried}`)).map(r => `${r.id}: ${r.why}`).join(' | ')}`);
  return { ok: true };
}
const v = (id: string, claim: string, pass: boolean, carried: Carried, piece: string, env: string, why: string): Verdict =>
  ({ id, scene: id.split('.')[0]!, claim, result: pass ? 'PASS' : 'FAIL', carried, piece, env, why });

// ── the world guide (nexus side · owner GUARDIAN) ─────────────────────────────────────────────────────────────────────────
/** Signal → R&R domain of the liaison map (the guide's table · proposed graphs/policies/world-guide.yaml). */
export const SIGNAL_DOMAINS: Readonly<Record<SignalKind, string>> = {
  'need-resource': '머신 관리', capacity: '연방 용량', health: '손 정지', 'pr-ready': '착지', evidence: '판정', proposal: '행정',
};
const LIAISON_TEXT = (): string => readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8');
/** The federation answer the guide would serve: owners = the ONE A of each signal's R&R domain in the real map. */
export function federationGuide(map: LiaisonMap): WorldGuideAnswer {
  const roles = Object.fromEntries(SIGNAL_KINDS.map(k => [k, accountableOf(map.rnr, SIGNAL_DOMAINS[k])])) as Record<SignalKind, string | null>;
  return { schema: 'world-guide/1', kind: 'federation', roles, escalation: 'OP', capsules: ['subagent', 'hand-tab', 'child-harness', 'ta-pod'],
    hosts: ['host-a', 'host-b', 'host-c'], secretTarget: 'ta', scaleOut: true };
}
/** A single PC (a member's laptop): one eln answers every role, the user is the escalation, no Pod, no remote. */
export const SINGLE_PC_GUIDE: WorldGuideAnswer = {
  schema: 'world-guide/1', kind: 'single-pc',
  roles: { 'need-resource': 'ELN', capacity: 'ELN', health: 'ELN', 'pr-ready': 'ELN', evidence: 'ELN', proposal: 'USER' },
  escalation: 'USER', capsules: ['subagent', 'hand-tab', 'child-harness'], hosts: ['this-pc'], secretTarget: 'config-dir', scaleOut: false,
};
const liveMap = (text = LIAISON_TEXT()): LiaisonMap => { const m = parseLiaisonMap(text).map; if (!m) throw new Error('liaison map unreadable'); return m; };

// ── one elan, run against a world model (the same code in every world · S1 · S11) ────────────────────────────────────────
interface ElanRun {
  readonly world: WorldModel;
  readonly capsule: string | null;
  readonly board: BoardRow[];
  readonly receipt: CleanseReceipt;
  readonly secretRefused: string | null;
  readonly secretInjected: boolean;
  readonly dormantRowsBefore: number;
  readonly rowsWhileWorking: number;
  readonly doneWhenMet: boolean;
  readonly lessonSaved: boolean;
  readonly memoryAfter: boolean;
  readonly revokeOk: boolean;
}
const SECRET_VALUE = (seed: number) => `ghp_${'S'.repeat(36)}${seed}`; // a key-shaped placeholder, never a real one

/** The secret-supply door with fake delegates (the injector writes into `podEnv` only). */
function simSupplyDeps(configDir: string, seed: number, elan: string, podEnv: Map<string, string>): SupplyDeps {
  return {
    configDir, now: () => Date.parse('2026-12-02T13:00:00Z') + seed * MIN, who: () => `sim@${elan}`,
    policy: () => ({ ok: true, policy: { allow: [{ item: 'gh-token', targets: ['ta', 'config-dir'] }] } }),
    delegates: {
      oauthIssue: async () => { throw new Error('no oauth in sim'); },
      staticIssue: async (item, to) => { podEnv.set(item, SECRET_VALUE(seed)); return { ok: true, leaseId: `static-${seed}-${to.length}`, expiresAt: Date.now() + 60 * MIN }; },
      podSupply: async (item) => { podEnv.set(item, SECRET_VALUE(seed)); return { leaseId: `pod-${seed}`, expiresAt: Date.now() + 60 * MIN }; },
      // the shipped revoke door knows only static and OAuth leases — a Pod/TA mount has no revoke delegate
      staticRevoke: async (id) => { if (id.startsWith('static-')) { podEnv.clear(); return true; } return false; },
      oauthRevoke: async () => false,
    },
  };
}

async function runElan(root: string, seed: number, world: WorldModel, work: { multiTurn: boolean; writesCode: boolean; risky: boolean }): Promise<ElanRun> {
  const elan = `elan-${seed}`;
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  const dormantRowsBefore = registry.listWorkers().length;
  // wake: secret scope from the world (the target kind comes from the guide · minimal world = none)
  const podEnv = new Map<string, string>(); // the capsule's mounted env (the fake injector writes here only)
  const logs: string[] = [];
  const deps = simSupplyDeps(join(root, 'cfg'), seed, elan, podEnv);
  let leaseId: string | null = null; let secretRefused: string | null = null;
  if (world.secretTarget) {
    const to = world.secretTarget === 'config-dir' ? join(root, 'cfg-elan') : `${world.secretTarget}:${elan}`;
    const got = await supply({ item: 'gh-token', to }, deps);
    if (got.ok) leaseId = got.leaseId;
    const wrong = await supply({ item: 'claude-acp', to: `ta:${elan}` }, deps); // out of scope: a host-only item to a capsule
    secretRefused = wrong.ok ? null : wrong.reason;
  }
  registry.registerWorker({ id: `${elan}:job`, kind: 'inline-agent', owner: elan, goal: 'v5 sim job' });
  const rowsWhileWorking = registry.listWorkers().length;
  // tick → cheapest capsule → nodes → done-when
  const pick = pickCapsule(work, world);
  const workDir = join(root, 'capsule', elan);
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, 'scratch.txt'), 'work');
  logs.push(`capsule ${pick?.capsule ?? 'none'} on ${world.hosts[0] ?? 'self'}`);
  const board: BoardRow[] = [signalRow(world, elan, 'need-resource', 'slot'), signalRow(world, elan, 'pr-ready', `pr-${seed}`), signalRow(world, elan, 'evidence', `ev-${seed}`)];
  const doneWhenMet = pick !== null && board.some(b => b.signal === 'pr-ready');
  // cleanse: capsule folder · registry row · secret lease · logs scanned for the value
  rmSync(workDir, { recursive: true, force: true });
  let revokeOk = leaseId === null;
  if (leaseId) revokeOk = (await revokeSupply(leaseId, deps)).ok;
  registry.deleteWorker(`${elan}:job`);
  const ledger = existsSync(join(deps.configDir, 'secret-supply-ledger', 'supply.jsonl')) ? readFileSync(join(deps.configDir, 'secret-supply-ledger', 'supply.jsonl'), 'utf8') : '';
  const receipt: CleanseReceipt = {
    elan: elan, leftovers: existsSync(workDir) ? readdirSync(workDir).length + 1 : 0, secretsLive: podEnv.size,
    registryRows: registry.listWorkers().filter(w => w.owner === elan).length,
    secretValueInLogs: [...logs, ledger, JSON.stringify(board)].some(t => t.includes(SECRET_VALUE(seed))),
  };
  // lesson → template memory (memory v3.4 · agent id = the TEMPLATE, so the next instance reads it)
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 10 };
  const memRoot = join(root, 'memory');
  const now = new Date(Date.parse('2026-12-02T13:30:00Z') + seed * MIN);
  const loaded = loadFiveLayerMemory(memRoot, 'tmpl-land-repair', cfg, now);
  const base = loaded.ok ? loaded.memory : emptyFiveLayerSnapshot(now);
  const lesson = recordLessonAndPromotePolicy(memRoot, 'tmpl-land-repair', base.semantic, { pattern: 'stale-base', summary: 'stale base → merge main first', policyKey: 'land_repair_first', suggestedValue: 'merge-main' }, cfg, now);
  const saved = lesson.ok ? saveFiveLayerMemory(memRoot, 'tmpl-land-repair', { ...base, semantic: lesson.semantic }, cfg) : { ok: false as const };
  const reread = loadFiveLayerMemory(memRoot, 'tmpl-land-repair', cfg, now);
  registry.close();
  return { world, capsule: pick?.capsule ?? null, board, receipt, secretRefused, secretInjected: leaseId !== null, dormantRowsBefore, rowsWhileWorking,
    doneWhenMet, lessonSaved: saved.ok, memoryAfter: reread.ok && reread.memory.semantic.knowhow.includes('stale base → merge main first'), revokeOk };
}

// ── scenes ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ELAN_AGENT_YAML = (extra: string[]) => [
  'apiVersion: elanous/loop-agent@3',
  'manifest: { name: elan, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: elan, kpis: [k1] } }',
  'identity: { id: elan, soul: soul.md }',
  'soul: { purpose: repair one refused PR, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }',
  'supervisor: { duty: landing }',
  'policies: { k1_min: 1 }',
  'kpis: [{ name: k1, at_least: $policies.k1_min }]',
  'wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: "{stateRoot}/sim/wake" }] } } } }',
  'body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }',
  'done_when: [pr-ready, evidence-receipt]',
  ...extra,
].join('\n');
function lintElan(root: string, extra: string[]) {
  const dir = join(root, 'pkg'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'soul.md'), '# v5 elan\n');
  return lintAgentYaml(ELAN_AGENT_YAML(extra), dir);
}

const S1 = async (seed: number, root: string): Promise<Verdict[]> => {
  const world = worldFromGuide(federationGuide(liveMap()));
  const r = await runElan(root, seed, world, { multiTurn: seed % 2 === 0, writesCode: false, risky: false });
  const lint = lintElan(root, []);
  const wantCapsule = seed % 2 === 0 ? 'hand-tab' : 'subagent';
  return [
    v('S1.a', '휴면 = 유휴 0 · 깨우면 워커 레지스트리 한 행 · 끝나면 0', r.dormantRowsBefore === 0 && r.rowsWhileWorking === 1 && r.receipt.registryRows === 0, 'partial',
      '수명 상태기(휴면·깨움·회수)를 레지스트리 desired/actual 에 잇기 (S)', '', `rows ${r.dormantRowsBefore}→${r.rowsWhileWorking}→${r.receipt.registryRows}`),
    v('S1.b', '깨움 = eln secret 범위 주입 · 범위 밖 항목 거부 · 값 노출 0', r.secretInjected && r.secretRefused === 'host-only-item' && !r.receipt.secretValueInLogs, 'now',
      '', '공급 대상 꼴이 pod|ta|host|config-dir 뿐 — 엘란 대상(elan:<id>)은 ta: 로 흉내', `injected ${r.secretInjected} · out-of-scope ${r.secretRefused} · value in logs ${r.receipt.secretValueInLogs}`),
    v('S1.c', 'done-when 선언(agent.yaml done_when)', lint.ok && JSON.stringify(lint.compiled?.doneWhen) === '["pr-ready","evidence-receipt"]', 'now', '', '', `lint ${lint.ok} ${JSON.stringify(lint.compiled?.doneWhen ?? lint.errors)}`),
    v('S1.d', '캡슐 사다리에서 가장 싼 칸 선택', r.capsule === wantCapsule, 'proto', '캡슐 선택기 + 실측 비용표 원장(M)', '', `picked ${r.capsule} (want ${wantCapsule})`),
    v('S1.e', 'done-when 판정(결과 봉투 대조)', r.doneWhenMet, 'partial', 'done_when 문자열 → 결과 봉투 판정기(S)', '', `met ${r.doneWhenMet}`),
    v('S1.f', '회수·클린징 영수 = 잔해 0 · 비밀 0 · 레지스트리 0', cleanseOk(r.receipt), 'partial', 'secret supply 에 Pod/TA 임대 회수(podRevoke) 위임 + 클린징 영수 원장(S)',
      'Pod/TA 임대는 TTL 만료로만 사라짐', `receipt ${JSON.stringify(r.receipt)} · revoke ${r.revokeOk}`),
    v('S1.g', '교훈 → 템플릿 기억(memory v3.4 · agent id = 템플릿)', r.lessonSaved && r.memoryAfter, 'now', '', '', `saved ${r.lessonSaved} · reread ${r.memoryAfter}`),
    v('S1.h', '다시 휴면 — 기억만 남음', r.receipt.registryRows === 0 && r.memoryAfter && r.receipt.leftovers === 0, 'now', '', '', `rows ${r.receipt.registryRows} · memory ${r.memoryAfter}`),
  ];
};

const S2 = async (seed: number, root: string): Promise<Verdict[]> => {
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 10 + seed };
  const ladder = ['rebase-retry', 'merge-main', 'resolve-conflict'];
  const works: Record<string, string> = { 'land:stale-base': 'resolve-conflict', 'release:gate-red': 'rerun-gate' };
  const proc: EffectRecord[] = [];
  const runJob = (breach: string, steps: readonly string[]) => {
    let tried = 0; let failed = 0;
    for (let i = 0; i < steps.length + 1; i++) {
      const pick = selectLadderActionWithMemory(steps, breach, proc, [], cfg);
      const remaining = steps.filter(s => !proc.some(p => p.breachKind === breach && p.actionId === s && p.at.startsWith(`job-${jobNo}`)));
      const action = pick.chosenAction && remaining.includes(pick.chosenAction) ? pick.chosenAction : remaining[0];
      if (!action) break;
      tried += 1;
      const ok = action === works[breach];
      proc.push({ at: `job-${jobNo}-${i}`, breachKind: breach, actionId: action, effective: ok, kpiBefore: 0, kpiAfter: ok ? 1 : 0 });
      if (ok) break; failed += 1;
    }
    jobNo += 1;
    return { tried, failed, firstBy: '' };
  };
  let jobNo = 1;
  const first = runJob('land:stale-base', ladder);
  const firstPick2 = selectLadderActionWithMemory(ladder, 'land:stale-base', proc, [], cfg);
  const second = runJob('land:stale-base', ladder);
  const other = selectLadderActionWithMemory(['rerun-gate', 'waive'], 'release:gate-red', proc, [], cfg);
  return [
    v('S2.a', '두 번째 일에 교훈 적용 → 단계·실패 감소', first.tried === 3 && first.failed === 2 && second.tried === 1 && second.failed === 0, 'now', '', '',
      `job1 ${first.tried} steps/${first.failed} fails · job2 ${second.tried}/${second.failed}`),
    v('S2.b', '기억된 무효 단계는 건너뜀(효과 기억 우선)', firstPick2.chosenAction === 'resolve-conflict' && firstPick2.chosenBy === 'effect-memory' && firstPick2.skippedIneffective.length === 2, 'now', '', '',
      `pick ${firstPick2.chosenAction} by ${firstPick2.chosenBy} · skipped ${firstPick2.skippedIneffective.length}`),
    v('S2.c', '다른 영역 일은 기억 범위 밖 · 망각 규칙', other.chosenBy === 'ladder-default' && other.skippedIneffective.length === 0, 'partial',
      '영역 범위 = breachKind 문자열 일치뿐 · 망각 = effect_window 창뿐 → 영역 키·감쇠 규칙(S)', '', `other domain pick ${other.chosenAction} by ${other.chosenBy}`),
  ];
};

const S3 = async (seed: number, root: string): Promise<Verdict[]> => {
  const text = LIAISON_TEXT();
  const world1 = worldFromGuide(federationGuide(liveMap(text)));
  const board1 = SIGNAL_KINDS.map(k => signalRow(world1, `elan-${seed}`, k, `s${seed}`));
  // receptors: each supervisor reads the rows addressed to it
  const responders = ['GUARDIAN', 'COS', 'RUN-DOCTOR', 'TRAIN-MANAGER', 'JUDGE-BUTLER'];
  const answered = Object.fromEntries(responders.map(r => [r, board1.filter(b => b.to === r).length]));
  writeFileSync(join(root, 'board.jsonl'), board1.map(b => JSON.stringify(b)).join('\n') + '\n');
  // org change: 착지 A moves to LAND-STEWARD and the R&R map gains «연방 용량: A COS» → the NEXT wake follows (no elan change).
  // The live map carries «연방 용량» since RNR-REFRESH-1203 (#42182) — inject it only when absent (a duplicate key = unreadable map).
  const moved = text.replace(/(\n    착지:\n(?:      .*\n)*?      A: )TRAIN-MANAGER/u, '$1LAND-STEWARD');
  const changed = /\n    연방 용량:\n/u.test(moved) ? moved : moved.replace('\n  domains:\n', '\n  domains:\n    연방 용량:\n      kind: resource\n      A: COS\n');
  const world2 = worldFromGuide(federationGuide(liveMap(changed)));
  const board2 = SIGNAL_KINDS.map(k => signalRow(world2, `elan-${seed}`, k, `s${seed}`));
  const own = (b: BoardRow[], k: SignalKind) => b.find(x => x.signal === k)!;
  // the ownerless path (S3.e): the live map now owns every signal (#42182 closed S3.c) — so the orphan is made on purpose: the same
  // map without «연방 용량» (the pre-#42182 state) leaves the capacity signal ownerless → exactly one first-class case to OP
  const orphanText = text.replace(/\n    연방 용량:\n(?: {6}.*\n)*/u, '\n');
  const board0 = SIGNAL_KINDS.map(k => signalRow(worldFromGuide(federationGuide(liveMap(orphanText))), `elan-${seed}`, k, `s${seed}`));
  const firstClass1 = board0.filter(b => b.firstClass);
  return [
    v('S3.a', '세계 안내 질의 → 정규화 세계 모델 → 신호 주인(엘란 코드에 주소 0)', own(board1, 'need-resource').to === 'GUARDIAN' && own(board1, 'pr-ready').to === 'TRAIN-MANAGER' && own(board1, 'evidence').to === 'JUDGE-BUTLER' && own(board1, 'health').to === 'RUN-DOCTOR',
      'proto', '넥서스 «세계 안내» 질의 API(world-guide/1 · 주인 수호자) + 신호→R&R 도메인 표 YAML(M)', '', `owners ${board1.map(b => `${b.signal}→${b.to}`).join(' ')}`),
    v('S3.b', '주인 해석의 원천 = 실제 R&R 지도(liaison-map rnr · A 하나)', accountableOf(liveMap(text).rnr, '머신 관리') === 'GUARDIAN', 'now', '', 'R&R 도메인 이름이 한국어 자유 문자열(신호 어휘와 직접 매칭 불가 → 표 필요)', 'accountableOf(머신 관리)'),
    v('S3.c', '용량 신호 → COS 가 받는다', own(board1, 'capacity').to === 'COS', 'partial', 'liaison-map rnr 에 «연방 용량» 도메인(A COS) 한 줄(S)', 'COS 용량 결정은 steward-mail 스레드에만 있고 R&R 도메인이 없음',
      `capacity → ${own(board1, 'capacity').to}${own(board1, 'capacity').firstClass ? ' (first-class)' : ''}`),
    v('S3.d', '조직 줄을 바꾸면 다음 깨움부터 주인이 바뀜', own(board2, 'pr-ready').to === 'LAND-STEWARD' && own(board2, 'capacity').to === 'COS' && !own(board2, 'capacity').firstClass, 'partial',
      '깨움마다 안내 재질의(캐시 60초 존중)(S)', '', `pr-ready ${own(board1, 'pr-ready').to}→${own(board2, 'pr-ready').to} · capacity ${own(board1, 'capacity').to}→${own(board2, 'capacity').to}`),
    v('S3.e', '주인 없는 신호 = OP 일급 사건 1 · 나머지는 각 감독자가 수용', firstClass1.length === 1 && firstClass1[0]!.to === 'OP' && answered.GUARDIAN === 1 && answered['RUN-DOCTOR'] === 1 && answered['TRAIN-MANAGER'] === 1 && answered['JUDGE-BUTLER'] === 1,
      'proto', '상태판 신호 줄 + 감독자 수용체(구독) 배선(M)', '', `first-class ${firstClass1.map(b => b.signal).join(',')} · answered ${JSON.stringify(answered)}`),
  ];
};

const S4 = async (seed: number, root: string): Promise<Verdict[]> => {
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  registry.registerWorker({ id: `work:PR-${seed}`, kind: 'inline-agent', owner: 'elan-a' });
  let second = 'registered';
  try { registry.registerWorker({ id: `work:PR-${seed}`, kind: 'inline-agent', owner: 'elan-b' }); } catch (e) { second = e instanceof Error ? e.message : String(e); }
  registry.close();
  // same resource: two cells want the last free slot of one host · the guardian grants by the world's room (proto arbitration)
  const world = worldFromGuide(federationGuide(liveMap()));
  const asks = [signalRow(world, 'elan-a', 'need-resource', 'host-a:slot'), signalRow(world, 'elan-b', 'need-resource', 'host-a:slot')];
  const room = 1;
  const granted = asks.filter(a => a.to === 'GUARDIAN').slice(0, room).map(a => a.elan);
  const queued = asks.filter(a => !granted.includes(a.elan)).map(a => a.elan);
  return [
    v('S4.a', '같은 일을 두 엘란이 잡으면 워커 레지스트리 잠금이 정한다', /already registered by elan-a/u.test(second), 'now', '', '', second),
    v('S4.b', '같은 자원을 두 엘란이 원하면 수호자가 중재', granted.length === 1 && queued.length === 1, 'proto', '수호자 «엘란 자원 요청» 문(capacity-door 를 신호 줄로 · 임대 응답)(M)', 'capacity-door 는 우편 문구 분류(phrasing) 기반', `granted ${granted} · queued ${queued}`),
  ];
};

const STAGE_POLICY = () => {
  const p = parseStageSlotsPolicy(parse(readFileSync(join(REPO, 'graphs/policies/stage-slots.yaml'), 'utf8'))).stages.land;
  if (!p) throw new Error('land stage unwired');
  return p;
};
function stagePlan(now: number, kind: 'saturated' | 'failure') {
  const signals: StageSignal[] = [];
  for (let m = 60; m >= 0; m -= 5) signals.push(kind === 'saturated'
    ? { at: now - m * MIN, stage: 'land', waiting: 40, cap: 4, done: 1, refused: {} }
    : { at: now - m * MIN, stage: 'land', waiting: 3, cap: 4, done: 1, refused: { 'unmerged-conflict': 4 } });
  return planStageCap({ now, stage: 'land', policy: STAGE_POLICY(), signals, current: 4, lastChangeAt: null, laneRoom: 50, ghShareLeft: null });
}
const SCALE: AgentScalePolicy = { queueAgeTargetMin: 30, maxParallel: 8, perHost: 2, shardBy: 'cell+head', leaseTtlMin: 30 };
const queueOf = (n: number, now: number): ScaleWorkItem[] => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, kind: 'generic', cell: `C${i}`, head: `${i}`.padStart(12, 'a'),
  enqueuedAtMs: now - 20 * MIN, estDurationMs: 15 * MIN, estCostUsd: 0.1 }));

const S5 = async (seed: number): Promise<Verdict[]> => {
  const now = Date.parse('2026-12-02T14:00:00Z') + seed * MIN;
  const flood = 20 + seed * 3;
  const sizing = desiredCapsuleCount({ policy: SCALE, queue: queueOf(flood, now), activeCount: 1, totalHostSlots: 12, nowMs: now });
  const cosDesired = 4;
  const sat = stagePlan(now, 'saturated'); const bad = stagePlan(now, 'failure');
  const nSat = divide({ sizing, cosDesired, active: 1, stageGrows: sat.delta > 0 });
  const nBad = divide({ sizing, cosDesired, active: 1, stageGrows: bad.delta > 0 });
  return [
    v('S5.a', '일 폭주 → 같은 템플릿 인스턴스 증가 · COS desired 안', nSat > 1 && nSat <= cosDesired && sizing >= nSat, 'partial', 'COS desired(연방 용량) → 엘란 템플릿별 인스턴스 상한 원장 줄(S)', '', `queue ${flood} → sizing ${sizing} → instances ${nSat} (COS ${cosDesired})`),
    v('S5.b', '단계판이 포화 vs 실패를 가른다(포화 = 증설 · 충돌 실패 = 축소)', sat.delta > 0 && bad.delta < 0, 'now', '', '단계 다섯(review·land·release·impl·test)만 — 엘란 일 단계는 없음', `saturated Δ${sat.delta} · failure Δ${bad.delta} (${bad.why.slice(0, 60)})`),
    v('S5.c', '실패면 증설 0', nBad === 1, 'partial', '엘란 분열기가 단계판 판정을 읽는 이음매(S)', '', `instances on failure ${nBad}`),
  ];
};

const handlerGraph = (root: string, id: string, steps: readonly string[], extra = ''): string => {
  const path = join(root, `${id}.yaml`);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(path, `graph_id: ${id}\nversion: 1\nentry_node: ${steps[0]}\nterminal_nodes: [done, failed]\nnodes:\n` +
    steps.map(s => `  - { node_id: ${s}, kind: agent, recipe: 'handler:v5-${s}', max_visits: 1 }`).join('\n') +
    `\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n` +
    steps.map((s, i) => `  - { from: ${s}, on: outcome, map: { done: ${steps[i + 1] ?? 'done'}, failed: failed } }`).join('\n') + `\n${extra}`);
  return path;
};
const deps = (root: string, handlers: Record<string, InProcessHandler>) => ({ root, inProcessHandlers: handlers, runBash: async () => { throw new Error('v5 sim escaped to shell'); } });

const S6 = async (seed: number, root: string): Promise<Verdict[]> => {
  const steps = ['n1', 'n2', 'n3', 'n4'];
  const ran: string[] = [];
  const h = Object.fromEntries(steps.map(s => [`v5-${s}`, ((c) => { ran.push(c.nodeId); return { ok: true, outcome: 'done', result: { costUsd: 0.4 }, evidence: { costUsd: 0.4 } }; }) as InProcessHandler]));
  const state = await runGraph(handlerGraph(root, `v5-budget-${seed}`, steps), { runId: `b-${seed}`, budgetUsd: 1, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  const budgetStop = state.status !== 'done' && ran.length < 4;
  const repeated = apoptosis({ spentUsd: 0.2, budgetUsd: 1, failStreak: 3, maxFailStreak: 3 });
  const over = apoptosis({ spentUsd: 1.2, budgetUsd: 1, failStreak: 0, maxFailStreak: 3 });
  // after apoptosis the elan runs the same cleanse as a normal end (S1 receipt path) — here: a static-lease world so revoke works
  const world = worldFromGuide({ ...SINGLE_PC_GUIDE });
  const r = await runElan(join(root, 'elan'), seed, world, { multiTurn: false, writesCode: false, risky: false });
  return [
    v('S6.a', '예산 초과 → 그래프 러너가 다음 노드 전에 멈춤(USD 예산)', budgetStop, 'partial', 'InProcessHandlerResult 에 costUsd 칸 + 러너 계량(지금은 명령 노드 stdout 만 계량)(S)', '', `status ${state.status} · ran ${ran.length}/4 · measured ${state.usdBudget?.measuredUsd ?? '?'} unmeasured ${state.usdBudget?.unmeasuredNodes?.length ?? '?'}`),
    v('S6.b', '반복 실패·예산 초과 → 스스로 자멸 판정', repeated === 'repeated-failure' && over === 'over-budget', 'proto', '엘란 자멸 규칙(예산·같은 실패 N회) 정책 YAML + 판정기(S)', '', `${repeated} · ${over}`),
    v('S6.c', '자멸도 클린징 영수 잔해 0 · 비밀 0 뒤 휴면', cleanseOk(r.receipt), 'proto', '(S1.f 와 같은 조각)', '', JSON.stringify(r.receipt)),
  ];
};

const VERB_VOCABULARY = (): string[] => readdirSync(join(REPO, 'graphs/units/verbs')).filter(f => f.endsWith('.yaml') && f !== 'recipes.yaml' && f !== 'verbs.yaml').map(f => f.replace(/\.yaml$/u, ''));
const S7 = async (seed: number, root: string): Promise<Verdict[]> => {
  const policy = loadOpsWorkPolicy();
  const header: OpsHeader = { owner: 'OP', purpose: 'v5 elan flow', replaces: [], supervisor: `ELAN-${seed}`, arg: { cap: 2, nodes: {}, frozen: ['land'] } };
  const ch = (c: Partial<ArgChange>): ArgChange => ({ kind: 'param', node: 'fix', by: `ELAN-${seed}`, reason: 'sim', ...c } as ArgChange);
  const p1 = opsArgDecision(header, ch({ kind: 'param', param: { key: 'timeout_ms', value: 60_000 * seed } }), policy);
  const p2 = opsArgDecision(header, ch({ kind: 'bypass-edge', node: 'fix', to: 'retry-fix' }), policy);
  // 대표 20:5x: a node add whose kind is inside the verb vocabulary = L2 apply · outside = L3 (the shipped add-node rule) → proposal
  const vocab = VERB_VOCABULARY();
  const l2Policy = { ...policy, arg: { ...policy.arg, changes: { ...policy.arg.changes, 'add-node': { level: 2, disposition: 'apply' } } } } as OpsWorkPolicy;
  const policyFor = (kind: string) => (nodeAddLevel(kind, vocab) === 2 ? l2Policy : policy);
  const shipped = opsArgDecision(header, ch({ kind: 'add-node', node: 'fix' }), policy, 3);
  const p3 = opsArgDecision(header, ch({ kind: 'add-node', node: 'fix' }), policyFor('verify'), 3);
  // out of the vocabulary: since #42100 the shipped gate itself splits add-node by vocabulary (a recipe the graph does not use = replan
  // · L3 · proposal) and the shipped add-node row is L2 apply — so the L3 claim goes through the product gate with the vocabulary
  const header3 = { ...header, arg: { ...header.arg!, cap: 3 } };
  const p3out = opsArgDecision(header3, ch({ kind: 'add-node', node: 'fix', newNode: { id: `teleport-s${seed}`, kind: 'execute', recipe: `teleport-s${seed}` } }), policy, 3, vocab);
  const p3cap3 = opsArgDecision(header3, ch({ kind: 'replan', node: 'fix' }), policy, 3);
  const inherit = opsArgDecision(header, ch({ kind: 'bypass-edge', node: 'fix', to: 'retry-fix' }), policy, 1);
  const env = parseArgOpenProposal({ apiVersion: 'elanous.dev/arg-proposal/v1', verb: 'replan', rationale: `seed ${seed}: the fix loop needs a new verify node`,
    changes: [{ kind: 'node', node: { node_id: `verify-s${seed}`, kind: 'gate' } }, { kind: 'edge', from: 'fix', to: `verify-s${seed}`, condition: 'ok' }], rollbackWhen: [`verify-s${seed} red twice`] });
  // the receipt path: apply the in-vocabulary node · a bad rewire rolled back by the tick · a manual one-command rollback
  const base: GraphDoc = { nodes: [{ id: 'plan', kind: 'decide' }, { id: 'fix', kind: 'make' }, { id: 'land', kind: 'execute' }], edges: [{ from: 'plan', to: 'fix' }, { from: 'fix', to: 'land' }] };
  const clock = () => new Date(Date.parse('2026-12-02T21:00:00Z') + seed * MIN).toISOString();
  const book = new ArgBook(join(root, 'arg'), `v5-flow-${seed}`, base, `ELAN-${seed}`, clock);
  const h0 = book.head();
  const withVerify: GraphDoc = { nodes: [...base.nodes, { id: `verify-s${seed}`, kind: 'verify' }], edges: [{ from: 'plan', to: 'fix' }, { from: 'fix', to: `verify-s${seed}` }, { from: `verify-s${seed}`, to: 'land' }] };
  const r1 = p3.disposition === 'apply' ? book.apply(`add node verify-s${seed} (verify) between fix and land`, 'fix went red twice without a check', `evidence.ready ev-${seed}`, 'fix', withVerify, `r-${seed}-1`) : null;
  const h1 = book.head();
  const goodTick = effectTick(book, { ok: 6, total: 10 }, { ok: 9, total: 10 }, 0.1, `r-${seed}-2`); // helped → stays
  // the bad rewire: watch skips verify (research node in vocabulary) → success drops → the tick rolls it back
  const bad: GraphDoc = { nodes: [...withVerify.nodes, { id: `scan-s${seed}`, kind: 'research' }], edges: [{ from: 'plan', to: `scan-s${seed}` }, { from: `scan-s${seed}`, to: 'land' }, { from: 'fix', to: `verify-s${seed}` }, { from: `verify-s${seed}`, to: 'land' }] };
  const badApply = book.apply(`add node scan-s${seed} (research) plan → land`, 'shortcut for doc-only jobs', `health.stall fix-${seed}`, 'plan', bad, `r-${seed}-3`);
  const roll = effectTick(book, { ok: 9, total: 10 }, { ok: 3 + (seed % 3), total: 10 }, 0.1, `r-${seed}-4`);
  const autoRows = [badApply, roll].filter((x): x is NonNullable<typeof x> => !!x);
  const shippedRows = readArgLedger(book.ledgerPath);
  // the one-command manual rollback of the first (good) change
  const manual = book.rollback('owner asked: undo verify node', `대표 card r-${seed}`, `r-${seed}-5`);
  return [
    v('S7.a', 'L1 파라미터 변경 = 상한 안이면 스스로', p1.disposition === 'apply', 'now', '', '', JSON.stringify(p1)),
    v('S7.b', 'L2 우회 간선 = 상한 안이면 스스로', p2.disposition === 'apply', 'now', '', '', JSON.stringify(p2)),
    v('S7.c', 'L2 «동사 어휘 안 노드 추가» = 스스로 적용 · 영수(무엇·왜·증거 신호·그래프 해시 전후)(대표 20:5x)', p3.disposition === 'apply' && r1 !== null && receiptComplete(r1) && r1.before === h0 && r1.after === h1 && goodTick === null, 'partial',
      'ops-work.yaml add-node 를 «어휘 안 = L2 apply · 밖 = L3 propose» 로 나눔(분류 = graphs/units/verbs 목록) + 지속 판 원장(판 해시 · 영수 칸 what/why/signal/before/after)(S)', '',
      `shipped add-node = L${policy.arg.changes['add-node'].level} ${policy.arg.changes['add-node'].disposition} (cap2 ${shipped.disposition}) → vocab rule: verify L${nodeAddLevel('verify', vocab)} ${p3.disposition} · receipt ${r1 ? `${r1.before}→${r1.after}` : 'none'} · vocab ${vocab.length}`),
    v('S7.d', 'L3 넘는 변경(어휘 밖 노드) = 그래프 diff 제안 봉투', p3cap3.disposition === 'propose' && p3out.disposition === 'propose' && env !== null && env.changes.length === 2, 'now', '', '', `cap3 replan ${p3cap3.disposition} · out-of-vocab add-node ${p3out.disposition} · envelope ${env ? 'arg-proposal/v1 ok' : 'null'}`),
    v('S7.e', '부모 상한 상속(effectiveCap = min(부모, 선언))', inherit.disposition === 'refuse', 'now', '', '', JSON.stringify(inherit)),
    v('S7.f', '나쁜 재배선 → 감독 틱이 효과 나쁨 판정 → 자동 롤백 → 영수 둘(적용·되돌림 · 해시 원복)', roll !== null && autoRows.length === 2 && autoRows.every(receiptComplete) && roll.after === h1 && book.receipts().length >= 3
      && shippedRows.filter(r => r.phase === 'applied' || r.phase === 'rolled-back').length === 3, 'partial',
      '감독 틱 효과 비교(effect_window_runs 창 성공률 전후) → 지속 판 되돌림(지금 supervise.ts 는 런 국소 변경만 · 효과 없음 = 런 끝에 사라짐)(S)', '',
      `apply ${badApply.before}→${badApply.after} · rollback ${roll ? `${roll.before}→${roll.after} (${roll.why})` : 'none'} · shipped reader rows ${shippedRows.length}`),
    v('S7.g', '롤백 한 명령 = 직전 판 복원(수동)', manual !== null && receiptComplete(manual) && book.head() === h0 && graphHash(book.current()) === h0, 'proto',
      '`eln graph rollback <graphId>` 한 명령(판 원장 직전 판 복원 · 영수 한 줄)(S)', '', `manual ${manual ? `${manual.before}→${manual.after}` : 'none'} · head ${book.head()} = base ${h0}`),
  ];
};

const S8 = async (seed: number, root: string): Promise<Verdict[]> => {
  const policy = loadOpsWorkPolicy();
  const header: OpsHeader = { owner: 'OP', purpose: 'v5', replaces: [], supervisor: 'ELAN', arg: { cap: 1, nodes: {}, frozen: [] } };
  const variantArg = opsArgDecision(header, { kind: 'param', node: 'n', param: { key: 'timeout_ms', value: 1000 * seed }, by: 'ELAN', reason: 'variant' }, policy);
  const inst = spawnDecision({ kind: 'instance', depth: 1, maxDepth: 2, room: 3 });
  const instFull = spawnDecision({ kind: 'instance', depth: 1, maxDepth: 2, room: 0 });
  const variant = spawnDecision({ kind: 'variant', depth: 1, maxDepth: 2, room: 3, argVerdict: variantArg.disposition });
  const draft = lintElan(join(root, 'draft'), []);
  const tmpl = spawnDecision({ kind: 'template', depth: 1, maxDepth: 2, room: 3 });
  const deep = spawnDecision({ kind: 'instance', depth: 2, maxDepth: 2, room: 3 });
  const mode = lintElan(join(root, 'mode'), ['mode: task', 'capsule: { ladder: [subagent, hand-tab], secrets: [gh-token] }']);
  const modeKnown = mode.ok && mode.warnings.concat(mode.errors).every(w => !/mode|capsule/u.test(w)) && JSON.stringify(mode.compiled ?? {}).includes('"mode"');
  return [
    v('S8.a', '인스턴스 = 예산·용량 안이면 자동 · 방 없으면 거절', inst === 'auto' && instFull === 'refuse-room', 'proto', '엘란 생성기(인스턴스) — 워커 레지스트리 parent/children 에 깊이 기록(S)', '', `${inst} · ${instFull}`),
    v('S8.b', '변형 = 상한 안 ARG 로 스스로', variant === 'apply', 'partial', '', '', `ARG ${variantArg.disposition} → ${variant}`),
    v('S8.c', '새 템플릿 = 초안(agent.yaml lint 통과)까지 스스로 · 등록은 관문에서 멈춤', draft.ok && tmpl === 'propose', 'partial', '승격 관문 큐(조직 = eln OP · 권한·예산 = 대표) 카드(S)', '', `draft lint ${draft.ok} · ${tmpl}`),
    v('S8.d', '깊이 제한', deep === 'refuse-depth', 'proto', '깊이 상한 정책 키(S)', '', deep),
    v('S8.e', 'agent.yaml mode: resident|task · capsule 정책 필드', modeKnown, 'missing', 'agent.yaml 스키마에 mode·capsule·secrets 필드(lint+compile)(M)', '모르는 키를 lint 가 조용히 통과시킴(오타·미구현 필드가 경고 0)',
      `lint ok ${mode.ok} · warnings ${JSON.stringify(mode.warnings.filter(w => /mode|capsule/u.test(w)))} · errors ${JSON.stringify(mode.errors)} · compiled has mode ${JSON.stringify(mode.compiled ?? {}).includes('"mode"')}`),
  ];
};

const VERBS = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const;
/** The operational backing of one verb unit: the first non-terminal node's recipe and whether something runs it without a test registry. */
function verbBacking(verb: string): { recipe: string; backed: boolean; how: string } {
  const doc = parse(readFileSync(join(REPO, 'graphs/units/verbs', `${verb}.yaml`), 'utf8')) as { nodes: Array<{ node_id: string; recipe?: string; kind: string }> };
  const node = doc.nodes.find(n => n.recipe && n.recipe !== 'none')!;
  const recipe = String(node.recipe);
  if (recipe.startsWith('handler:')) { const name = recipe.slice(8); return { recipe, backed: Object.hasOwn(defaultProductionInProcessHandlers(), name), how: 'in-process 기본 등록' }; }
  if (recipe.startsWith('cmd:')) {
    const recipes = parse(readFileSync(join(REPO, 'graphs/units/verbs/recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
    const cmd = recipes[recipe.slice(4)]?.command ?? '';
    const script = /scripts\/[^"' ]+\.ts/u.exec(cmd)?.[0];
    return { recipe, backed: !!script && existsSync(join(REPO, script)), how: script ?? 'no recipe' };
  }
  return { recipe, backed: false, how: 'LLM 프롬프트만(능력 공급자 없음)' };
}

const S9 = async (seed: number, root: string): Promise<Verdict[]> => {
  const calls: string[] = [];
  const h = Object.fromEntries(VERBS.map(vb => [`v5-${vb}`, ((c) => { calls.push(c.nodeId); return { ok: true, outcome: 'done', result: { verb: vb, seed } }; }) as InProcessHandler]));
  const state = await runGraph(handlerGraph(root, `v5-verbs-${seed}`, VERBS), { runId: `v-${seed}`, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  const rows: Verdict[] = VERBS.map((vb, i) => {
    const b = verbBacking(vb);
    const id = `S9.${'abcdefg'[i]}`;
    return v(id, `동사 ${vb} — 운영 처리기`, b.backed, b.backed ? 'now' : 'partial', b.backed ? '' : `${vb} 운영 처리기(능력 공급자 · 지금은 ${b.recipe})(M)`, '', `${b.recipe} · ${b.how}`);
  });
  rows.push(v('S9.h', '동사 7 을 한 워크플로로(그래프 러너 · 가짜 능력 공급자)', state.status === 'done' && calls.join(',') === VERBS.join(','), 'now', '', '', `status ${state.status} · ${calls.join('→')}`));
  return rows;
};

const S10 = async (seed: number, root: string): Promise<Verdict[]> => {
  const now = Date.parse('2026-12-02T15:00:00Z') + seed * MIN;
  // ① instances N: sizing → N registry rows (one per shard) · then all done → 0 rows (idle 0)
  const q = queueOf(6 + seed, now);
  const n = desiredCapsuleCount({ policy: SCALE, queue: q, activeCount: 0, totalHostSlots: 6, nowMs: now });
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  const ids = q.slice(0, n).map(it => leaseWorkerIdFor('elan', shardKeyFor('cell+head', it)));
  for (const id of ids) registry.registerWorker({ id, kind: 'inline-agent', owner: 'elan' });
  const peak = registry.listWorkers().length;
  for (const id of ids) registry.deleteWorker(id);
  const idle = registry.listWorkers().length;
  registry.close();
  // ② graph branches + join (the release fan-out form)
  const ran: string[] = [];
  const path = join(root, `v5-fan-${seed}.yaml`);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(path, [
    `graph_id: v5-fan-${seed}`, 'version: 1', 'entry_node: plan', 'terminal_nodes: [done, failed]', 'nodes:',
    "  - { node_id: plan, kind: agent, recipe: 'handler:v5-n', max_visits: 1 }",
    ...['a', 'b', 'c'].map(x => `  - { node_id: ${x}, kind: agent, recipe: 'handler:v5-n', max_visits: 1 }`),
    '  - { node_id: join, kind: gate, recipe: none, max_visits: 1, needs: [a, b, c] }',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:',
    '  - from: plan', '    on: outcome', '    branches:', '      done: [a, b, c]', '    map: { failed: failed }', '    join: join',
    '  - { from: join, on: outcome, map: { ok: done, fail: failed, error: failed } }', '',
  ].join('\n'));
  const fan = await runGraph(path, { runId: `f-${seed}`, deps: deps(root, { 'v5-n': (c) => { ran.push(c.nodeId); return { ok: true, outcome: 'done' }; } }) } as Parameters<typeof runGraph>[1]);
  // ③ remote capsule: the scale-out lease key is the work's shard (cell+head) — a cell job without a PR head still needs a key
  const remoteKey = shardKeyFor('cell+head', { id: 'job-1', cell: 'HQ-MOVER', head: '' });
  // cost KPI: GB·h per job by the capsule picked · a dormant elan = 0
  const fed = worldFromGuide(federationGuide(liveMap()));
  const light = pickCapsule({ multiTurn: false, writesCode: false, risky: false }, fed)!; const heavy = pickCapsule({ multiTurn: true, writesCode: true, risky: true }, fed)!;
  const kpi = { light: gbHours(light.memMb, 10), heavy: gbHours(heavy.memMb, 30), idle: 0 };
  return [
    v('S10.a', '① 인스턴스 수평 N(휴면 풀 → N 깨움 → 끝나면 유휴 0)', n > 1 && peak === n && idle === 0, 'now', '', '', `sizing ${n} · peak rows ${peak} · idle ${idle}`),
    v('S10.b', '② 인스턴스 안 병렬 그래프 + join', fan.status === 'done' && ['a', 'b', 'c'].every(x => ran.includes(x)), 'now', '', '', `status ${fan.status} · ran ${ran.join(',')}`),
    v('S10.c', '③ 노드를 원격 캡슐로(loop-scale-out 임대 키)', remoteKey.length > 0, 'partial', 'ScaleWorkKind 에 엘란 일 종류 + PR 없는 일의 shard 키(S)', 'shard 키 = cell+head/PR 중심 · ScaleWorkKind = 판정·E4·보안 리뷰', `key ${JSON.stringify(remoteKey)}`),
    v('S10.d', '비용 KPI = 작업당 GB·시간 · 유휴 0', kpi.light === 0 && kpi.heavy === 1 && kpi.idle === 0, 'proto', '작업당 GB·h 원장 줄(캡슐 실측 RSS × 시간)(S)', '', JSON.stringify(kpi)),
  ];
};

const S11 = async (seed: number, root: string): Promise<Verdict[]> => {
  const work = { multiTurn: true, writesCode: true, risky: seed % 2 === 1 };
  const fed = await runElan(join(root, 'fed'), seed, worldFromGuide(federationGuide(liveMap())), work);
  const pc = await runElan(join(root, 'pc'), seed, worldFromGuide(SINGLE_PC_GUIDE), work);
  const none = await runElan(join(root, 'none'), seed, worldFromGuide(null), { multiTurn: false, writesCode: false, risky: false });
  const fedCapsule = work.risky ? 'ta-pod' : 'child-harness';
  const pcCapsule = work.risky ? null : 'child-harness'; // no Pod on a PC: a risky job is NOT silently downgraded
  const pcOwners = pc.board.map(b => b.to);
  return [
    v('S11.a', '같은 엘란 코드 · 연방형 세계 모델', fed.capsule === fedCapsule && fed.board.find(b => b.signal === 'need-resource')!.to === 'GUARDIAN' && fed.secretInjected, 'proto', '(S3.a 와 같은 조각)', '',
      `capsule ${fed.capsule} · ${fed.board.map(b => `${b.signal}→${b.to}`).join(' ')}`),
    v('S11.b', '같은 엘란 코드 · 단일 PC 세계 모델(Pod 없음 · 위험 일은 멈춰 묻기)', pc.capsule === pcCapsule && pcOwners.every(o => o === 'ELN') && pc.secretInjected && cleanseOk(pc.receipt), 'proto', '단일 PC 안내 응답(설치본 eln 이 넥서스 역할)(S)', '',
      `capsule ${pc.capsule} · owners ${[...new Set(pcOwners)]} · receipt ok ${cleanseOk(pc.receipt)}`),
    v('S11.c', '세계 안내 없음 → 최소 세계 축소 동작(서브에이전트만 · 신호는 자기 처리 · 비밀 주입 0)', none.world.minimal && none.capsule === 'subagent' && none.board.every(b => b.to === 'SELF') && !none.secretInjected && cleanseOk(none.receipt), 'proto', '', '',
      `minimal ${none.world.minimal} · capsule ${none.capsule} · secret ${none.secretInjected}`),
  ];
};


// ── S12–S16 (대표 23:3x 질문: 멀티 서피스 · 군체 · 융합 · 원격 연합 · map-reduce) ───────────────────────────────────────────
const S12 = async (seed: number, root: string): Promise<Verdict[]> => {
  // one elan run waits on one approval card; two surfaces (desktop · telegram stand-ins) read the SAME run state and both try to answer
  writeFileSync(join(root, 'recipes.yaml'), 'pause:\n  approval: Ship the elan result?\n');
  const path = join(root, `v5-card-${seed}.yaml`);
  writeFileSync(path, [`graph_id: v5-card-${seed}`, 'version: 1', 'entry_node: work', 'terminal_nodes: [done, failed]', 'nodes:',
    "  - { node_id: work, kind: agent, recipe: 'handler:v5-n', max_visits: 1 }",
    "  - { node_id: ask, kind: hitl, recipe: 'approval:pause', max_visits: 1 }",
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', '  - { from: work, on: outcome, map: { done: ask, failed: failed } }', '  - { from: ask, on: outcome, map: { approved: done, rejected: failed } }', ''].join('\n'));
  const h = { 'v5-n': (() => ({ ok: true, outcome: 'done' })) as InProcessHandler };
  const first = await runGraph(path, { runId: `c-${seed}`, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  const desktopView = readGraphRun(`v5-card-${seed}`, `c-${seed}`, root);
  const telegramView = readGraphRun(`v5-card-${seed}`, `c-${seed}`, root);
  const sameView = desktopView.status === 'awaiting-approval' && telegramView.status === desktopView.status && telegramView.pending?.nodeId === desktopView.pending?.nodeId;
  decideGraphApproval(`v5-card-${seed}`, `c-${seed}`, 'approved', 'surface:desktop', root);
  let second = 'accepted';
  try { decideGraphApproval(`v5-card-${seed}`, `c-${seed}`, 'rejected', 'surface:telegram', root); } catch (e) { second = e instanceof Error ? e.message : String(e); }
  const resumed = await runGraph(path, { resumeRunId: `c-${seed}`, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  return [
    v('S12.a', '같은 엘란을 두 표면에서 관측(같은 런 상태 한 원본)', first.status === 'awaiting-approval' && sameView, 'now', '', '', `status ${desktopView.status} · pending ${desktopView.pending?.nodeId}`),
    v('S12.b', '승인 카드 = 한 번만 응답(두 번째 표면은 거절)', /not awaiting an undecided approval/u.test(second) && resumed.status === 'done', 'now', '', '', `second: ${second.slice(0, 70)} · resumed ${resumed.status}`),
    v('S12.c', '어느 표면에서든 지시(steer) → 같은 엘란', WORKER_OPERATIONS.includes('steer') && (WORKER_KINDS as readonly string[]).some(k => /task|elan/u.test(k)), 'partial', '엘란 지시 문 = 워커 계약 send/steer 를 표면 무관 한 길로(eln mission reply 와 합침)(M)', '표면마다 입구가 다름(els 탭 · 텔레그램 방 · 데스크톱)',
      `operations ${WORKER_OPERATIONS.join(',')} · kinds ${WORKER_KINDS.join(',')}`),
  ];
};

const S13 = async (seed: number, root: string): Promise<Verdict[]> => {
  // colony: one big job → three elans bound by board signals (parent row + 3 children) → join → dispersed (rows 0, memory kept)
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  const parts = ['a', 'b', 'c'].map(x => `colony-${seed}:${x}`);
  registry.registerWorker({ id: `colony-${seed}`, kind: 'inline-agent', owner: 'elan-lead', children: parts, goal: 'big job' });
  for (const id of parts) registry.registerWorker({ id, kind: 'inline-agent', owner: id, parent: `colony-${seed}`, siblings: parts.filter(p => p !== id) });
  const bound = registry.listWorkers().filter(w => w.parent === `colony-${seed}`).length;
  const world = worldFromGuide(federationGuide(liveMap()));
  const signals = parts.map(id => signalRow(world, id, 'evidence', 'part-done'));
  const joined = signals.length === 3 && signals.every(s => s.to === 'JUDGE-BUTLER');
  for (const id of [...parts, `colony-${seed}`]) registry.deleteWorker(id);
  const left = registry.listWorkers().length;
  registry.close();
  return [
    v('S13.a', '군체: 엘란 셋이 한 일에 묶임(부모·형제 행)', bound === 3, 'partial', '군체 결합 = 레지스트리 parent/siblings 를 엘란 생성기가 채움(S)', '', `children bound ${bound}`),
    v('S13.b', '조각 결과 신호 → 한 주인에게 모임', joined, 'now', '', '', signals.map(s => s.to).join(',')),
    v('S13.c', '끝나면 흩어짐(행 0 · 기억은 템플릿에)', left === 0, 'proto', '해산 규칙(부모 done → 자식 회수) — S1 회수와 같은 길(S)', '', `rows after ${left}`),
  ];
};

const S14 = async (seed: number, root: string): Promise<Verdict[]> => {
  // fusion: two templates' memories + packs → one new template = a proposal stopped at the gate
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 10 };
  const now = new Date(Date.parse('2026-12-02T16:00:00Z') + seed * MIN);
  const memRoot = join(root, 'memory');
  for (const [id, k] of [['tmpl-land-repair', 'stale base → merge main first'], ['tmpl-review-fix', 'review nit → fix in the same head']] as const) {
    const base = emptyFiveLayerSnapshot(now);
    saveFiveLayerMemory(memRoot, id, { ...base, semantic: { ...base.semantic, knowhow: [k] } }, cfg);
  }
  const a = loadFiveLayerMemory(memRoot, 'tmpl-land-repair', cfg, now); const b = loadFiveLayerMemory(memRoot, 'tmpl-review-fix', cfg, now);
  const merged = a.ok && b.ok ? [...new Set([...a.memory.semantic.knowhow, ...b.memory.semantic.knowhow])] : [];
  const draft = lintElan(join(root, 'fused'), []);
  const verdict = spawnDecision({ kind: 'template', depth: 0, maxDepth: 2, room: 1 });
  return [
    v('S14.a', '두 엘란 기억 합치기(템플릿 기억 둘 → 하나)', merged.length === 2, 'partial', '기억 병합기(층별 합집합 · 충돌 교훈은 둘 다 남기고 출처 표기)(S)', '', `merged knowhow ${merged.length}`),
    v('S14.b', '두 팩(agent.yaml) 합친 초안 = lint 통과', draft.ok, 'proto', '팩 병합기(노드·KPI·권한 합집합 · 권한은 작은 쪽)(M)', '', `draft lint ${draft.ok}`),
    v('S14.c', '융합 새 템플릿 = 제안 → 관문에서 멈춤', verdict === 'propose', 'partial', '(S8.c 와 같은 관문 카드)', '', verdict),
  ];
};

const S15 = async (seed: number, root: string): Promise<Verdict[]> => {
  // remote federation: HQ and a remote host each answer their own world guide · signals cross by the guide's roles · secrets never cross
  const hq = worldFromGuide(federationGuide(liveMap()));
  const remote = worldFromGuide({ schema: 'world-guide/1', kind: 'remote-host', roles: { 'pr-ready': 'TRAIN-MANAGER', evidence: 'JUDGE-BUTLER', 'need-resource': 'GUARDIAN', health: 'RUN-DOCTOR' },
    escalation: 'OP', capsules: ['subagent', 'hand-tab', 'child-harness'], hosts: ['remote-1'], secretTarget: 'config-dir', scaleOut: false });
  const crossed = signalRow(remote, `remote-elan-${seed}`, 'pr-ready', `pr-${seed}`);
  const mkDeps = (dir: string, items: string[]): SupplyDeps => ({ configDir: dir, now: () => Date.parse('2026-12-02T16:00:00Z'), who: () => `sim@${dir.slice(-6)}`,
    policy: () => ({ ok: true, policy: { allow: items.map(item => ({ item, targets: ['config-dir', 'ta'] })) } }),
    delegates: { oauthIssue: async () => { throw new Error('none'); }, staticIssue: async (_i, to) => ({ ok: true, leaseId: `static-${to.length}`, expiresAt: Date.now() + MIN }),
      podSupply: async () => ({ leaseId: `pod-${seed}`, expiresAt: Date.now() + MIN }), staticRevoke: async () => true, oauthRevoke: async () => false } });
  const hqDeps = mkDeps(join(root, 'hq-cfg'), ['gh-token', 'hq-deploy-key']);
  const rDeps = mkDeps(join(root, 'remote-cfg'), ['gh-token']);
  const hqGot = await supply({ item: 'hq-deploy-key', to: join(root, 'hq-elan') }, hqDeps);
  const remoteAsk = await supply({ item: 'hq-deploy-key', to: join(root, 'remote-elan') }, rDeps);
  const ledger = (d: SupplyDeps) => { const f = join(d.configDir, 'secret-supply-ledger', 'supply.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  const shared = ledger(rDeps).includes(hqGot.ok ? hqGot.leaseId : '##none##') && hqGot.ok;
  return [
    v('S15.a', '세계 모델이 다른 두 호스트의 엘란이 신호로 조정(원격 → 본부 주인)', crossed.to === 'TRAIN-MANAGER' && !remote.scaleOut && hq.scaleOut, 'proto', '원격 호스트용 세계 안내 응답 + 신호 줄 본부 중계(kingdom-mail-relay 대신 상태판 복제)(M)', '원격 신호 이송은 지금 우편 중계뿐', `remote pr-ready → ${crossed.to}`),
    v('S15.b', '경계 secret 범위 분리 — 원격은 본부 항목을 못 받음', hqGot.ok && !remoteAsk.ok && remoteAsk.reason === 'item-not-allowed', 'now', '', '', `hq ${hqGot.ok} · remote ${remoteAsk.ok ? 'got' : remoteAsk.reason}`),
    v('S15.c', '공유 0 — 원장·임대가 호스트별로 갈림', !shared && ledger(hqDeps) !== ledger(rDeps), 'now', '', '', `remote ledger holds hq lease ${shared}`),
  ];
};

const S16 = async (seed: number, root: string): Promise<Verdict[]> => {
  // map-reduce: the parent splits N pieces inside the COS bound → children run as branches → result envelopes → reduce · only failed pieces retry
  const now = Date.parse('2026-12-02T17:00:00Z') + seed * MIN;
  const pieces = 5 + seed;
  const n = divide({ sizing: desiredCapsuleCount({ policy: SCALE, queue: queueOf(pieces, now), activeCount: 0, totalHostSlots: 12, nowMs: now }), cosDesired: 4, active: 0, stageGrows: true });
  const ids = Array.from({ length: n }, (_, i) => `p${i}`);
  const failOnce = new Set([ids[seed % n]!]);
  const results = new Map<string, number>();
  let attempts = 0;
  const mk = (tag: string, list: readonly string[]) => {
    const path = join(root, `v5-mr-${tag}.yaml`);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(path, [`graph_id: v5-mr-${tag}`, 'version: 1', 'entry_node: split', 'terminal_nodes: [done, failed]', 'nodes:',
      "  - { node_id: split, kind: agent, recipe: 'handler:v5-split', max_visits: 1 }",
      ...list.map(x => `  - { node_id: ${x}, kind: agent, recipe: 'handler:v5-piece', max_visits: 1 }`),
      list.length > 1 ? `  - { node_id: reduce, kind: gate, recipe: none, max_visits: 1, needs: [${list.join(', ')}] }` : '  - { node_id: reduce, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      // one piece left: the fan-out form needs ≥ 2 branches (graph lint) → a straight split → piece → reduce
      ...(list.length > 1
        ? ['  - from: split', '    on: outcome', '    branches:', `      done: [${list.join(', ')}]`, '    map: { failed: failed }', '    join: reduce']
        : [`  - { from: split, on: outcome, map: { done: ${list[0]}, failed: failed } }`, `  - { from: ${list[0]}, on: outcome, map: { done: reduce, failed: failed } }`]),
      '  - { from: reduce, on: outcome, map: { ok: done, fail: failed, error: failed } }', ''].join('\n'));
    return path;
  };
  const h: Record<string, InProcessHandler> = {
    'v5-split': () => ({ ok: true, outcome: 'done' }),
    'v5-piece': (c) => { attempts += 1; if (failOnce.has(c.nodeId)) { failOnce.delete(c.nodeId); return { ok: false, outcome: 'failed', error: 'sim piece fail' }; } results.set(c.nodeId, Number(c.nodeId.slice(1)) + 1); return { ok: true, outcome: 'done', result: { value: Number(c.nodeId.slice(1)) + 1 } }; },
  };
  const r1 = await runGraph(mk(`${seed}-1`, ids), { runId: `mr-${seed}-1`, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  const retry = ids.filter(id => !results.has(id));
  const r2 = retry.length ? await runGraph(mk(`${seed}-2`, retry), { runId: `mr-${seed}-2`, deps: deps(root, h) } as Parameters<typeof runGraph>[1]) : r1;
  const reduced = [...results.values()].reduce((x, y) => x + y, 0);
  const want = (n * (n + 1)) / 2;
  const kpi = gbHours(350, 10) * attempts;
  return [
    v('S16.a', '부모가 N 조각으로 분열(COS 상한 안)', n > 1 && n <= 4, 'partial', '(S5.a 와 같은 조각)', '', `pieces ${pieces} → ${n} children`),
    v('S16.b', '자식 결과 봉투 → reduce(branches + join)', r1.status === 'failed' && r2.status === 'done' && reduced === want, 'now', '', '', `run1 ${r1.status} · run2 ${r2.status} · reduce ${reduced}/${want}`),
    v('S16.c', '실패 조각만 재시도', retry.length === 1 && attempts === n + 1, 'proto', '러너 «실패 갈래만 다시» resume(지금은 새 런으로 실패분만 · 한 조각이면 갈래 ≥2 규칙 때문에 직선 그래프)(S)', '', `retried ${retry.join(',')} · attempts ${attempts}`),
    v('S16.d', '비용 KPI(조각 GB·h 합)', kpi > 0 && Number.isFinite(kpi), 'proto', '(S10.d 와 같은 조각)', '', `GB·h ${Math.round(kpi * 1000) / 1000}`),
  ];
};

const S17 = async (seed: number, root: string): Promise<Verdict[]> => {
  // colony: no assigner — stigmergy board · response thresholds · recruitment · trail reinforcement · nest = COS · food = budget ·
  // the run doctor sweeps dead claims. The same arrivals under a DSP-style push dispatcher for comparison. Claims = the REAL
  // worker-registry owner lock (a second claimant is refused).
  const run = (tag: string, o: Partial<ColonyParams>): ColonyStats => {
    const registry = new WorkerRegistryStore(join(root, `colony-${tag}.db`));
    const ports = {
      claim: (key: string, owner: string) => { try { registry.registerWorker({ id: `job:${key}`, kind: 'inline-agent', owner }); return true; } catch { return false; } },
      release: (key: string) => { registry.deleteWorker(`job:${key}`); },
    };
    const st = runColony({ seed: seed * 7919, ticks: 360, elans: 10, cosCap: 8, budgetMin: 3000, deathAt: 120, deathShare: 0, mode: 'colony', pushEvery: 10, staleMin: 5, respawnMin: 5, ...o }, ports);
    registry.close();
    return st;
  };
  const col = run('col', {}); const colDead = run('col-dead', { deathShare: 0.3 });
  const push = run('push', { mode: 'push', staleMin: 30, respawnMin: 15 }); const pushDead = run('push-dead', { mode: 'push', staleMin: 30, respawnMin: 15, deathShare: 0.3 });
  // 대표 20:5x: the experience-acceleration assumption at 0 — the colony's work takes the same 8 minutes and fails as often as push
  const col0 = run('col-a0', { accel: false }); const col0Dead = run('col-a0-dead', { accel: false, deathShare: 0.3 });
  const resp = (x: ColonyStats) => Math.round((x.responseSum / Math.max(1, x.responses)) * 10) / 10;
  const idle = (x: ColonyStats) => Math.round((1 - x.busyMin / Math.max(1, x.aliveMin)) * 100) / 100;
  const keep = (dead: ColonyStats, base: ColonyStats) => Math.round((dead.doneAfterDeath / Math.max(1, base.doneAfterDeath)) * 100) / 100;
  const m = `colony done ${col.done} · idle ${idle(col)} · resp ${resp(col)}m · spec ${col.specialization} | push done ${push.done} · idle ${idle(push)} · resp ${resp(push)}m · spec ${push.specialization}`;
  return [
    v('S17.a', '① 흔적 상태판 — 배정자 없이 냄새(시급도×나이) 따라 집음 · 길 냄새 증발', col.done > 0 && col.responses > 0, 'partial', '상태판 일감 행에 냄새(시급도·나이)·증발 칸(지금 eln work next = pull 점유 45분 · 냄새 없음)(M)', 'eln work next 는 칸(cell) 원장 전용 · 일 종류 고정', m),
    v('S17.b', '② 반응 문턱 — 경험이 쌓이면 문턱이 낮아져 특화 창발(push 보다 특화 지수 높음)', col.specialization > push.specialization + 0.05, 'proto', '엘란별 일 종류 문턱 원장(기억 v3.4 절차층에 둠)(S)', '', `spec colony ${col.specialization} vs push ${push.specialization}`),
    v('S17.c', '③ 동원 — 큰 일을 찾은 엘란이 동원 신호 → 다른 엘란 합류(map-reduce 창발)', col.recruited > 0 && col.bigDone > 0, 'proto', '동원 신호 = 상태판 조각 행(S16 map-reduce 와 같은 봉투)(S)', '', `recruit rows ${col.recruited} · big jobs done ${col.bigDone}`),
    v('S17.d', '④ 길 강화 — 성공 경로 흔적 강화 · 실패 증발', col.trailOk > col.trailBad, 'partial', '레시피 원장(recipe-book) 적용 수 → 길 강도 · 감쇠(S)', '', `ok ${col.trailOk} · bad ${col.trailBad}`),
    v('S17.e', '⑤ 둥지 = COS 수 · 먹이 = 수호자 예산 · 시체 치우기 = 런 닥터 · 같은 일 이중 집기 0(레지스트리 잠금)', colDead.swept === colDead.deadHolding && col.budgetLeft >= -8 && colDead.budgetLeft >= -8, 'partial', '런 닥터 «죽은 엘란 점유 회수» 행동 + 수호자 예산 차감 줄(S)', '',
      `dead holding ${colDead.deadHolding} · swept ${colDead.swept} · budget left ${col.budgetLeft}/${colDead.budgetLeft} · lock refusals ${col.claimConflicts}`),
    v('S17.f', '개체 30% 무작위 사망에도 처리량 유지(≥ 85%)', keep(colDead, col) >= 0.85, 'proto', '', '', `colony kept ${keep(colDead, col)} · push kept ${keep(pushDead, push)}`),
    v('S17.g', '주 근거(대표 20:5x) — DSP push 대비 반응 시간 짧고 특화 지수 높음 · 처리량은 참고(경험 가속 가정에 달림)', resp(col) < resp(push) && col.specialization > push.specialization + 0.05, 'proto', '', 'DSP push = 디스패처 10분 틱·FIFO·라운드로빈 · 죽은 손 보충 = 손 풀 15분 창(hand-pool-scale) 흉내', m),
    v('S17.h', '경험 가속 가정 0(작업 8분·실패율 push 와 같음)에서도 반응 시간·특화 지수 우위 유지', resp(col0) < resp(push) && col0.specialization > push.specialization + 0.05, 'proto', '', '(S17.g 와 같음)',
      `accel0 done ${col0.done} · idle ${idle(col0)} · resp ${resp(col0)}m · spec ${col0.specialization} · 30% kept ${keep(col0Dead, col0)} | push done ${push.done} · resp ${resp(push)}m · spec ${push.specialization}`),
  ];
};

const S18 = async (seed: number, root: string): Promise<Verdict[]> => {
  // weight classes: one elan changes class with the job (feather → normal → heavy → feather) · the nucleus carries identity, memory key,
  // pack hash, secret scope and signal subscriptions · organs = REAL worker-registry rows while awake · dormant = organs 0
  const world = worldFromGuide(federationGuide(liveMap()));
  const elan = `elan-w${seed}`;
  const packHash = createHash('sha256').update(ELAN_AGENT_YAML([])).digest('hex').slice(0, 12);
  const nucleus: Nucleus = { id: elan, memoryKey: `tmpl-weight-${seed}`, packHash, secretScope: 'gh-token', signals: ['need-resource', 'pr-ready', 'evidence'] };
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 10 };
  const memRoot = join(root, 'memory');
  const jobs = [{ multiTurn: false, writesCode: false, risky: false }, { multiTurn: true, writesCode: false, risky: false }, { multiTurn: true, writesCode: true, risky: true }, { multiTurn: false, writesCode: false, risky: false }];
  const phases: { cls: WeightClass; organsAwake: number; membrane: boolean; id: string; pack: string; scope: string; owners: string; leased: boolean; organsDormant: number }[] = [];
  for (const [k, job] of jobs.entries()) {
    const body = growBody(nucleus, classFor(job));
    for (const o of body.organs) registry.registerWorker({ id: `${elan}:organ:${o}`, kind: 'inline-agent', owner: elan, goal: `${body.cls} organ ${o}` });
    const organsAwake = registry.listWorkers().filter(w => w.owner === elan).length;
    // the membrane holds its own lease (heavy) · lighter classes ride the parent's membrane (no lease of their own)
    let leased = false;
    if (body.membrane?.lease && world.secretTarget) {
      const sup = await supply({ item: body.nucleus.secretScope, to: `${world.secretTarget}:${elan}` }, simSupplyDeps(join(root, `cfg-${k}`), seed, elan, new Map()));
      leased = sup.ok;
    }
    const owners = body.nucleus.signals.map(sg => signalRow(world, body.nucleus.id, sg, `j${k}`).to).join(',');
    const now = new Date(Date.parse('2026-12-02T21:00:00Z') + (seed * 10 + k) * MIN);
    const loaded = loadFiveLayerMemory(memRoot, body.nucleus.memoryKey, cfg, now);
    const mem = loaded.ok ? loaded.memory : emptyFiveLayerSnapshot(now);
    const lesson = recordLessonAndPromotePolicy(memRoot, body.nucleus.memoryKey, mem.semantic, { pattern: `class-${k}`, summary: `phase ${k} as ${body.cls}`, policyKey: `weight_${k}`, suggestedValue: body.cls }, cfg, now);
    if (lesson.ok) saveFiveLayerMemory(memRoot, body.nucleus.memoryKey, { ...mem, semantic: lesson.semantic }, cfg);
    // dormant: organs go back (rows 0) · the nucleus stays
    for (const o of body.organs) registry.deleteWorker(`${elan}:organ:${o}`);
    phases.push({ cls: body.cls, organsAwake, membrane: body.membrane !== null, id: body.nucleus.id, pack: body.nucleus.packHash, scope: body.nucleus.secretScope, owners, leased,
      organsDormant: registry.listWorkers().filter(w => w.owner === elan).length });
  }
  registry.close();
  const reread = loadFiveLayerMemory(memRoot, nucleus.memoryKey, cfg, new Date(Date.parse('2026-12-02T22:00:00Z')));
  const lessons = reread.ok ? jobs.filter((_, k) => reread.memory.semantic.knowhow.some(x => x.includes(`phase ${k} as`))).length : 0;
  const shape = phases.map(p => `${p.cls}:${p.organsAwake}${p.membrane ? '+m' : ''}`).join(' → ');
  const same = <K extends keyof (typeof phases)[number]>(key: K) => phases.every(p => p[key] === phases[0]![key]);
  return [
    v('S18.a', '체급 = 일 모양이 정함 · 몸이 핵 → 기관 → 막으로 자람(깃털 = 핵 · 보통 = 핵+기관 · 중량 = 핵+기관+막)', shape === 'feather:0 → normal:2 → heavy:3+m → feather:0', 'proto',
      '체급 선언(agent.yaml weight: feather|normal|heavy|auto) + 몸 조립기(캡슐 사다리 위 · 기관 = 레지스트리 행 · 막 = 임대·수용체)(M)', '', shape),
    v('S18.b', '체급이 바뀌어도 정체·기억·팩·비밀 범위·신호 유지', same('id') && same('pack') && same('scope') && same('owners') && lessons === jobs.length && phases[2]!.leased, 'partial',
      '핵 = 정체·기억 키·팩 해시·비밀 범위·구독 신호를 한 레코드로(넥서스 세계 원장 행 · 지금은 흩어짐: 레지스트리·기억·agent.yaml)(S)', '',
      `id ${phases[0]!.id} · pack ${phases[0]!.pack} · scope ${phases[0]!.scope} · owners ${phases[0]!.owners} · lessons ${lessons}/${jobs.length} (memory v3.4) · heavy lease ${phases[2]!.leased}`),
    v('S18.c', '휴면 = 기관 0(레지스트리 행 0)', phases.every(p => p.organsDormant === 0), 'partial', '(S1.a 수명 상태기와 같은 조각 · 막 임대 회수는 S1.f)', '', phases.map(p => `${p.cls} dormant ${p.organsDormant}`).join(' · ')),
  ];
};

const S19 = async (seed: number, root: string): Promise<Verdict[]> => {
  // a pack carries its own graph (pack/graph.yaml) whose node calls a skill · environment A has the skill (SKILL.md) · B does not
  const world = worldFromGuide(federationGuide(liveMap()));
  const elan = `elan-p${seed}`;
  const skill = `release-notes-s${seed}`;
  const pack = join(root, 'pack'); mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'agent.yaml'), ELAN_AGENT_YAML([]));
  writeFileSync(join(pack, 'recipes.yaml'), '{}\n');
  const gid = `v5-pack-${seed}`;
  const graphPath = join(pack, 'graph.yaml');
  writeFileSync(graphPath, [`graph_id: ${gid}`, 'version: 1', 'entry_node: plan', 'terminal_nodes: [done, failed]', 'nodes:',
    "  - { node_id: plan, kind: agent, recipe: 'handler:v5-plan', max_visits: 1 }",
    `  - { node_id: notes, kind: agent, recipe: 'handler:skill-${skill}', max_visits: 1 }`,
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:', '  - { from: plan, on: outcome, map: { done: notes, failed: failed } }', '  - { from: notes, on: outcome, map: { done: done, failed: failed } }', ''].join('\n'));
  const graphText = readFileSync(graphPath, 'utf8');
  // the environments' skill shelves (the REAL SKILL.md reader decides what is installed)
  const shelfA = join(root, 'env-a', 'skills'); mkdirSync(join(shelfA, skill), { recursive: true });
  writeFileSync(join(shelfA, skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: sim skill\n---\nWrite release notes.\n`);
  const shelfB = join(root, 'env-b', 'skills'); mkdirSync(shelfB, { recursive: true });
  const installedIn = (shelf: string) => [...new Set([...graphText.matchAll(/handler:skill-([a-z0-9-]+)/gu)].map(m => m[1]!))].filter(n => parseSkillMd(n, shelf) !== null);
  const ran: string[] = [];
  const driver = (installed: string[]): Record<string, InProcessHandler> => ({
    'v5-plan': ((c) => { ran.push(c.nodeId); return { ok: true, outcome: 'done' }; }) as InProcessHandler,
    ...Object.fromEntries(installed.map(n => [`skill-${n}`, ((c) => { ran.push(`${c.nodeId}:${n}`); return { ok: true, outcome: 'done' }; }) as InProcessHandler])),
  });
  const instA = installedIn(shelfA);
  const preA = skillPreflight(elan, graphText, instA, world);
  const stateA = preA === null ? await runGraph(graphPath, { runId: `pa-${seed}`, deps: deps(root, driver(instA)) } as Parameters<typeof runGraph>[1]) : null;
  const ranA = [...ran]; ran.length = 0;
  const instB = installedIn(shelfB);
  const preB = skillPreflight(elan, graphText, instB, world);
  const stateB = preB === null ? await runGraph(graphPath, { runId: `pb-${seed}`, deps: deps(root, driver(instB)) } as Parameters<typeof runGraph>[1]) : null;
  const want = receptorOwner(world, 'need-resource');
  return [
    v('S19.a', '팩 안에 자기 그래프 — 팩 폴더 graph.yaml 을 그래프 러너가 그대로 돈다', stateA?.status === 'done' && ranA[0] === 'plan', 'partial',
      '팩 형식에 graph.yaml 자리 + 팩 lint(그래프 플러그인 allow.skills 와 같은 선언)(S)', '', `status ${stateA?.status ?? 'not-run'} · ran ${ranA.join(',')}`),
    v('S19.b', '스킬 호출 노드 = 환경 스킬 목록(SKILL.md)에서 찾아 실행', instA.length === 1 && ranA.includes(`notes:${skill}`), 'partial',
      '그래프 노드 레시피 skill:<name> → 스킬 실행 처리기(지금 러너엔 skill 레시피 없음 · sim 은 처리기 이름으로 흉내)(M)', '', `installed A ${instA.join(',') || '-'} · ran ${ranA.join(',')}`),
    v('S19.c', '스킬 없는 환경 = 실행 전 멈춤 + 설치 제안 봉투(받는 이 = 세계 안내의 자원 주인) · 실행 0', preB !== null && stateB === null && ran.length === 0 && preB.missing[0] === skill && preB.to === want.to && want.to !== 'SELF', 'proto',
      '스킬 사전 점검 + 설치 제안 봉투 → 신호 need.resource(S)', '', `proposal ${preB ? `${preB.missing.join(',')} → ${preB.to}` : 'none'} · ran ${ran.length}`),
  ];
};


// ── pilots (대표 «그것도(파일럿 셋) 시뮬레이션 해보면 되겠네요») ───────────────────────────────────────────────────────────
// Baselines (assumptions, literal): a hand tab is resident 350 MB for the whole window · a TA run holds a 2048 MB Pod 20 min per
// job · the elan holds its capsule only while a node runs.
const HAND_TAB_MB = 350; const TA_MB = 2048; const TA_MIN_PER_JOB = 20; const HAND_SHIFT_MIN = 480; // not-policy: sim baselines
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const approvalLoop = async (path: string, gid: string, runId: string, root: string, h: Record<string, InProcessHandler>) => {
  let st = await runGraph(path, { runId, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  let cards = 0;
  while (st.status === 'awaiting-approval' && cards < 20) {
    decideGraphApproval(gid, runId, 'approved', 'crown:synthetic', root); cards += 1;
    st = await runGraph(path, { resumeRunId: runId, deps: deps(root, h) } as Parameters<typeof runGraph>[1]);
  }
  return { st, cards };
};

const P1 = async (seed: number, root: string): Promise<Verdict[]> => {
  // land-repair elan: a synthetic refused-PR bundle (every class ≥ 1) · wake → world guide (owner · lane) → classify with the REAL
  // land-steward + ta-land tables → normal class (terminal ⊕ isolated cell) → repair → ready → receipt ⊕ revert line → dormant
  const world = worldFromGuide(federationGuide(liveMap()));
  const steward = parse(readFileSync(join(REPO, 'graphs/loop-agents/land-steward/policies.yaml'), 'utf8')) as Record<string, unknown>;
  const landRules = (steward.land ?? steward) as Record<string, unknown>;
  const findList = (o: unknown, key: string): string[] => { if (!o || typeof o !== 'object') return []; const r = o as Record<string, unknown>; if (Array.isArray(r[key])) return r[key] as string[]; for (const v2 of Object.values(r)) { const f = findList(v2, key); if (f.length) return f; } return []; };
  const skip = findList(landRules, 'skip'); const action = findList(landRules, 'action_required_classes');
  const pack = parseTaLandPack(parse(readFileSync(join(REPO, 'graphs/policies/ta-land.yaml'), 'utf8')));
  const classes = ['merge-conflict', 'main-moved-overlap', 'stale-head', 'pregate-red', 'ratchet-preflight'];
  const prs = classes.flatMap((c, k) => Array.from({ length: 1 + ((seed + k) % 2) }, (_, j) => ({ pr: 50_000 + seed * 100 + k * 10 + j, cls: c })));
  const registry = new WorkerRegistryStore(join(root, 'registry.db'));
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 10 };
  const memRoot = join(root, 'memory'); const memKey = `tmpl-land-repair-p${seed}`;
  const owner = receptorOwner(world, 'pr-ready'); const lane = SIGNAL_DOMAINS['pr-ready'];
  const body = growBody({ id: `elan-l${seed}`, memoryKey: memKey, packHash: 'p1', secretScope: 'gh-token', signals: ['pr-ready', 'evidence'] }, classFor({ multiTurn: true, writesCode: true, risky: false }));
  const capsule = pickCapsule({ multiTurn: true, writesCode: true, risky: false }, world);
  const rows: { pr: number; cls: string; route: string; steps: number; ready: boolean; receipt: boolean; dup: boolean }[] = [];
  let workMin = 0; let human = 0;
  for (const [n, x] of prs.entries()) {
    // two elans race for the same PR — the REAL owner lock lets exactly one in
    const key = `pr:${x.pr}`;
    let wins = 0;
    for (const who of [`elan-l${seed}-a`, `elan-l${seed}-b`]) { try { registry.registerWorker({ id: key, kind: 'inline-agent', owner: who, goal: x.cls }); wins += 1; } catch { /* the lock */ } }
    for (const o of body.organs) registry.registerWorker({ id: `${key}:organ:${o}`, kind: 'inline-agent', owner: `elan-l${seed}`, goal: o });
    const route = skip.includes(x.cls) ? 'wait' : action.includes(x.cls) || prescriptionFor(`land:${x.cls}`, pack) ? 'repair' : 'ask';
    if (route === 'ask') human += 1;
    const now = new Date(Date.parse('2026-12-02T21:00:00Z') + (seed * 100 + n) * MIN);
    const loaded = loadFiveLayerMemory(memRoot, memKey, cfg, now);
    const mem = loaded.ok ? loaded.memory : emptyFiveLayerSnapshot(now);
    const known = mem.semantic.knowhow.some(k2 => k2.includes(`class ${x.cls}:`));
    const steps = route === 'wait' ? 1 : known ? 2 : 4; // diagnose · probe · fix · verify — a remembered class skips diagnose and probe
    if (route === 'repair' && !known) {
      const l = recordLessonAndPromotePolicy(memRoot, memKey, mem.semantic, { pattern: x.cls, summary: `class ${x.cls}: fix recipe known`, policyKey: `repair_${x.cls}`, suggestedValue: 'direct-fix' }, cfg, now);
      if (l.ok) saveFiveLayerMemory(memRoot, memKey, { ...mem, semantic: l.semantic }, cfg);
    }
    workMin += steps * 4;
    const receipt = route === 'repair' ? { pr: x.pr, head: `h${x.pr}`, revert: `git revert h${x.pr}`, signal: signalRow(world, body.nucleus.id, 'pr-ready', `pr-${x.pr}`).to } : null;
    rows.push({ pr: x.pr, cls: x.cls, route, steps, ready: route !== 'ask', receipt: route !== 'repair' || (receipt !== null && receipt.signal === owner.to), dup: wins !== 1 });
    for (const o of body.organs) registry.deleteWorker(`${key}:organ:${o}`);
    registry.deleteWorker(key);
  }
  const organsLeft = registry.listWorkers().length; registry.close();
  const firstSteps = (c: string) => rows.filter(r => r.cls === c).map(r => r.steps);
  const repeated = classes.filter(c => firstSteps(c).length > 1 && !skip.includes(c));
  const elanGbh = gbHours(capsule?.memMb ?? 0, workMin); const handGbh = gbHours(HAND_TAB_MB, HAND_SHIFT_MIN); const taGbh = gbHours(TA_MB, TA_MIN_PER_JOB * prs.filter(r => !skip.includes(r.cls)).length);
  return [
    v('P1.a', '착지 수리 — 깨어나 세계 안내로 주인·차선 확인 → 꼴 판별(진짜 land-steward·ta-land 표) → 수리·대기 · 완료', rows.every(r => r.ready) && owner.to !== 'SELF', 'partial',
      '착지 수리 엘란 팩(꼴 → 처방 = land-steward fix 표 · 대기 꼴 = skip 표 재사용)(M)', '', `${prs.length} PRs · routes ${[...new Set(rows.map(r => `${r.cls}=${r.route}`))].join(' ')} · owner ${owner.to} · lane ${lane}`),
    v('P1.b', '같은 PR 이중 집기 0(레지스트리 잠금)', rows.every(r => !r.dup), 'now', '', '', `double claims ${rows.filter(r => r.dup).length}/${rows.length}`),
    v('P1.c', '보통 체급(터미널 + 격리 칸) · 휴면 시 기관 0', body.cls === 'normal' && capsule?.capsule === 'child-harness' && organsLeft === 0, 'partial', '(S18 체급 조각)', '', `class ${body.cls} · capsule ${capsule?.capsule} · organs left ${organsLeft}`),
    v('P1.d', '두 번째 같은 꼴 = 기억으로 단계 줄어듦(4 → 2)', repeated.length > 0 && repeated.every(c => firstSteps(c)[0] === 4 && firstSteps(c).slice(1).every(x => x === 2)), 'partial', '(S2 기억 재사용 조각 · 꼴 키 = 거절 class)', '', repeated.map(c => `${c} ${firstSteps(c).join('→')}`).join(' · ')),
    v('P1.e', '영수(같은 head · 되돌리기 줄 · 받는 이 = 착지 주인) · 사람 개입 0', rows.every(r => r.receipt) && human === 0, 'partial', '', '', `receipts ${rows.filter(r => r.route === 'repair').length} · human ${human}`),
    v('P1.f', 'GB·h — TA 기준선보다 작음 · 손 탭 상주와 나란히', elanGbh < taGbh, 'proto', '(S10.d 비용 KPI 조각)', '기준선 = 손 탭 350MB 8시간 상주 · TA 2048MB 20분/건(가정)',
      `elan ${round3(elanGbh)} GB·h (${workMin} min work) · hand tab ${round3(handGbh)} · TA ${round3(taGbh)}`),
  ];
};

/** The gaps today's HQ move hit by hand (runbook §6b · §8a · the Linux list), as injected events. Literal (rule 11). */
export const MOVE_GAPS: readonly MoveGap[] = [
  { id: 'G01', step: 'service-units', what: 'promote preflight checks launchd plists only', observable: 'pre', fallback: true, decision: false },
  { id: 'G02', step: 'lease-transfer', what: 'mirror refuses a symlinked ledger entry', observable: 'post', fallback: true, decision: false },
  { id: 'G03', step: 'lease-transfer', what: 'state dir as symlink → nexus realpath refusal', observable: 'post', fallback: true, decision: false },
  { id: 'G04', step: 'service-units', what: 'mac-only MCP enabled on the new host', observable: 'pre', fallback: true, decision: false },
  { id: 'G05', step: 'receipt-sync', what: 'mirror lacks review results', observable: 'pre', fallback: true, decision: false },
  { id: 'G06', step: 'receipt-sync', what: 'mirror lacks account auth and codex homes', observable: 'pre', fallback: false, decision: true },
  { id: 'G07', step: 'receipt-sync', what: 'mirror lacks the release record of the current version', observable: 'pre', fallback: true, decision: false },
  { id: 'G08', step: 'service-units', what: 'service units not enabled (gone after a resize)', observable: 'post', fallback: true, decision: false },
  { id: 'G09', step: 'seat-move', what: 'side-server restart kills seat panes (cgroup)', observable: 'none', fallback: false, decision: false },
  { id: 'G10', step: 'rail-catchup', what: 'bare repo fetch keeps origin/main stale → rail installs an old sha', observable: 'post', fallback: true, decision: false },
  { id: 'G11', step: 'seat-move', what: 'seat worktree and local instructions missing on the new host', observable: 'pre', fallback: true, decision: false },
  { id: 'G12', step: 'service-units', what: 'backup key absent (never set)', observable: 'pre', fallback: false, decision: true },
  { id: 'G13', step: 'service-units', what: 'side-server crash loop: a stray process holds the socket', observable: 'post', fallback: true, decision: false },
  { id: 'G14', step: 'service-units', what: 'train helper install excluded by the sync filter', observable: 'post', fallback: false, decision: false },
  { id: 'G15', step: 'receipt-sync', what: 'mail max id differs mirror vs old HQ', observable: 'pre', fallback: true, decision: false },
  { id: 'G16', step: 'receipt-sync', what: 'old-HQ-only mail needs a filtered repost', observable: 'post', fallback: false, decision: false },
  { id: 'G17', step: 'lease-transfer', what: 'standby relay cron line outside the fence', observable: 'pre', fallback: true, decision: false },
  { id: 'G18', step: 'tg-single-poller', what: 'bot token polled twice (409)', observable: 'post', fallback: true, decision: false },
  { id: 'G19', step: 'seat-move', what: 'a hand host cannot resolve the HQ name', observable: 'post', fallback: true, decision: false },
  { id: 'G20', step: 'rail-catchup', what: 'rail edge template missing on the new host', observable: 'pre', fallback: true, decision: false },
  { id: 'G21', step: 'rail-catchup', what: 'pregate host hardcoded', observable: 'pre', fallback: true, decision: false },
  { id: 'G22', step: 'pub-switch', what: 'docs remote host hardcoded', observable: 'pre', fallback: true, decision: false },
  { id: 'G23', step: 'lease-transfer', what: 'old resident agents outside the fence keep writing the old DB', observable: 'none', fallback: false, decision: false },
  { id: 'G24', step: 'pub-switch', what: 'npm token absent on the new host', observable: 'pre', fallback: false, decision: true },
  { id: 'G25', step: 'receipt-sync', what: 'decision signer key must be rotated on the new host', observable: 'pre', fallback: false, decision: true },
  { id: 'G26', step: 'lease-transfer', what: 'codex OAuth refresh owner transfer', observable: 'pre', fallback: false, decision: true },
];
const MOVE_STEPS = ['lease-transfer', 'seat-move', 'service-units', 'tg-single-poller', 'pub-switch', 'receipt-sync', 'rail-catchup'];

const P2 = async (seed: number, root: string): Promise<Verdict[]> => {
  // HQ-mover elan (heavy): the move runbook as a synthetic world · every step behind a crown approval card (synthetic answer) ·
  // injected mid failures (G10 bare refspec · G20 rail template) → L2 bypass with receipts · a bad first fix rolled back by the tick
  const world = worldFromGuide(federationGuide(liveMap()));
  const policy = loadOpsWorkPolicy();
  const header: OpsHeader = { owner: 'OP', purpose: 'hq move', replaces: [], supervisor: `MOVER-${seed}`, arg: { cap: 2, nodes: {}, frozen: ['lease-transfer'] } };
  const body = growBody({ id: `elan-m${seed}`, memoryKey: 'tmpl-hq-mover', packHash: 'p2', secretScope: 'gh-token', signals: ['need-resource', 'proposal'] }, classFor({ multiTurn: true, writesCode: true, risky: true }));
  const capsule = pickCapsule({ multiTurn: true, writesCode: true, risky: true }, world);
  const gid = `v5-move-${seed}`; const gdir = join(root, 'move'); mkdirSync(gdir, { recursive: true });
  writeFileSync(join(gdir, 'recipes.yaml'), 'pause:\n  approval: Approve this move step?\n');
  const path = join(gdir, `${gid}.yaml`);
  const nodes = MOVE_STEPS.flatMap(st => [`  - { node_id: ask-${st}, kind: hitl, recipe: 'approval:pause', max_visits: 1 }`, `  - { node_id: ${st}, kind: agent, recipe: 'handler:mv-${st}', max_visits: 1 }`]);
  const edges = MOVE_STEPS.flatMap((st, k) => [`  - { from: ask-${st}, on: outcome, map: { approved: ${st}, rejected: failed } }`, `  - { from: ${st}, on: outcome, map: { done: ${MOVE_STEPS[k + 1] ? `ask-${MOVE_STEPS[k + 1]}` : 'done'}, failed: failed } }`]);
  writeFileSync(path, [`graph_id: ${gid}`, 'version: 1', `entry_node: ask-${MOVE_STEPS[0]}`, 'terminal_nodes: [done, failed]', 'nodes:', ...nodes,
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:', ...edges, ''].join('\n'));
  const base: GraphDoc = { nodes: MOVE_STEPS.map(st => ({ id: st, kind: 'execute' })), edges: MOVE_STEPS.slice(1).map((st, k) => ({ from: MOVE_STEPS[k]!, to: st })) };
  const book = new ArgBook(join(root, 'arg'), gid, base, `MOVER-${seed}`, () => new Date(Date.parse('2026-12-02T17:17:00Z') + seed * MIN).toISOString());
  const workDir = join(root, 'capsule'); mkdirSync(workDir, { recursive: true });
  let workMin = 0; const l2: string[] = [];
  const injected = new Set(['G10', 'G20']);
  const handlers: Record<string, InProcessHandler> = Object.fromEntries(MOVE_STEPS.map(st => [`mv-${st}`, (() => {
    workMin += 5; writeFileSync(join(workDir, `${st}.log`), 'step');
    for (const g of MOVE_GAPS.filter(x => x.step === st && injected.has(x.id))) {
      const verdict = opsArgDecision(header, { kind: 'bypass-edge', node: st, to: `${st}-fallback`, by: `MOVER-${seed}`, reason: g.what } as ArgChange, policy);
      if (verdict.disposition !== 'apply') return { ok: false, outcome: 'failed' };
      const cur = book.current();
      const add = (id: string): GraphDoc => ({ nodes: [...cur.nodes, { id, kind: 'execute' }], edges: [...cur.edges, { from: st, to: id }] });
      if (g.id === 'G10') {
        // first fix (plain re-fetch) leaves the sha stale → the tick rolls it back · second fix (explicit refspec) holds
        book.apply(`bypass ${st} → refetch`, g.what, `health.stall ${st}`, st, add(`${st}-refetch`), `${gid}-1`);
        effectTick(book, { ok: 1, total: 1 }, { ok: 0, total: 1 }, 0.1, `${gid}-2`);
        book.apply(`bypass ${st} → refetch with explicit refspec`, g.what, `health.stall ${st}`, st, add(`${st}-refspec`), `${gid}-3`);
      } else book.apply(`bypass ${st} → ${st}-fallback`, g.what, `health.stall ${st}`, st, add(`${st}-fallback`), `${gid}-4`);
      l2.push(g.id);
    }
    return { ok: true, outcome: 'done' };
  }) as InProcessHandler]));
  const { st, cards } = await approvalLoop(path, gid, `m-${seed}`, gdir, handlers);
  rmSync(workDir, { recursive: true, force: true });
  const receipts = book.receipts();
  const signer = receptorOwner(world, 'need-resource').to;
  const sig = signReceipts(receipts, signer);
  const tally = MOVE_GAPS.reduce((a, g) => { a[gapOutcome(g)] += 1; return a; }, { 'self-fixed-pre': 0, 'self-fixed-post': 0, 'caught-proposal': 0, crown: 0, missed: 0 } as Record<GapOutcome, number>);
  const auto = tally['self-fixed-pre'] + tally['self-fixed-post'];
  const human = cards + tally.crown + tally['caught-proposal'] + tally.missed;
  const elanGbh = gbHours(capsule?.memMb ?? 0, workMin); const handGbh = gbHours(HAND_TAB_MB, 70);
  return [
    v('P2.a', 'HQ 이사 — 단계마다 대표 승인 카드(합성 응답) · 완료', st.status === 'done' && cards === MOVE_STEPS.length, 'now', '', '', `status ${st.status} · cards ${cards}/${MOVE_STEPS.length}`),
    v('P2.b', '중간 실패 주입(bare fetch refspec · rail 템플릿 누락) → L2 스스로 우회 · 나쁜 첫 수리 자동 롤백 · 영수', l2.length === 2 && receipts.filter(r => r.phase === 'rolled-back').length === 1 && receipts.length === 4 && receipts.every(receiptComplete), 'partial',
      '(S7.c·S7.f 조각 · 우회 노드 = 어휘 안 execute)', '', `L2 ${l2.join(',')} · receipts ${receipts.map(r => r.phase).join(',')}`),
    v('P2.c', '중량 체급 · 잔해 0', body.cls === 'heavy' && capsule?.capsule === 'ta-pod' && !existsSync(workDir), 'partial', '(S18 체급 조각 · 막 임대 회수는 S1.f)', '', `class ${body.cls} · capsule ${capsule?.capsule}`),
    v('P2.d', '수호자 서명(영수 묶음)', signer !== 'SELF' && verifySignature(receipts, sig) && !verifySignature([...receipts, { tampered: true }], sig), 'proto', '영수 묶음 서명 = decisions signer 키로(수호자 몫)(S)', '', `signer ${signer} · digest ${sig.digest}`),
    v('P2.e', `오늘 손으로 걸린 갭 ${MOVE_GAPS.length} 중 자동으로 잡는 수`, auto === 17 && tally.crown === 5 && tally.missed === 2 && tally['caught-proposal'] === 2, 'proto',
      '단계 사전 점검(세계 안내의 플랫폼·호스트 칸) + 어휘 안 우회 노드 목록(M)', '보이지 않는 갭 2(자리 패널 종료 · 울타리 밖 상주 쓰기) = 관측 칸 없음',
      `auto ${auto} (pre ${tally['self-fixed-pre']} · post ${tally['self-fixed-post']}) · proposal ${tally['caught-proposal']} · crown ${tally.crown} · missed ${tally.missed}`),
    v('P2.f', '사람 개입 수 · GB·h — 손 기준선과 나란히', human < MOVE_GAPS.length + 4, 'proto', '', '기준선 = 오늘 손 26 갭 + 대표 확인 4 · 손 탭 350MB 70분',
      `elan human ${human} (cards ${cards} · crown ${tally.crown} · proposals ${tally['caught-proposal']} · missed ${tally.missed}) vs hand ${MOVE_GAPS.length + 4} · elan ${round3(elanGbh)} GB·h (${workMin} min) · hand tab ${round3(handGbh)}`),
  ];
};

const P3 = async (seed: number, root: string): Promise<Verdict[]> => {
  // mission elan on the side-shell workbench: «clone → install check → result file + recording attached → feedback to the eln window»
  // starts feather (one-shot plan) → normal (multi-turn shell) · a missing tool → install proposal · attachments = the REAL store
  const world = worldFromGuide(federationGuide(liveMap()));
  const elan = `elan-x${seed}`;
  const nucleus: Nucleus = { id: elan, memoryKey: 'tmpl-mission', packHash: 'p3', secretScope: 'gh-token', signals: ['need-resource', 'evidence'] };
  const plan = growBody(nucleus, classFor({ multiTurn: false, writesCode: false, risky: false }));
  const work = growBody(nucleus, classFor({ multiTurn: true, writesCode: false, risky: false }));
  const gdir = join(root, 'mission'); mkdirSync(gdir, { recursive: true });
  writeFileSync(join(gdir, 'recipes.yaml'), '{}\n');
  const gid = `v5-mission-${seed}`; const path = join(gdir, `${gid}.yaml`);
  const steps = ['clone', 'install', 'record', 'attach'];
  writeFileSync(path, [`graph_id: ${gid}`, 'version: 1', 'entry_node: clone', 'terminal_nodes: [done, failed]', 'nodes:',
    ...steps.map(st => `  - { node_id: ${st}, kind: agent, recipe: 'handler:tool-${st === 'clone' ? 'git' : st === 'install' ? 'bun' : st === 'record' ? 'recorder' : 'attach'}', max_visits: 1 }`),
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }', 'edges:',
    ...steps.map((st, k) => `  - { from: ${st}, on: outcome, map: { done: ${steps[k + 1] ?? 'done'}, failed: failed } }`), ''].join('\n'));
  const text = readFileSync(path, 'utf8');
  const shell = join(root, 'shell'); mkdirSync(shell, { recursive: true });
  const attDir = join(root, 'attachments');
  const ids: string[] = []; let workMin = 0;
  const h: Record<string, InProcessHandler> = {
    'tool-git': (() => { workMin += 2; mkdirSync(join(shell, 'repo'), { recursive: true }); writeFileSync(join(shell, 'repo', 'package.json'), '{}'); return { ok: true, outcome: 'done' }; }) as InProcessHandler,
    'tool-bun': (() => { workMin += 3; writeFileSync(join(shell, 'result.txt'), `install check ok · seed ${seed}\n`); return { ok: true, outcome: 'done' }; }) as InProcessHandler,
    'tool-recorder': (() => { workMin += 3; writeFileSync(join(shell, 'session.cast'), '{"version":2}\n'); return { ok: true, outcome: 'done' }; }) as InProcessHandler,
    'tool-attach': (async () => {
      workMin += 1;
      const paste = `pasted log line\n`.repeat(40 + seed);
      for (const [name, body2] of [['result.txt', readFileSync(join(shell, 'result.txt'), 'utf8')], ['session.cast', readFileSync(join(shell, 'session.cast'), 'utf8')], ['paste.txt', paste]] as const) {
        const r = await saveAttachmentBlob({ blob: new Blob([body2]), filename: name, baseDir: attDir, now: () => Date.parse('2026-12-02T21:00:00Z') + ids.length * 1000 + seed });
        if (r.ok) ids.push(r.entry.id);
      }
      return { ok: ids.length === 3, outcome: ids.length === 3 ? 'done' : 'failed' };
    }) as InProcessHandler,
  };
  const full = ['git', 'bun', 'recorder', 'attach'];
  const preA = skillPreflight(elan, text, full, world, 'tool');
  const st = preA === null ? await runGraph(path, { runId: `x-${seed}`, deps: deps(gdir, h) } as Parameters<typeof runGraph>[1]) : null;
  const preB = skillPreflight(elan, text, full.filter(t => t !== 'recorder'), world, 'tool');
  const resolved = ids.filter(id => resolveAttachmentPath(id, attDir) !== null).length;
  // feedback to the eln window = an evidence row to the parent with the attachment ids
  const feedback = { to: '@parent', attachments: ids, row: signalRow(world, elan, 'evidence', `mission-${seed}`) };
  rmSync(shell, { recursive: true, force: true });
  const elanGbh = gbHours(pickCapsule({ multiTurn: true, writesCode: false, risky: false }, world)?.memMb ?? 0, workMin); const taGbh = gbHours(TA_MB, TA_MIN_PER_JOB); const handGbh = gbHours(HAND_TAB_MB, HAND_SHIFT_MIN);
  return [
    v('P3.a', '깃털 → 보통 승급(계획 한 번 → 셸 여러 턴) · 핵 유지', plan.cls === 'feather' && work.cls === 'normal' && plan.nucleus === work.nucleus, 'proto', '(S18 체급 조각)', '', `${plan.cls} → ${work.cls}`),
    v('P3.b', '오른쪽 셸 미션 완료(clone → 설치 점검 → 녹화 → 첨부) · 잔해 0', st?.status === 'done' && !existsSync(shell), 'proto', 'els 오른쪽 셸 = 미션 작업대 처리기(tool-* 노드 → 셸 실행 · 녹화)(M)', '', `status ${st?.status ?? 'not-run'} · work ${workMin} min`),
    v('P3.c', '첨부 = 멀티 파일 + paste(진짜 첨부 저장소) · id 로 되찾음', ids.length === 3 && resolved === 3, 'now', '', '', `attachments ${ids.length} · resolved ${resolved}`),
    v('P3.d', 'eln 창 되먹임(증거 행 + 첨부 id) · 사람 개입 0', feedback.attachments.length === 3 && feedback.row.to !== 'SELF', 'partial', '미션 결과 봉투 → 부모 창(eln mission reply 와 같은 길)(S)', '', `row to ${feedback.row.to} · attachments ${feedback.attachments.length}`),
    v('P3.e', '도구 없음 → 설치 제안으로 멈춤 · GB·h 기준선과 나란히', preB !== null && preB.missing.join() === 'recorder' && elanGbh < taGbh, 'proto', '(S19.c 조각 · 스킬과 같은 봉투)', '기준선 = TA 2048MB 20분/건 · 손 탭 350MB 8시간 상주(가정)',
      `proposal ${preB ? `${preB.missing.join(',')} → ${preB.to}` : 'none'} · elan ${round3(elanGbh)} GB·h · TA ${round3(taGbh)} · hand tab ${round3(handGbh)}`),
  ];
};

const BODIES: Record<string, (seed: number, root: string) => Promise<Verdict[]>> = { S1, S2, S3, S4, S5, S6, S7, S8, S9, S10, S11, S12, S13, S14, S15, S16, S17, S18, S19, P1, P2, P3 };
const TITLES: Record<string, string> = {
  S1: 'life: dormant → wake (scoped secret · value 0) → cheapest capsule → done-when → cleanse → lesson → dormant',
  S2: 'warm reuse: lessons cut steps and failures · another domain is out of memory range',
  S3: 'receptors via the world guide: guide → normalized world → owner · org change follows · ownerless → OP first-class 1',
  S4: 'coordination: same work → registry owner lock · same resource → guardian arbitration',
  S5: 'division · homeostasis: flood → instances inside COS desired · saturation grows, failure does not',
  S6: 'apoptosis: USD budget stop · repeated failure · cleanse then sleep',
  S7: 'ARG: L1/L2 (in-vocabulary node add) self with receipts · bad rewire auto-rollback · one-command rollback · L3 → proposal',
  S8: 'self-generation: instance auto · variant via ARG · template stops at the gate · depth · agent.yaml mode',
  S9: 'verbs 7 in one workflow · per-verb operational handler',
  S10: 'scale-out three ways · GB·h per job · idle 0',
  S11: 'one elan code on two world models · no guide → minimal world',
  S12: 'multi-surface: two surfaces observe one elan · one approval card answered once',
  S13: 'colony: three elans bound by signals for one big job · disperse after',
  S14: 'fusion: two templates merged = a proposal stopped at the gate',
  S15: 'remote federation: two world models coordinate by signals · secret scopes never shared',
  S16: 'map-reduce: split inside the COS bound · result envelopes → reduce · retry failed pieces only · cost',
  S17: 'colony: stigmergy · response thresholds · recruitment · trails · nest/food/undertaker · 30% death · vs push (response · specialization · accel 0)',
  S18: 'weight classes: feather → normal → heavy → feather · nucleus/organs/membrane · identity·memory·pack·secret·signals kept · dormant organs 0',
  S19: 'pack graph + skill call · no skill in the environment → stop with an install proposal',
  P1: 'pilot · land-repair elan: refused-PR bundle → classify → normal-class repair → ready · memory cuts steps · no double claim',
  P2: 'pilot · HQ-mover elan: move runbook with crown cards · injected failures → L2 bypass/rollback · guardian signature · gaps auto-caught',
  P3: 'pilot · mission elan on the side-shell workbench: feather → normal · attachments · install proposal for a missing tool',
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.keys(BODIES).map(id => ({
  id: `ELAN-V5-${id}`, title: TITLES[id]!, run: (ctx: SimWorldScenarioContext) => scene(ctx, id, BODIES[id]!),
}));
export { minimalWorld, receptorOwner };
