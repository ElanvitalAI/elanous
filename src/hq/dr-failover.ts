// DR-FAILOVER-ARG (P0 · 주인 GUARDIAN · 대표 12-13 22:5x) — 무인 비상 이전 그래프(graphs/hq/dr-failover.yaml)의 몸.
// «만약 본부가 실제로 멈춘다면 어떻게든 클라우드 본부가 살아남아야 한다 · 그래프 러너가 ARG 로 감독에 의해 트리아지·힐링»
//
// 이 파일이 갖는 것:
//   1. 힐링 정책 리더(graphs/policies/hq-dr-failover-heal.yaml · fail-closed · Claude 두뇌 거절)
//   2. 감독(ARG) 두 노드의 몸 — sv-triage(결정적 표 먼저 · 모를 때만 두뇌 사슬 codex → openrouter · 둘 다 없으면 결정적 폴백)
//      sv-heal(허용 레시피 집행 → 다음 자리) · human(비상 봇 → outbox) · autopsy(갭 환류)
//   3. 단계 노드 래퍼 — 판단 없음. 포트(DrFailoverPorts)를 부르고 영수 한 줄 · 실패면 감독에게 넘긴다.
//   4. 런 상태(되돌아와도 이어지는 파일) · ARG 원장(arg-ledger.jsonl · graphRevision) · 영수(receipts.jsonl)
// 포트 = 시뮬(dr-failover-sim.ts) · 실전 명령(commandDrFailoverPorts · CFG 의 명령표 · 기본 dry-run).
// ⛔ 그림자 모드 없음 · 호스트/경로 리터럴 없음 · 실전 포트 없이 apply 거절(대표 드릴 승인 뒤 DR-FAILOVER-LIVE-DRILL).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

// ── 1. 정책 ─────────────────────────────────────────────────────────────────────────────────────────────

export const DR_FAILURE_CLASSES = ['env', 'credential', 'path', 'service', 'brain', 'network', 'data'] as const;
export type DrFailureClass = typeof DR_FAILURE_CLASSES[number];
export const DR_HEAL_ACTIONS = ['retry', 'substitute', 'bypass', 'ledger-fix', 'service-restart', 'rewind', 'stand-down'] as const;
export type DrHealAction = typeof DR_HEAL_ACTIONS[number];

export interface DrHealRecipe {
  readonly id: string;
  readonly action: DrHealAction;
  readonly port?: string;
  readonly door?: string;
  readonly then?: 'retry' | 'continue';
  readonly to?: string;
  readonly backoffSec?: readonly number[];
  /** Equal failures before the crown card for this recipe (default policy.sameFailureHumanAfter) — a TTL wait needs more. */
  readonly humanAfter?: number;
  readonly note?: string;
}
export interface DrSignature { readonly id: string; readonly cls: DrFailureClass; readonly recipe: string; readonly match: RegExp; readonly nodes?: readonly string[] }
export interface DrFailoverHealPolicy {
  readonly sameFailureHumanAfter: number;
  readonly maxHealsPerRun: number;
  readonly retryBackoffSec: readonly number[];
  readonly brain: { readonly chain: readonly string[]; readonly forbidden: readonly string[]; readonly timeoutSec: number };
  readonly frozen: readonly string[];
  readonly checkpoints: readonly string[];
  readonly survival: readonly string[];
  readonly rollback: { readonly door: string; readonly when: readonly ('held' | 'failed')[] } | null;
  /** Door that releases the regular-rail freeze taken by r0-rail-freeze (every end, rollback included). */
  readonly railReleaseDoor: string;
  readonly signatures: readonly DrSignature[];
  readonly recipes: Readonly<Record<string, DrHealRecipe>>;
}

export function resolveDrFailoverGraphPath(): string { return resolve(import.meta.dir, '../../graphs/hq/dr-failover.yaml'); }
export function resolveDrFailoverPolicyPath(): string { return resolve(import.meta.dir, '../../graphs/policies/hq-dr-failover-heal.yaml'); }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`hq-dr-failover-heal: ${at} must be a string list`);
  return v as string[];
};
const posInt = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`hq-dr-failover-heal: ${at} must be a positive integer`);
  return v;
};

/** A brain name is forbidden when it contains any forbidden fragment (case-insensitive) — the loader and the runtime share it. */
export function isForbiddenBrain(name: string, forbidden: readonly string[]): boolean {
  const n = name.toLowerCase();
  return forbidden.some((f) => n.includes(f.toLowerCase()));
}

/** Fail-closed reader: unknown action, missing port/door, a rewind outside the checkpoints, or a Claude brain in the chain is an error. */
export function parseDrFailoverHealPolicy(raw: unknown): DrFailoverHealPolicy {
  if (!isRecord(raw) || raw.version !== 1) throw new Error('hq-dr-failover-heal: version must be 1');
  const p = isRecord(raw.policy) ? raw.policy : {};
  const b = isRecord(raw.brain) ? raw.brain : {};
  const forbidden = strList(b.forbidden ?? [], 'brain.forbidden');
  if (forbidden.length === 0) throw new Error('hq-dr-failover-heal: brain.forbidden must name at least one provider');
  const chain = strList(b.chain ?? [], 'brain.chain');
  for (const name of chain) if (isForbiddenBrain(name, forbidden)) throw new Error(`hq-dr-failover-heal: brain.chain may not contain a forbidden provider (${name})`);
  const checkpoints = strList(raw.checkpoints ?? [], 'checkpoints');
  const recipesRaw = isRecord(raw.recipes) ? raw.recipes : {};
  const recipes: Record<string, DrHealRecipe> = {};
  for (const [id, r] of Object.entries(recipesRaw)) {
    if (!isRecord(r) || !(DR_HEAL_ACTIONS as readonly string[]).includes(String(r.action))) throw new Error(`hq-dr-failover-heal: recipes.${id}.action unknown`);
    const action = r.action as DrHealAction;
    if (action === 'substitute' && typeof r.port !== 'string') throw new Error(`hq-dr-failover-heal: recipes.${id} substitute needs port`);
    if ((action === 'ledger-fix' || action === 'service-restart') && typeof r.door !== 'string') throw new Error(`hq-dr-failover-heal: recipes.${id} ${action} needs door`);
    if (action === 'rewind' && (typeof r.to !== 'string' || !checkpoints.includes(r.to))) throw new Error(`hq-dr-failover-heal: recipes.${id} rewind target must be a checkpoint`);
    if (r.then !== undefined && r.then !== 'retry' && r.then !== 'continue') throw new Error(`hq-dr-failover-heal: recipes.${id}.then must be retry|continue`);
    recipes[id] = {
      id, action,
      ...(typeof r.port === 'string' ? { port: r.port } : {}),
      ...(typeof r.door === 'string' ? { door: r.door } : {}),
      ...(r.then === 'retry' || r.then === 'continue' ? { then: r.then } : {}),
      ...(typeof r.to === 'string' ? { to: r.to } : {}),
      ...(Array.isArray(r.backoff_sec) ? { backoffSec: (r.backoff_sec as unknown[]).map(Number) } : {}),
      ...(r.human_after !== undefined ? { humanAfter: posInt(r.human_after, `recipes.${id}.human_after`) } : {}),
      ...(typeof r.note === 'string' ? { note: r.note } : {}),
    };
  }
  if (!recipes.retry || recipes.retry.action !== 'retry') throw new Error('hq-dr-failover-heal: recipes.retry (action retry) is required — the brain-less fallback');
  if (!Array.isArray(raw.signatures) || raw.signatures.length === 0) throw new Error('hq-dr-failover-heal: signatures must be a non-empty list');
  const signatures: DrSignature[] = raw.signatures.map((s, i) => {
    if (!isRecord(s) || typeof s.id !== 'string' || typeof s.match !== 'string' || typeof s.recipe !== 'string') throw new Error(`hq-dr-failover-heal: signatures[${i}] needs id · match · recipe`);
    if (!(DR_FAILURE_CLASSES as readonly string[]).includes(String(s.class))) throw new Error(`hq-dr-failover-heal: signatures[${i}].class must be one of ${DR_FAILURE_CLASSES.join('|')}`);
    if (!recipes[s.recipe]) throw new Error(`hq-dr-failover-heal: signatures[${i}].recipe ${s.recipe} is not an allowed recipe`);
    return { id: s.id, cls: s.class as DrFailureClass, recipe: s.recipe, match: new RegExp(s.match, 'i'), ...(s.nodes ? { nodes: strList(s.nodes, `signatures[${i}].nodes`) } : {}) };
  });
  if (signatures.at(-1)!.match.source !== '.') throw new Error('hq-dr-failover-heal: the last signature must be the catch-all (match ".")');
  return {
    sameFailureHumanAfter: posInt(p.same_failure_human_after ?? 3, 'policy.same_failure_human_after'),
    maxHealsPerRun: posInt(p.max_heals_per_run ?? 40, 'policy.max_heals_per_run'),
    retryBackoffSec: Array.isArray(p.retry_backoff_sec) ? (p.retry_backoff_sec as unknown[]).map(Number) : [0],
    brain: { chain, forbidden, timeoutSec: posInt(b.timeout_sec ?? 60, 'brain.timeout_sec') },
    frozen: strList(raw.frozen ?? [], 'frozen'),
    checkpoints,
    survival: strList(raw.survival ?? [], 'survival'),
    railReleaseDoor: isRecord(raw.rail) && typeof raw.rail.release_door === 'string' ? raw.rail.release_door : 'rail-release',
    rollback: isRecord(raw.rollback) && typeof raw.rollback.door === 'string'
      ? { door: raw.rollback.door, when: strList(raw.rollback.when ?? [], 'rollback.when').filter((w): w is 'held' | 'failed' => w === 'held' || w === 'failed') } : null,
    signatures,
    recipes,
  };
}

export function loadDrFailoverHealPolicy(path: string = resolveDrFailoverPolicyPath()): DrFailoverHealPolicy {
  return parseDrFailoverHealPolicy(parse(readFileSync(path, 'utf8')));
}

// ── 2. 포트 · 두뇌 ───────────────────────────────────────────────────────────────────────────────────────

export interface DrStepContext { readonly node: string; readonly attempt: number; readonly runId: string; readonly dryRun: boolean }
export interface DrStepResult { readonly ok: boolean; readonly measurement: string; readonly outcome?: string; readonly facts?: Readonly<Record<string, string | number | boolean>> }
export interface DrCard { readonly kind: 'dr-failover-stuck'; readonly runId: string; readonly node: string; readonly signature: string; readonly strikes: number; readonly measurement: string }
export type DrHumanAnswer = 'resume' | 'skip' | 'hold';

/** Effects of the failover. Judgment never lives here: a port does one thing and reports ok · measurement. */
export interface DrFailoverPorts {
  /** Forward node body (c0 … v-survive and the chain units chain-full · chain-incr · chain-tail · chain-check). */
  step(node: string, ctx: DrStepContext): DrStepResult | Promise<DrStepResult>;
  /** An inserted (substitute) node body — named by the recipe's port. */
  substitute(port: string, ctx: DrStepContext): DrStepResult | Promise<DrStepResult>;
  /** A formal door — ledger value fix or service restart — named by the recipe's door. */
  door(door: string, kind: 'ledger-fix' | 'service-restart' | 'stand-down' | 'rollback' | 'release', ctx: DrStepContext): DrStepResult | Promise<DrStepResult>;
  /** Crown card through the emergency bot; falls to the outbox when the bot is unreachable. */
  card(card: DrCard): { delivered: boolean; via: string } | Promise<{ delivered: boolean; via: string }>;
  /** The human answer to a card (live = the emergency bot's poll · timeout = hold). */
  answer(card: DrCard): DrHumanAnswer | Promise<DrHumanAnswer>;
  sleep?(sec: number): void | Promise<void>;
}

export interface DrTriageInput { readonly node: string; readonly measurement: string; readonly allowedRecipes: readonly string[]; readonly classes: readonly DrFailureClass[] }
export interface DrBrainVerdict { readonly recipe: string; readonly cls?: DrFailureClass; readonly rationale?: string }
/** A supervisor brain (codex · openrouter). Its name is checked against brain.forbidden before every call. */
export interface DrBrain { readonly name: string; triage(input: DrTriageInput): Promise<DrBrainVerdict> }

// ── 3. 런 상태 · 원장 ────────────────────────────────────────────────────────────────────────────────────

export type DrArgEffect = 'retry-edge' | 'add-node' | 'skip-node' | 'rewire-edge' | 'repair' | 'rollback' | 'hitl' | 'stand-down' | 'exhausted' | 'handback';
export interface DrArgRow {
  readonly at: string; readonly runId: string; readonly rev: number;
  readonly verb: 'triage' | 'apply' | 'hitl' | 'brain' | 'rollback' | 'release';
  readonly node: string;
  readonly cls?: DrFailureClass; readonly signature?: string; readonly recipe?: string; readonly action?: DrHealAction | 'escalate' | 'exhausted';
  readonly effect?: DrArgEffect; readonly to?: string; readonly insertedNode?: string; readonly brain?: string;
  readonly strikes?: number; readonly ok?: boolean; readonly note?: string;
}
export interface DrReceipt { readonly at: string; readonly node: string; readonly status: 'start' | 'ok' | 'fail' | 'decline' | 'inserted' | 'door' | 'card' | 'red' | 'deferred'; readonly measurement: string }

interface DrRunState {
  runId: string;
  graphRevision: number;
  heals: number;
  attempts: Record<string, number>;
  strikes: Record<string, number>;
  lastFailure?: { node: string; measurement: string };
  escalatedKey?: string;
  pending?: { node: string; signature: string; cls: DrFailureClass; recipe: string; brain: string; key: string; escalate?: boolean; exhausted?: boolean };
  degraded: string[];
  inserted: string[];
  /** Survey dry-run (DR_SURVEY=1): probes that measured RED but let the walk go on — the run can never end «survived» with any. */
  surveyRed?: string[];
  declined?: boolean;
  leaseMoved?: boolean;
  standDown?: boolean;
  humanHold?: boolean;
  exhausted?: boolean;
  terminal?: string;
}

function readJson<T>(path: string): T | null { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } }
function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
const appendJsonl = (path: string, row: unknown) => { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); appendFileSync(path, `${JSON.stringify(row)}\n`, { mode: 0o600 }); };
export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T);
}

/** Measurements go to ledgers and cards: one line, bounded, no token-looking strings. */
export function redactMeasurement(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\b(sk-|ghp_|gho_|xox[bp]-|AKIA)[A-Za-z0-9_\-]{6,}/g, '$1***').replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '***bot-token***').slice(0, 240);
}

/** The lease is «maybe moved» when the state says so, any attempt journaled ok, or any attempt has no outcome of its own (a `start`
 *  followed by another `start` or by nothing — killed mid-effect), even if a later attempt failed. */
export function leaseMaybeMoved(f7: readonly Pick<DrReceipt, 'status'>[], stateFlag: boolean): boolean {
  if (stateFlag || f7.some((x) => x.status === 'ok')) return true;
  return f7.some((x, i) => x.status === 'start' && (i === f7.length - 1 || f7[i + 1]!.status === 'start'));
}

/**
 * Admission of a decision file (INTERFACES §3 schema · produced by the control-host ladder) as the start of an unattended run on
 * the target itself — no old HQ needed. The startup entry on the cloud VM (cell DR-FAILOVER-VM-ENTRY) calls this before
 * runDrFailoverGraph. A decision for another host, an unapproved one, a stale one, or a test-universe one on apply is refused.
 */
export interface DrDecisionFile {
  readonly decision_id: string; readonly scenario: string; readonly source?: string; readonly universe?: string; readonly target: string;
  readonly decided_kst?: string; readonly approval?: { readonly state?: string }; readonly fence?: { readonly demote?: string; readonly lease_generation?: number };
}
export function admitDrDecision(d: DrDecisionFile, input: { self: string; nowMs: number; maxAgeMin?: number; apply: boolean }): { ok: true; id: string } | { ok: false; why: string } {
  if (d.scenario !== 'B_CLOUD') return { ok: false, why: `scenario ${d.scenario} is not B_CLOUD` };
  if (d.target !== input.self) return { ok: false, why: `target ${d.target} is not this host (${input.self})` };
  if (!['yes', 'auto'].includes(d.approval?.state ?? '')) return { ok: false, why: `approval ${d.approval?.state ?? 'missing'}` };
  if (input.apply && (d.universe ?? 'ops') !== 'ops') return { ok: false, why: `universe ${d.universe} on apply (synthetic decisions run dry-run only)` };
  const decided = d.decided_kst ? Date.parse(d.decided_kst.replace(' KST', '+09:00').replace(' ', 'T')) : NaN;
  if (!Number.isFinite(decided)) return { ok: false, why: 'decided_kst unreadable' };
  if (input.nowMs - decided > (input.maxAgeMin ?? 30) * 60_000) return { ok: false, why: `stale decision (${Math.round((input.nowMs - decided) / 60_000)} min)` };
  return { ok: true, id: d.decision_id };
}

// ── 4. 실행 ──────────────────────────────────────────────────────────────────────────────────────────────

export interface RunDrFailoverOptions {
  readonly ports?: DrFailoverPorts;
  readonly brains?: readonly DrBrain[];
  readonly runsRoot: string;
  readonly runId?: string;
  readonly resumeRunId?: string;
  readonly dryRun?: boolean;
  readonly policy?: DrFailoverHealPolicy;
  readonly graphPath?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly now?: () => Date;
}
export interface DrFailoverResult {
  readonly runId: string;
  readonly graphStatus: string;
  readonly terminal: 'survived' | 'declined' | 'held' | 'failed' | 'rolled-back' | 'unknown';
  readonly path: readonly string[];
  readonly graphRevision: number;
  readonly degraded: readonly string[];
  readonly inserted: readonly string[];
  /** Survey RED nodes (dry-run walk) — non-empty means the run is «failed», never «survived». */
  readonly surveyRed: readonly string[];
  readonly argLedger: readonly DrArgRow[];
  readonly receipts: readonly DrReceipt[];
  readonly autopsy: DrAutopsy | null;
  readonly dir: string;
}
export interface DrAutopsy {
  readonly terminal: string;
  readonly heals: number;
  readonly degraded: readonly string[];
  /** Learned nodes/doors this run needed — each one is a graph/declaration YAML PR candidate (gap feedback). */
  readonly feedback: readonly { node: string; recipe: string; effect: string; proposal: string }[];
}

const STEP_NODES = ['r0-rail-freeze', 'c0-cloud-start', 'f0-decision', 'f2-mirror', 'f2c-cred', 'f3-home', 'f4-runtime', 'f4v-build', 'f5-paths', 'f6-universe', 'f7-lease', 'f8-units',
  'f9-telegram', 'f10-train', 'f11-triggers', 'f11b-backup-chain', 'f12-edge', 'f12b-desk', 'f13-hands', 'f14-flow', 'v-survive'] as const;
const CHAIN_UNITS = ['chain-full', 'chain-incr', 'chain-tail', 'chain-check'] as const;
const DEGRADE_BY_PORT: Readonly<Record<string, string>> = { 'notify-fallback': 'telegram', 'chain-restore-last-good': 'rpo' };

/** The forward plan: each node's `ok` successor, read from the graph itself (continue/bypass lands there). */
function okSuccessors(graphPath: string): Record<string, string> {
  const parsed = parseGraphTemplateYaml(readFileSync(graphPath, 'utf8'), graphPath);
  if (!parsed.template) throw new Error(`hq-dr-failover: graph does not parse: ${parsed.errors.map((e) => e.message).join('; ')}`);
  const next: Record<string, string> = {};
  for (const e of parsed.template.edges) if (e.map?.ok && typeof e.map.ok === 'string') next[e.from] = e.map.ok;
  return next;
}

/**
 * Run the unattended failover graph. Ports are required: without them (no live wiring yet) the run is refused before any node —
 * live runs wait for the crown's drill approval (DR-FAILOVER-LIVE-DRILL).
 */
export async function runDrFailoverGraph(options: RunDrFailoverOptions): Promise<DrFailoverResult> {
  if (!options.ports) throw new Error('hq-dr-failover: no ports — the live adapter is wired only after the crown approves a live drill (DR-FAILOVER-LIVE-DRILL)');
  const ports = options.ports;
  const policy = options.policy ?? loadDrFailoverHealPolicy();
  const graphPath = options.graphPath ?? resolveDrFailoverGraphPath();
  const now = options.now ?? (() => new Date());
  const runId = options.resumeRunId ?? options.runId ?? randomUUID();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(runId)) throw new Error('hq-dr-failover: invalid run id');
  const dryRun = options.dryRun ?? true;
  const dir = join(options.runsRoot, 'dr-failover', runId);
  const statePath = join(dir, 'state.json');
  const ledgerPath = join(dir, 'arg-ledger.jsonl');
  const receiptPath = join(dir, 'receipts.jsonl');
  const next = okSuccessors(graphPath);
  const allowedBrains = (options.brains ?? []).filter((b) => policy.brain.chain.includes(b.name));

  const state: DrRunState = (options.resumeRunId ? readJson<DrRunState>(statePath) : null)
    ?? { runId, graphRevision: 1, heals: 0, attempts: {}, strikes: {}, degraded: [], inserted: [] };
  const save = () => writeJsonAtomic(statePath, state);
  save();
  const at = () => now().toISOString();
  const ledger = (row: Omit<DrArgRow, 'at' | 'runId' | 'rev'>) => appendJsonl(ledgerPath, { at: at(), runId, rev: state.graphRevision, ...row });
  const receipt = (node: string, status: DrReceipt['status'], measurement: string) => appendJsonl(receiptPath, { at: at(), node, status, measurement: redactMeasurement(measurement) });
  for (const b of options.brains ?? []) {
    if (isForbiddenBrain(b.name, policy.brain.forbidden)) ledger({ verb: 'brain', node: '-', brain: b.name, ok: false, note: 'forbidden brain dropped (policy brain.forbidden)' });
  }
  const ctxFor = (node: string): DrStepContext => ({ node, attempt: state.attempts[node] ?? 0, runId, dryRun });

  // 단계 노드 — 판단 없음: 포트 → 영수 → ok/decline/fail.
  const stepHandler = (node: string, failAs: string = node): InProcessHandler => async () => {
    state.attempts[node] = (state.attempts[node] ?? 0) + 1;
    // The lease move is irreversible and external: journal the intent before the call, so a kill between the effect and its receipt
    // still counts as «maybe moved» — the rollback (handback graph) observes the real lease and stays put if nothing moved.
    if (node === 'f7-lease') receipt(node, 'start', `lease move attempt ${state.attempts[node]}`);
    let r: DrStepResult;
    try { r = await ports.step(node, ctxFor(node)); } catch (e) { r = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
    if (r.ok && r.outcome === 'decline') {
      state.declined = true; save(); receipt(node, 'decline', r.measurement);
      return { ok: true, outcome: 'decline', result: { ...(r.facts ?? {}), measurement: redactMeasurement(r.measurement) } };
    }
    // 12-14 07:00: a survey probe that measured RED was printed GREEN and the run said «survived» — a RED is a RED, a DEFERRED is a DEFERRED.
    const surveyRed = r.ok && /(^|· )SURVEY-RED\b/u.test(r.measurement);
    const deferred = r.ok && !surveyRed && /(^|· )DEFERRED\b/u.test(r.measurement);
    receipt(node, surveyRed ? 'red' : deferred ? 'deferred' : r.ok ? 'ok' : 'fail', r.measurement);
    if (surveyRed) { state.surveyRed = [...(state.surveyRed ?? []), node]; }
    if (r.ok && !surveyRed && !deferred && node === 'f7-lease') state.leaseMoved = true;
    if (!r.ok) state.lastFailure = { node: failAs, measurement: redactMeasurement(r.measurement) };
    else if (state.lastFailure?.node === failAs && node === failAs) state.lastFailure = undefined;
    save();
    const facts = { ...(r.facts ?? {}), measurement: redactMeasurement(r.measurement) };
    // Chain units run inside the dr-restore-chain subgraph, whose contract outputs are [result, evidence].
    return { ok: true, outcome: r.ok ? 'ok' : 'fail', result: facts, ...(node === failAs ? {} : { evidence: { node, ok: r.ok } }) };
  };

  // 감독 ① 트리아지 — 결정적 표 먼저, 모를 때만 두뇌 사슬. 두뇌가 죽거나 엉뚱한 레시피를 내면 결정적 폴백.
  const triage: InProcessHandler = async () => {
    // A node that failed inside the engine (no receipt) leaves no failure record: the supervisor cannot route it → crown card.
    const failure = state.lastFailure ?? { node: 'engine', measurement: 'node failed inside the graph engine without a receipt' };
    const sig = policy.signatures.find((s) => (!s.nodes || s.nodes.includes(failure.node)) && s.match.test(failure.measurement))!;
    let recipe = sig.recipe; let cls = sig.cls; let brain = 'deterministic';
    if (sig.id === 'unknown') {
      const allowed = Object.keys(policy.recipes).filter((id) => !(policy.frozen.includes(failure.node) && ['substitute', 'bypass'].includes(policy.recipes[id]!.action)));
      for (const name of policy.brain.chain) {
        const b = allowedBrains.find((x) => x.name === name);
        if (!b) { ledger({ verb: 'brain', node: failure.node, brain: name, ok: false, note: 'brain not available on this host' }); continue; }
        if (isForbiddenBrain(b.name, policy.brain.forbidden)) continue;
        try {
          const v = await Promise.race([
            b.triage({ node: failure.node, measurement: failure.measurement, allowedRecipes: allowed, classes: DR_FAILURE_CLASSES }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`brain timeout ${policy.brain.timeoutSec}s`)), policy.brain.timeoutSec * 1000)),
          ]);
          if (!allowed.includes(v.recipe)) { ledger({ verb: 'brain', node: failure.node, brain: name, ok: false, note: `brain chose a recipe outside the allowed list (${redactMeasurement(String(v.recipe))})` }); continue; }
          recipe = v.recipe; cls = v.cls && (DR_FAILURE_CLASSES as readonly string[]).includes(v.cls) ? v.cls : cls; brain = name;
          ledger({ verb: 'brain', node: failure.node, brain: name, ok: true, recipe, note: redactMeasurement(v.rationale ?? '') });
          break;
        } catch (e) {
          ledger({ verb: 'brain', node: failure.node, brain: name, ok: false, note: redactMeasurement(e instanceof Error ? e.message : String(e)) });
        }
      }
    }
    if (policy.frozen.includes(failure.node) && ['substitute', 'bypass'].includes(policy.recipes[recipe]!.action)) recipe = 'retry';
    // Strikes count the failure's identity (node · signature) — never the recipe a brain picked, so changing answers cannot dodge the card.
    const key = `${failure.node}|${sig.id}`;
    state.strikes[key] = (state.strikes[key] ?? 0) + 1;
    const strikes = state.strikes[key]!;
    const escalate = strikes >= (policy.recipes[recipe]!.humanAfter ?? policy.sameFailureHumanAfter);
    if (escalate) state.escalatedKey = key;
    const exhausted = state.heals >= policy.maxHealsPerRun;
    state.pending = { node: failure.node, signature: sig.id, cls, recipe, brain, key, ...(escalate ? { escalate } : {}), ...(exhausted ? { exhausted } : {}) };
    save();
    ledger({ verb: 'triage', node: failure.node, cls, signature: sig.id, recipe, brain, strikes, action: exhausted ? 'exhausted' : escalate ? 'escalate' : policy.recipes[recipe]!.action, note: failure.measurement });
    return { ok: true, outcome: 'ok', result: { cls, recipe, brain, strikes } };
  };

  // 감독 ② 힐링 — 고른 레시피 하나를 집행하고 «다음 자리»를 출구로 낸다.
  const heal: InProcessHandler = async () => {
    const p = state.pending;
    if (!p) return { ok: true, outcome: 'exhausted', result: { reason: 'no pending triage' } };
    state.heals += 1;
    const out = (outcome: string, row: Omit<DrArgRow, 'at' | 'runId' | 'rev' | 'verb' | 'node'>) => {
      ledger({ verb: 'apply', node: p.node, cls: p.cls, signature: p.signature, recipe: p.recipe, brain: p.brain, ...row, to: outcome });
      state.pending = undefined; save();
      return { ok: true, outcome, result: { effect: row.effect, to: outcome } };
    };
    if (p.exhausted) { state.exhausted = true; return out('exhausted', { action: 'exhausted', effect: 'exhausted' }); }
    if (p.escalate || !(STEP_NODES as readonly string[]).concat('f2-restore').includes(p.node)) { state.escalatedKey = p.key; return out('human', { action: 'escalate', effect: 'hitl' }); }
    const r = policy.recipes[p.recipe]!;
    const ctx = ctxFor(p.node);
    const successor = next[p.node] ?? 'v-survive';
    switch (r.action) {
      case 'retry': {
        const n = state.strikes[p.key] ?? 1;
        const ladder = r.backoffSec ?? policy.retryBackoffSec;
        const wait = ladder[Math.min(n - 1, ladder.length - 1)] ?? 0;
        if (ports.sleep && wait > 0) await ports.sleep(wait);
        return out(p.node, { action: 'retry', effect: 'retry-edge', note: `backoff ${wait}s` });
      }
      case 'substitute': {
        state.graphRevision += 1;
        const inserted = `+${r.port}@r${state.graphRevision}`;
        state.inserted.push(inserted);
        let s: DrStepResult;
        try { s = await ports.substitute(r.port!, ctx); } catch (e) { s = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
        receipt(inserted, s.ok ? 'inserted' : 'fail', s.measurement);
        if (s.ok && r.then === 'continue') {
          const deg = DEGRADE_BY_PORT[r.port!];
          if (deg && !state.degraded.includes(deg)) state.degraded.push(deg);
          return out(successor, { action: 'substitute', effect: 'add-node', insertedNode: inserted, ok: true, note: `rewire ${p.node} → ${inserted} → ${successor}` });
        }
        return out(p.node, { action: 'substitute', effect: 'add-node', insertedNode: inserted, ok: s.ok, note: s.ok ? `${inserted} then retry ${p.node}` : `inserted node failed: ${redactMeasurement(s.measurement)}` });
      }
      case 'bypass': {
        state.graphRevision += 1;
        if (!state.degraded.includes(p.node)) state.degraded.push(p.node);
        return out(r.to ?? successor, { action: 'bypass', effect: 'skip-node', note: `skip ${p.node}` });
      }
      case 'ledger-fix':
      case 'service-restart': {
        let s: DrStepResult;
        try { s = await ports.door(r.door!, r.action, ctx); } catch (e) { s = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
        receipt(`door:${r.door}`, s.ok ? 'door' : 'fail', s.measurement);
        return out(p.node, { action: r.action, effect: 'repair', ok: s.ok, note: `door ${r.door}` });
      }
      case 'rewind': {
        state.graphRevision += 1;
        return out(r.to!, { action: 'rewind', effect: 'rollback', note: `rewind to checkpoint ${r.to}` });
      }
      case 'stand-down': {
        let s: DrStepResult;
        try { s = await ports.door('stand-down', 'stand-down', ctx); } catch (e) { s = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
        receipt('door:stand-down', s.ok ? 'door' : 'fail', s.measurement);
        // A stand-down that did not stop the cloud side is not a clean «declined» — the crown decides.
        if (!s.ok) { state.escalatedKey = p.key; return out('human', { action: 'stand-down', effect: 'hitl', ok: false, note: `stand-down door failed: ${redactMeasurement(s.measurement)}` }); }
        state.standDown = true;
        return out('stand-down', { action: 'stand-down', effect: 'stand-down', ok: true });
      }
    }
  };

  // 사람 카드 — 비상 봇 → outbox. 답: resume(실패 노드 다시 · 그 서명 횟수 초기화) · skip(우회 · frozen 은 불가 → hold) · hold.
  const human: InProcessHandler = async () => {
    const failure = state.lastFailure ?? { node: 'engine', measurement: 'node failed inside the graph engine without a receipt' };
    const key = state.escalatedKey ?? `${failure.node}|?`;
    const card: DrCard = { kind: 'dr-failover-stuck', runId, node: failure.node, signature: key.split('|')[1] ?? '?', strikes: state.strikes[key] ?? 0, measurement: failure.measurement };
    let delivery: { delivered: boolean; via: string };
    try { delivery = await ports.card(card); } catch (e) { delivery = { delivered: false, via: `outbox (${redactMeasurement(e instanceof Error ? e.message : String(e))})` }; }
    // Every undelivered card stays in the run's durable outbox (re-sent by the next tick / read by the crown's channel).
    if (!delivery.delivered) appendJsonl(join(dir, 'outbox.jsonl'), { at: at(), card, via: delivery.via });
    receipt('human', 'card', `card ${card.node}/${card.signature} ×${card.strikes} → ${delivery.via}${delivery.delivered ? '' : ' (undelivered · outbox)'}`);
    let answer: DrHumanAnswer = 'hold';
    try { answer = await ports.answer(card); } catch { answer = 'hold'; }
    ledger({ verb: 'hitl', node: failure.node, signature: card.signature, strikes: card.strikes, effect: 'hitl', note: `via ${delivery.via} · answer ${answer}` });
    if (answer === 'resume') { state.strikes[key] = 0; save(); return { ok: true, outcome: failure.node, result: { answer } }; }
    if (answer === 'skip' && !policy.frozen.includes(failure.node)) {
      state.graphRevision += 1;
      if (!state.degraded.includes(failure.node)) state.degraded.push(failure.node);
      save();
      ledger({ verb: 'apply', node: failure.node, action: 'bypass', effect: 'skip-node', to: next[failure.node] ?? 'v-survive', note: 'crown said skip' });
      return { ok: true, outcome: next[failure.node] ?? 'v-survive', result: { answer } };
    }
    state.humanHold = true; save();
    return { ok: true, outcome: 'hold', result: { answer } };
  };

  // 부검 — 끝 상태와 갭 환류(이번 런에 필요했던 대체 노드·정식 문·우회 = 다음 그래프/선언 YAML PR 후보).
  const autopsy: InProcessHandler = async () => {
    const terminal = state.standDown || state.declined ? 'declined' : state.humanHold ? 'held' : state.exhausted || (state.surveyRed?.length ?? 0) > 0 ? 'failed' : 'survived';
    // The lease receipt is written before the state file — a kill between them still counts as «moved» (the receipt is the truth).
    const f7 = readJsonl<DrReceipt>(receiptPath).filter((x) => x.node === 'f7-lease');
    // moved = an ok receipt, or ANY attempt whose outcome was never journaled (a `start` not followed by its own ok/fail — killed
    // mid-effect), even when a later attempt failed: the later fail cannot prove the earlier effect did not land. A refused CAS
    // that was journaled (start → fail) is not «moved». The handback graph observes the real lease and stays put if nothing moved.
    const leaseMoved = leaseMaybeMoved(f7, !!state.leaseMoved);
    // a survey RED (dry-run walk) fails the run but never rolls back — only a real hold/exhaustion after the lease moved does
    const rollback = (terminal === 'held' || (terminal === 'failed' && !!state.exhausted)) && leaseMoved && !!policy.rollback?.when.includes(terminal);
    const rows = readJsonl<DrArgRow>(ledgerPath).filter((r) => r.verb === 'apply' && (r.effect === 'add-node' || r.effect === 'repair' || r.effect === 'skip-node'));
    const seen = new Set<string>();
    const feedback = rows.filter((r) => { const k = `${r.node}|${r.recipe}`; if (seen.has(k)) return false; seen.add(k); return true; }).map((r) => ({
      node: r.node, recipe: r.recipe ?? '?', effect: r.effect!,
      proposal: r.effect === 'add-node' ? `preflight-target 에 ${r.recipe} 검사 ⊕ 선언 한 줄(다음 이전엔 노드 없이 통과)`
        : r.effect === 'repair' ? `골든·선언에 ${r.recipe} 값 고정(정식 문이 고친 값을 원천으로)`
        : `${r.node} 우회 원인 칸(degraded 로 살아남음)`,
    }));
    const a: DrAutopsy = { terminal, heals: state.heals, degraded: [...state.degraded], feedback };
    state.terminal = terminal; save();
    writeJsonAtomic(join(dir, 'autopsy.json'), a);
    return { ok: true, outcome: rollback ? 'rollback' : terminal, result: { terminal, heals: state.heals, rollback } };
  };

  // 되돌림 — 임대가 넘어간 뒤 보류·소진: 복귀 그래프(정식 문 policy.rollback.door)로 옛 본부에 돌려준다.
  const rollback: InProcessHandler = async () => {
    const door = policy.rollback?.door ?? 'handback';
    let s: DrStepResult;
    try { s = await ports.door(door, 'rollback', ctxFor('rollback')); } catch (e) { s = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
    receipt(`door:${door}`, s.ok ? 'door' : 'fail', s.measurement);
    ledger({ verb: 'rollback', node: 'rollback', effect: 'handback', ok: s.ok, note: redactMeasurement(s.measurement) });
    state.terminal = s.ok ? 'rolled-back' : 'held'; save();
    return { ok: true, outcome: s.ok ? 'ok' : 'fail', result: { door, ok: s.ok } };
  };

  // 끝 — 레일 동결 해제(r0 가 멈춘 트리거만). 실패해도 끝 상태는 그대로 내고, 영수·원장에 «해제 실패»를 남긴다(사람이 볼 줄).
  const railRelease: InProcessHandler = async () => {
    let s: DrStepResult;
    try { s = await ports.door(policy.railReleaseDoor, 'release', ctxFor('rail-release')); } catch (e) { s = { ok: false, measurement: e instanceof Error ? e.message : String(e) }; }
    receipt(`door:${policy.railReleaseDoor}`, s.ok ? 'door' : 'fail', s.measurement);
    ledger({ verb: 'release', node: 'rail-release', ok: s.ok, note: redactMeasurement(s.measurement) });
    if (!s.ok && !state.degraded.includes('rail-release')) { state.degraded.push('rail-release'); save(); }
    const t = state.terminal ?? 'failed';
    return { ok: true, outcome: t, result: { terminal: t, released: s.ok } };
  };

  const handlers: Record<string, InProcessHandler> = {
    'dr-fo-sv-triage': triage, 'dr-fo-sv-heal': heal, 'dr-fo-human': human, 'dr-fo-autopsy': autopsy, 'dr-fo-rollback': rollback, 'dr-fo-rail-release': railRelease,
  };
  for (const n of STEP_NODES) handlers[`dr-fo-${n}`] = stepHandler(n);
  for (const n of CHAIN_UNITS) handlers[`dr-fo-${n}`] = stepHandler(n, 'f2-restore');

  const graphRun = await runGraph(graphPath, {
    ...(options.resumeRunId ? { resumeRunId: options.resumeRunId } : { runId }),
    input: options.input ?? { decision: 'from-control-host' },
    deps: { root: join(options.runsRoot, 'graph'), inProcessHandlers: handlers },
    quiet: true,
  });
  const finalState = readJson<DrRunState>(statePath) ?? state;
  const t = graphRun.path.at(-1);
  const terminal = t === 'survived' || t === 'declined' || t === 'held' || t === 'failed' || t === 'rolled-back' ? t : 'unknown';
  return {
    runId, graphStatus: graphRun.status, terminal, path: graphRun.path,
    graphRevision: finalState.graphRevision, degraded: finalState.degraded, inserted: finalState.inserted, surveyRed: finalState.surveyRed ?? [],
    argLedger: readJsonl<DrArgRow>(ledgerPath), receipts: readJsonl<DrReceipt>(receiptPath),
    autopsy: readJson<DrAutopsy>(join(dir, 'autopsy.json')), dir,
  };
}

// ── 5. 실전 명령 포트(어댑터) ────────────────────────────────────────────────────────────────────────────

export interface DrCommandTable {
  /** node / `substitute:<port>` / `door:<door>` / `card` / `answer` → argv. Lives in the host CFG (never in the repo · no literals). */
  readonly [key: string]: readonly string[];
}
export type DrCommandRun = (argv: readonly string[]) => { status: number; stdout: string; stderr: string } | Promise<{ status: number; stdout: string; stderr: string }>;

/**
 * The live adapter: every effect is one declared command; the last stdout line is the measurement and an `outcome=<x>` line
 * selects a named outcome (decline). dry-run appends `--dry-run` to every argv. A missing command fails that node — the supervisor
 * sees it like any other failure (and three of them reach the crown card).
 */
export function commandDrFailoverPorts(input: { commands: DrCommandTable; run: DrCommandRun; dryRun: boolean; sleep?: (sec: number) => void | Promise<void> }): DrFailoverPorts {
  const call = async (key: string, extra: readonly string[] = []): Promise<DrStepResult> => {
    const argv = input.commands[key];
    if (!argv || argv.length === 0) return { ok: false, measurement: `no command declared for ${key} (host CFG dr-failover commands)` };
    const r = await input.run([...argv, ...extra, ...(input.dryRun ? ['--dry-run'] : [])]);
    const lines = `${r.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean);
    const outcome = lines.map((l) => /^outcome=([a-z-]+)$/.exec(l)?.[1]).find(Boolean);
    const facts: Record<string, string | number | boolean> = {};
    for (const l of lines) {
      const m = /^fact:([a-z_][a-z0-9_]*)=(.*)$/.exec(l);
      if (m) facts[m[1]!] = m[2] === 'true' ? true : m[2] === 'false' ? false : /^-?\d+(\.\d+)?$/.test(m[2]!) ? Number(m[2]) : m[2]!;
    }
    const last = lines.filter((l) => !l.startsWith('outcome=') && !l.startsWith('fact:')).at(-1) ?? (r.stderr.trim().split('\n').at(-1) ?? '');
    return { ok: r.status === 0, measurement: `${key} rc=${r.status} · ${last}`, ...(outcome ? { outcome } : {}), ...(Object.keys(facts).length ? { facts } : {}) };
  };
  return {
    step: (node) => call(node),
    substitute: (port) => call(`substitute:${port}`),
    door: (door) => call(`door:${door}`),
    card: async (card) => { const r = await call('card', [card.node, card.signature, String(card.strikes)]); return { delivered: r.ok, via: r.ok ? 'emergency-bot' : 'outbox' }; },
    answer: async (card) => { const r = await call('answer', [card.runId, card.node]); const a = /\b(resume|skip|hold)\b/.exec(r.measurement)?.[1]; return (r.ok && a ? a : 'hold') as DrHumanAnswer; },
    // Backoff is real time on apply (TTL waits); dry-run never waits.
    sleep: (sec) => (input.dryRun ? undefined : (input.sleep ?? ((s: number) => new Promise<void>((res) => setTimeout(res, s * 1000))))(sec)),
  };
}
