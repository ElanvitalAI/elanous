import { withFileLockSync } from '../../storage/file-lock.js';
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CardStore, taskCardsDir, type TaskCard } from '../../task-cards/card-store.js';
import { Database } from 'bun:sqlite';
import { listChecklist, type ChecklistItem } from '../../release-loop/checklist.js';
import { readTrafficSignal } from '../../seat-loop/traffic-signal.js';
import { runHoldHygiene, type HygieneCell, type HygieneDeps } from '../../steward/hold-hygiene.js';
import { runDirectiveAudit, type DirectiveAuditDeps } from '../../steward/directive-audit.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { getUserConfig, ORCHESTRATOR_DEFAULTS, resolveConfiguredAgentRoleLlm, type OrchestratorLoopConfig } from '../../user-config.js';
import { rubricPriority } from '../../release-loop/rubric.js';
import { debug, debugLogDir } from '../../debug/log.js';
import { emitSignal } from '../../kit/heartbeat/index.js';
import { ConsensusEngine } from '../consensus.js';
import { listSelfDevRuns, runSummaryLine, selfDevRunsDir } from '../../self-dev/run-store.js';
import { planAction, runSeatLoopOnce, type SeatDeps, type SeatItem } from '../../seat-loop/seat-loop.js';
import { addHarnessQueue, harnessQueueOutcome, setQueuedPoolHint } from '../../harness/harness-queue.js';
import { placeOnGrid, type GridHost } from './grid-place.js';
import { checkPodPool, parsePodPool, resolvePodPoolSpec } from '../../task-orchestrator/surfaces/pod-pool.js';
import { leaseKubectl } from '../../task-orchestrator/surfaces/pod-lease.js';
import { defaultAnomalyCluster, extractContainerExit, type AnomalyCluster } from './anomaly-cluster.js';
import { isLaunchEligible, isTrafficLaunch, recordDispatchCycle, seatOfTree, type TrafficProcess } from './traffic.js';
import { defaultListHarnessProcesses } from '../../harness/harness-cli-command.js';
import * as testGuard from '../../instance/test-write-guard.js';
import { seatCapDetails } from '../budget.js';
import { enqueuePreparedTask, readPreparedTaskKeys, readPreparedTasks } from './ready-queue.js';
export { isLaunchEligible } from './traffic.js';
import { readTaskAgentState, TASK_SEATS, type HandTaskOptions, type TaskCard as TaskAgentCard, type HandTaskResult, type TaskLauncher, type TaskSeat } from '../../task-agent/task-hand.js';
import { runAskOpContextInbox, runCoordinatorAgentInbox, type CoordinatorInboxResult } from './inbox.js';
import type { KnowhowOptions } from './knowhow-pack.js';
import { loadAgentRolePack, type AgentReplyInput } from '../agent-reply.js';
import type { LLMProvider } from '../../llm/types.js';
import { runSimImpactAudit, type SimImpactGap } from './sim-impact-audit.js';
import { selfHealAfterChildExit } from '../../cli/ta-oom-self-heal.js';
import { boardVersion } from '../../release-loop/board-version.js';

export type Window = '08' | '12' | '18';
export type Node = 'intake' | 'split' | 'place' | 'delegate' | 'launch' | 'reconcile' | 'report';
export type Mode = 'off' | 'shadow' | 'live';
export type SimImpactAuditDispatch = { scheduled: boolean; pid?: number; logPath?: string };
const SEAT_LOOP_IDS: Readonly<Record<string, string>> = { OP: 'op-seat', MK: 'cmo-seat', TC: 'tc-seat', UX: 'ux-seat' };
export interface Cell { id: string; title: string; kind?: string; seat?: string; host?: string; gridHost?: boolean; version?: string; cardId: string; origin: 'candidate' | 'flow1a'; priority?: 'P0' | 'P1' | 'P2' | 'P3' | 'P4'; predecessors?: string[]; consensusProposalId?: string }
export interface TickState {
  runId: string; window: Window; mode: Mode; day: string;
  cards: TaskCard[]; skippedCards: Array<{ id: string; reason: string }>; cells: Cell[]; placed: number; unplaced?: number; delegated: number; wouldDelegate: number; rebalanced?: number; rebalanceBlocked?: Array<{ id: string; reason: string }>;
  reconciled: { reached: number; progressing: number; blocked: number; unknown: number };
  runSummaries?: string[];
  degradation?: { level: 1 | 2; reason: string };
  /** The highest degradation actually applied in this run — the report keeps it even if the signal recovers before report. */
  degradationPeak?: { level: 1 | 2; reason: string };
  deferredCells?: Cell[];
  /** A placement adapter rejected at least one cell; this run cannot claim full completion. */
  placementFailed?: boolean;
  /** Last confirmed live placement write in this run, carried across node processes. */
  boardWrittenAt?: string;
  /** place ran at L2 (skipped) in this run — its unplaced cells are carried even if the board is back by delegate. */
  placeDegraded?: boolean;
  delegatedKeys?: string[];
  launched?: Array<{ seat: string; status: string; key?: string; queueId?: string; runId?: string }>;
  /** ORCH-TA-HAND — cells handed to TASK-AGENT this run (card id · mode · launched). */
  handed?: Array<{ key: string; cell: string; cardId: string; mode: 'shadow' | 'live'; launched: boolean }>;
  queueOutcomes?: Array<{ queueId: string; key?: string; outcome: string }>;
  /** COORD-ABSORB-OP-BRIDGES-FU — coordinator 수신 소비(버스 배수)의 이번 run 누적. 노드마다 배수한 replied·acknowledged 를 더해 durable 상태 파일에 남긴다. */
  inbox?: { replied: number; acknowledged: number };
  steps: Array<{ node: Node; reason: string; count: number; targetLoopId?: string }>;
  nodes: Partial<Record<Node, 'ok' | 'skipped'>>;
  missing: string[];
}
/** FLOW1a contract: with `{ shadow: true }` the splitter only proposes cells and writes nothing (cards, ledgers, LLM side effects excepted). */
export type SplitAdapter = (card: TaskCard, opts?: { shadow?: boolean }) => Promise<Array<{ id: string; title: string; kind?: string; seat?: string; host?: string; consensusProposalId?: string }>> | Array<{ id: string; title: string; kind?: string; seat?: string; host?: string; consensusProposalId?: string }>;
/** RELPLAN1 `placeCell(input: PlacementCell)` — owner·priority·predecessors are required; the result carries no seat. */
export type PlacementInput = { id: string; title: string; owner: string; priority: 'P0' | 'P1' | 'P2'; predecessors: string[] };
export type PlaceAdapter = (cell: PlacementInput, deps?: { dryRun?: boolean; now?: Date }) => Promise<{ version?: string } | null> | { version?: string } | null;
export type RebalanceAdapter = (version: string) => Promise<{ decisions: unknown[]; blocked: Array<{ id: string; reason: string }> }> | { decisions: unknown[]; blocked: Array<{ id: string; reason: string }> };
export interface TickDeps {
  root?: string; now?: Date | (() => Date); mode?: Mode; runId?: string; window?: Window;
  heartbeatIntervalMs?: number;
  hygieneCells?: () => HygieneCell[];
  hygienePaths?: Pick<HygieneDeps, 'trafficPath' | 'metaPath' | 'dispatcherDir'>;
  directiveAudit?: DirectiveAuditDeps;
  cards?: () => TaskCard[]; split?: SplitAdapter; placeCell?: PlaceAdapter;
  degradation?: () => { llm: boolean; board: boolean };
  gridHosts?: readonly GridHost[];
  seatTurn?: (seat: string, root: string, host?: string, options?: Pick<SeatDeps, 'enqueue'>) => Promise<{ status: string; queueId?: string; runId?: string; item?: { source: string; id: string } }>;
  queueOutcome?: (queueId: string, root: string) => 'pending' | 'unknown' | 'retryable' | 'succeeded';
  /** ANOMALY-CLUSTER — grouping state shared with the dispatcher relaunch gate; defaults to the process-wide instance. */
  anomalyCluster?: AnomalyCluster;
  /** Snapshot of running harness processes for launch-cap decisions; an unreadable snapshot blocks launches. */
  launchProcesses?: () => { status: 'ok'; records: readonly TrafficProcess[] } | { status: 'incomplete' };
  /** 발사 전 대기열 항목의 풀 힌트 갱신(주입 안 하면 harness-queue `setQueuedPoolHint`). */
  setPoolHint?: (queueId: string, poolHint: string | undefined, root: string) => Promise<boolean>;
  loadAdapter?: (path: string, name: string) => Promise<unknown>;
  checklist?: (version: string) => Pick<ChecklistItem, 'id' | 'status'>[];
  observe?: (event: string, data: { loopId: string; runId: string; window: Window; node: Node; reason: string; count: number; targetLoopId?: string }) => void;
  /** Inline SIM-IMPACT seam for deterministic tests and injected callers; the resident CLI defers its default audit. */
  simImpactAudit?: (window: Window, root: string) => SimImpactGap[] | Promise<SimImpactGap[]>;
  /** Production keeps the census outside the report tick; tests can observe the deferred handoff. */
  scheduleSimImpactAudit?: (window: Window, root: string, runId: string) => SimImpactAuditDispatch;
  print?: (line: string) => void;
  /** ORCH-TA-HAND seams — absent = config `loops.orchestrator.handToTaskAgent(Cell)` · real `handTask` · `defaultTaskLauncher`. */
  handToTaskAgent?: 'off' | 'shadow' | 'live';
  handToTaskAgentCell?: string;
  handTask?: (opts: HandTaskOptions) => Promise<HandTaskResult>;
  taskLauncher?: TaskLauncher;
  /** Coordinator inbox seam; the real intake reads and replies on the durable message bus. */
  coordinatorInbox?: () => CoordinatorInboxResult | Promise<CoordinatorInboxResult>;
  /** Production still uses the restricted turn; tests can supply a deterministic turn. */
  coordinatorAgentRun?: AgentReplyInput['runAgent'];
  coordinatorAgentProvider?: LLMProvider;
  /** Resident knowhow pack seam; the real intake reads 내부 문서 `KNOWHOW` every tick. */
  coordinatorKnowhow?: KnowhowOptions | false;
  /** Deterministic read-only ask-op context seam for isolated tick tests. */
  coordinatorContext?: typeof import('../../context-bus/context-now.js').askOpContextBundle;
}

/** ORCH-TA-HAND ledger — one row per handed `orch:<card>:<cell>` key so a cell is handed once across ticks and processes. */
function handedLedger(root: string): string { return join(root, 'loop', 'orchestrator', 'handed.jsonl'); }
type HandedRow = { key: string; cell: string; cardId: string; mode: 'shadow' | 'live'; launched: boolean; runId?: string };
/** Completed hands (`status: 'handed'`) by ledger key — a re-entered run restores its `handed[]` from these. */
function handedRows(path: string): Map<string, HandedRow> {
  const rows = new Map<string, HandedRow>();
  if (!existsSync(path)) return rows;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: Partial<HandedRow> & { status?: unknown };
    try { row = JSON.parse(line) as typeof row; } catch { throw new Error('invalid orchestrator handed ledger'); }
    if (row.status === 'handed' && typeof row.key === 'string' && typeof row.cardId === 'string' && typeof row.cell === 'string'
      && (row.mode === 'shadow' || row.mode === 'live')) rows.set(row.key, { key: row.key, cell: row.cell, cardId: row.cardId, mode: row.mode, launched: row.launched === true, ...(typeof row.runId === 'string' ? { runId: row.runId } : {}) });
  }
  return rows;
}
function handedKeys(path: string): Set<string> {
  if (!existsSync(path)) return new Set();
  const keys = new Set<string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: { key?: unknown; status?: unknown };
    try { row = JSON.parse(line) as typeof row; } catch { throw new Error('invalid orchestrator handed ledger'); }
    if (typeof row.key !== 'string') continue;
    // A released claim (a shadow hand that failed before its card) frees the key again — the last row decides.
    if (row.status === 'released') keys.delete(row.key); else keys.add(row.key);
  }
  return keys;
}

/** COORD-ONE 조각 1 — coordinator shadow 의 TASK-AGENT 판정 소비 원장 행: `handKey`(넘김 원장 행 키, shadow: 접두 포함)가 중복 소비를 막는 식별자다. */
type ConsumedVerdictRow = { at: string; runId: string; key: string; cell: string; cardId: string; mode: 'shadow' | 'live'; launched: boolean; handKey: string; handRunId?: string; consumed: true };
function coordVerdictLedger(root: string): string { return join(root, 'loop', 'orchestrator', 'coord-verdicts.jsonl'); }
/** 소비 원장이 완료로 표시한 판정들의 넘김 행 키 — 같은 판정은 두 번 소비되지 않는다. */
function consumedVerdictHandKeys(path: string): Set<string> {
  const keys = new Set<string>();
  if (!existsSync(path)) return keys;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: Partial<ConsumedVerdictRow>;
    try { row = JSON.parse(line) as typeof row; } catch { throw new Error('invalid coordinator verdict ledger'); }
    if (row.consumed === true && typeof row.handKey === 'string') keys.add(row.handKey);
  }
  return keys;
}
/**
 * COORD-ONE 조각 1 — tick 진입에서 coordinator shadow 가 TASK-AGENT 판정 1건(완료 넘김 행)을 소비한다.
 * 소비는 기록 전용이다: 소비 원장에 완료 표시 한 줄을 남길 뿐 넘김 원장·자리 저널·발사 어느 live 부수효과도 내지 않고
 * seat-loop 기본 발사 경로도 그대로 둔다(스튜어드 흡수·좌석 이관은 후속 조각). 원장을 못 읽는 진입은 소비 0건으로 끝난다.
 */
function consumeTaskAgentVerdict(root: string, runId: string, now: Date): void {
  try {
    const handLedger = handedLedger(root);
    if (!existsSync(handLedger)) return;
    const path = coordVerdictLedger(root);
    const consumed = consumedVerdictHandKeys(path);
    const verdict = [...handedRows(handLedger)].find(([handKey]) => !consumed.has(handKey));
    if (!verdict) return;
    const [handKey, row] = verdict;
    const key = handKey.replace(/^shadow:/, '');
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ at: now.toISOString(), runId, key, cell: row.cell, cardId: row.cardId,
      mode: row.mode, launched: row.launched, handKey, ...(row.runId ? { handRunId: row.runId } : {}), consumed: true } as ConsumedVerdictRow)}\n`);
    try { debug.log('loop.orchestrator', 'coord-verdict', { runId, key, mode: row.mode, launched: row.launched }); }
    catch { /* 관측이 소비를 바꾸지 않는다 */ }
  } catch (error) {
    try { debug.log('loop.orchestrator', 'coord-verdict-unreadable', { error: String(error).slice(0, 200) }, { level: 'warn' }); }
    catch { /* a failed observation cannot change the tick */ }
  }
}

export function kstWindow(now: Date): Window {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(now));
  return hour < 12 ? '08' : hour < 18 ? '12' : '18';
}
/** KST schedule of graphs/orchestrator/orchestrator.yaml (`0 8,12,18 * * *`). */
const ORCHESTRATOR_HOURS_KST = [8, 12, 18] as const;
/** Grace past the next scheduled window before neighbors may call the orchestrator absent. */
export const ORCHESTRATOR_LEASE_GRACE_MS = 60 * 60_000;
/** The next scheduled window strictly after `now` — the orchestrator is idle, not absent, until then. */
export function nextOrchestratorWindowAt(now: Date): Date {
  const kst = new Date(now.getTime() + 9 * 3_600_000);
  for (let day = 0; day < 2; day++) for (const hour of ORCHESTRATOR_HOURS_KST) {
    const at = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() + day, hour) - 9 * 3_600_000;
    if (at > now.getTime()) return new Date(at);
  }
  throw new Error('unreachable: no orchestrator window within two days');
}
function kstDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function activeNode(node: Node, window: Window): boolean {
  return node === 'report' || (window === '08' ? node !== 'reconcile' : node === 'reconcile');
}
function validVersion(version: unknown): version is string {
  return typeof version === 'string' && /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version);
}
export function wishCards(cards: readonly TaskCard[]): TaskCard[] {
  return cards.filter(card => card.status === 'open' && card.goalId.startsWith('wish:') &&
    !card.sections.some(section => section.key === 'orch:split' || section.key.startsWith('orch:split:')));
}
export function reconciliation(cells: readonly Cell[], requests: readonly { key: string; status: string }[], checklist: (version: string) => Pick<ChecklistItem, 'id' | 'status'>[],
  queue: readonly { key: string; outcome: string }[] = []): TickState['reconciled'] {
  // 체크리스트가 정본이고, 칸이 아직 체크리스트에 없을 때만 «그 칸의 의뢰 키»로 발사된 대기열 결과를 본다.
  const queueByKey = new Map(queue.map(row => [row.key, row.outcome]));
  const result = { reached: 0, progressing: 0, blocked: 0, unknown: 0 };
  const byVersion = new Map<string, Pick<ChecklistItem, 'id' | 'status'>[]>();
  const keys = new Set(requests.filter(row => row.status === 'queued').map(row => row.key));
  for (const cell of cells) {
    if (!keys.has(`orch:${cell.cardId}:${cell.id}`) || !cell.version) { result.unknown++; continue; }
    if (!byVersion.has(cell.version)) byVersion.set(cell.version, checklist(cell.version));
    const status = byVersion.get(cell.version)!.find(item => item.id === cell.id)?.status;
    if (status === 'green' || status === 'done') result.reached++;
    else if (status === 'yellow') result.progressing++;
    else if (status === 'red') result.blocked++;
    else {
      const outcome = queueByKey.get(`orch:${cell.cardId}:${cell.id}`);
      if (outcome === 'pending' || outcome === 'succeeded') result.progressing++;
      else if (outcome === 'retryable') result.blocked++;
      else result.unknown++;
    }
  }
  return result;
}
export function reportLine(state: TickState): string {
  const r = state.reconciled;
  const line = `orchestrator ${state.window} cards=${state.cards.length} cells=${state.cells.length} placed=${state.missing.includes('relplan1-absent') ? 'missing' : state.placed} delegated=${state.mode === 'shadow' ? `would ${state.wouldDelegate}` : state.delegated} reconciled=${r.reached}/${r.progressing}/${r.blocked}/${r.unknown} mode=${state.mode}`;
  const details = [...(state.rebalanceBlocked ?? []).map(row => `⛔ 이월 거부 ${row.id}: ${row.reason}`), ...(state.runSummaries ?? [])];
  const body = details.length ? `${line}\n${details.join('\n')}` : line;
  const applied = state.degradationPeak ?? state.degradation;
  return applied ? `강등 L${applied.level}: ${applied.reason}\n${body}` : body;
}
function readCardSnapshot(root: string): { cards: TaskCard[]; skippedCards: TickState['skippedCards'] } {
  const dir = taskCardsDir(root);
  if (!existsSync(dir)) return { cards: [], skippedCards: [] };
  const cards: TaskCard[] = [];
  const skippedCards: TickState['skippedCards'] = [];
  for (const name of readdirSync(dir).filter(name => /^[a-zA-Z0-9_-]+\.jsonl$/.test(name))) {
    const id = name.slice(0, -'.jsonl'.length);
    try {
      let card: TaskCard | undefined;
      const raw = readFileSync(join(dir, name), 'utf8');
      if (raw && !raw.endsWith('\n')) throw new Error(`incomplete card journal: ${name}`);
      for (const line of raw.split('\n').filter(Boolean)) {
        const event = JSON.parse(line) as { type: string; id?: string; goalId?: string; title?: string; createdAt: string; key?: string; owner?: string; content?: string };
        if (event.type === 'created' && event.id && event.goalId && event.title) card = { id: event.id, goalId: event.goalId, title: event.title, createdAt: event.createdAt, status: 'open', sections: [] };
        else if (event.type === 'section' && card && event.key && event.owner && event.content) card.sections.push({ key: event.key, owner: event.owner, content: event.content, createdAt: event.createdAt });
        else if (event.type === 'closed' && card) card.status = 'closed';
      }
      if (card) {
        if (card.id !== id) throw new Error(`card journal id mismatch: ${name}`);
        cards.push(card);
      }
    } catch (error) { skippedCards.push({ id, reason: String(error) }); }
  }
  return { cards: cards.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)), skippedCards };
}
function readChecklist(root: string, version: string): Pick<ChecklistItem, 'id' | 'status'>[] {
  const path = join(root, 'release', 'features.sqlite');
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true, strict: true });
  try { return db.query('SELECT feature_id AS id, status FROM assignments WHERE version = ?').all(version) as Pick<ChecklistItem, 'id' | 'status'>[]; }
  finally { db.close(); }
}
/** 명시 인벤토리: 없으면 undefined, «있는데 못 읽으면» null — null 은 풀 명부로 대체하지 않는다. */
function readGridHosts(): readonly GridHost[] | null | undefined {
  const supplied = process.env.ELANOUS_GRID_HOSTS;
  if (supplied === undefined) return undefined;
  try {
    const inventory: unknown = JSON.parse(supplied);
    if (!Array.isArray(inventory) || !inventory.every(row => row && typeof row === 'object' &&
      typeof row.name === 'string' && row.name.trim() !== '' && Array.isArray(row.capabilities) &&
      row.capabilities.every((capability: unknown) => typeof capability === 'string') &&
      typeof row.available === 'boolean')) return null;
    return inventory.map(row => ({ name: row.name as string, capabilities: new Set<string>(row.capabilities), available: row.available as boolean }));
  } catch { return null; }
}
/** 주입 > 명시 인벤토리 > 풀 명부. 명시 인벤토리를 못 읽으면 제안하지 않는다(기존 경로 그대로). */
function resolveGridHosts(deps: TickDeps, observe: (event: string, reason: string, count: number) => void): readonly GridHost[] | undefined {
  if (deps.gridHosts) return deps.gridHosts;
  const supplied = readGridHosts();
  if (supplied === null) { observe('node-missing', 'grid-inventory-unreadable', 0); return undefined; }
  return supplied ?? gridHostsFromPodPool();
}
function preferredPoolSpec(host: string): string | undefined {
  const config = getUserConfig();
  const spec = resolvePodPoolSpec(undefined, process.env, () => config.harness?.podPool ?? config.pod?.pool);
  if (!spec) return undefined;
  try {
    const members = parsePodPool(spec);
    const member = members.find(candidate => (candidate.sshHost ?? candidate.context) === host);
    if (!member) return undefined;
    const parts = spec.split(',').map(part => part.trim());
    const preferred = parts.find(part => part === member.context ||
      ['@', ':', '#'].some(separator => part.startsWith(`${member.context}${separator}`)));
    return preferred ? [preferred, ...parts.filter(part => part !== preferred)].join(',') : undefined;
  } catch { return undefined; }
}
function gridHostsFromPodPool(): readonly GridHost[] | undefined {
  try {
    const config = getUserConfig();
    const spec = resolvePodPoolSpec(undefined, process.env, () => config.harness?.podPool ?? config.pod?.pool);
    if (!spec) return undefined;
    const members = parsePodPool(spec);
    const checked = checkPodPool(members, leaseKubectl);
    const ready = new Set(checked.ready.map(member => member.context));
    return members.map(member => ({
      name: member.sshHost ?? member.context,
      capabilities: new Set(['pod']),
      available: ready.has(member.context),
    }));
  } catch { return undefined; }
}
function journal(root: string): string { return join(root, 'seat-requests', 'requests.jsonl'); }
function readRequests(root: string): Array<{ key: string; status: string; seat?: string; kind?: string; host?: string; gridHost?: boolean }> {
  const path = journal(root);
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { key: string; status: string; seat?: string; kind?: string; host?: string; gridHost?: boolean }) : [];
}
function refreshGridHosts(cells: Cell[], hosts: readonly GridHost[] | undefined, mode: Mode,
  root: string, observe: (event: string, reason: string, count: number, targetLoopId?: string) => void): void {
  if (hosts === undefined) return;
  for (const cell of cells) {
    if (mode !== 'live' || cell.origin !== 'flow1a' || !cell.seat || !SEAT_LOOP_IDS[cell.seat]) {
      observe('exchange', `would-host:${cell.id}:${placeOnGrid(cell, hosts).host ?? 'null'}`, 1);
      continue;
    }
    const path = journal(root);
    const key = `orch:${cell.cardId}:${cell.id}`;
    // 의뢰가 이미 대기열을 떠났으면(발사·완료) 제안만 관측하고 칸의 호스트는 그 행의 확정 호스트로 되돌린다.
    const keepLaunched = (row: { host?: string; gridHost?: boolean }): void => {
      if (row.host) cell.host = row.host; else delete cell.host;
      if (row.gridHost) cell.gridHost = true; else delete cell.gridHost;
    };
    let changedFrom: string | undefined;
    mkdirSync(dirname(path), { recursive: true });
    // 상태 확인 · 칸 변경 · 행 갱신은 모두 같은 잠금 안의 한 결정이다 — 다른 틱이 그 사이 행을 만들거나 바꿔도 덮지 않는다.
    withFileLockSync(`${path}.lock`, () => {
      const current = readRequests(root).filter(row => row.key === key).at(-1);
      // 호스트 결정도 잠금 안 — 상태 확인과 같은 순간의 명부로 고른다.
      const choice = placeOnGrid(cell, hosts);
      observe('exchange', `would-host:${cell.id}:${choice.host ?? 'null'}`, 1);
      if (current && current.status !== 'queued') { keepLaunched(current); return; }
      if (choice.host) { cell.host = choice.host; cell.gridHost = true; }
      else if (cell.gridHost || current?.gridHost) { delete cell.host; delete cell.gridHost; }
      if (!current || (current.host === cell.host && current.gridHost === cell.gridHost && (current.kind === cell.kind || !cell.kind))) return;
      if (current.host !== cell.host) changedFrom = current.host;
      const updated = { ...current };
      delete updated.host;
      delete updated.gridHost;
      if (cell.host) updated.host = cell.host;
      if (cell.gridHost) updated.gridHost = true;
      if (cell.kind) updated.kind = cell.kind;
      appendFileSync(path, `${JSON.stringify(updated)}\n`);
    });
    if (changedFrom !== undefined) observe('exchange', `rehost:${cell.id}:${changedFrom}→${cell.host ?? 'none'}`, 1, SEAT_LOOP_IDS[cell.seat]);
  }
}
/**
 * 재배치된 의뢰가 앞 틱에서 이미 대기열에 들어갔다면(아직 발사 전) 그 항목의 풀 힌트도 의뢰 행의 새 호스트로 맞춘다.
 * 의뢰 키 ↔ 대기열 id 는 live 틱 상태들의 `launched` 에서 찾는다(날짜를 넘겨 대기 중인 항목도). 의뢰 행이 아직 queued 일 때만 옮긴다.
 */
async function syncQueuedPoolHints(root: string, current: NonNullable<TickState['launched']>, deps: TickDeps,
  observe: (event: string, reason: string, count: number) => void): Promise<void> {
  const dir = join(root, 'loop', 'orchestrator');
  const turns = [...current];
  if (existsSync(dir)) for (const name of readdirSync(dir).filter(file => /^[a-zA-Z0-9._-]+\.json$/.test(file))) {
    try {
      const other = JSON.parse(readFileSync(join(dir, name), 'utf8')) as TickState;
      if (other.mode === 'live') turns.push(...(other.launched ?? []));
    } catch { /* 깨진 상태 파일은 건너뛴다 */ }
  }
  const latest = new Map(readRequests(root).map(row => [row.key, row]));
  const seen = new Set<string>();
  for (const turn of turns) {
    if (!turn.queueId || !turn.key || seen.has(turn.queueId)) continue;
    seen.add(turn.queueId);
    const row = latest.get(turn.key);
    if (!row || row.kind !== 'pod' || row.status !== 'queued') continue;
    // GRID 가 고른 행이면 그 호스트 쪽 힌트로, GRID 가 호스트를 거둔 행(둘 다 막힘)이면 GRID 가 넣었던 힌트만 지운다.
    // GRID 와 무관한 기존 pod 의뢰의 힌트(ORCH1·명시 풀)는 건드리지 않는다.
    const gridChosen = !!(row.gridHost && row.host);
    if (!gridChosen && row.host) continue;
    const hint = gridChosen ? preferredPoolSpec(row.host!) : undefined;
    if (gridChosen && !hint) continue;
    const key = turn.key;
    // 갱신 직전 대기열 잠금 안에서: 의뢰가 아직 queued 이고 행의 호스트가 계산 때와 같으며,
    // 지우는 경우엔 지금 대기열 힌트가 GRID 가 만든 꼴일 때만.
    const stillQueued = (item: { poolHint?: string; poolHintSource?: 'grid' }): boolean => {
      const now = readRequests(root).filter(r => r.key === key).at(-1);
      if (now?.status !== 'queued' || now.host !== row.host || now.gridHost !== row.gridHost) return false;
      // 지우는 쪽은 GRID 가 소유한 힌트만(소유 기록 확인) — 같은 문자열이라도 사람이 넣은 힌트는 남긴다.
      return gridChosen || item.poolHintSource === 'grid';
    };
    if (await (deps.setPoolHint ?? ((id: string, value: string | undefined, stateRoot: string) => setQueuedPoolHint(id, value, { root: stateRoot }, stillQueued)))(turn.queueId, hint, root))
      observe('exchange', `rehost-queue:${turn.key}:${hint ?? 'none'}`, 1);
  }
}
function stateFile(root: string, runId: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(runId) || runId === '.' || runId === '..') throw new Error('Invalid orchestrator runId');
  return join(root, 'loop', 'orchestrator', `${runId}.json`);
}
/** COORD-HA ③ 진행 하트비트 — the last tick that finished its work and the last confirmed placement write. The guardian watches this
 * (RFC-loop-agent-map §A8b: «마지막 틱 완료 ⊕ 보드 마지막 쓰기 시각»), not process liveness — a held node keeps pulsing
 * healthy while this record goes stale, which is exactly the stall it exists to expose. */
export interface CompletionHeartbeat {
  runId: string;
  node: Node;
  window: Window;
  mode: Mode;
  /** last confirmed live placement write; null before the first such write */
  boardWrittenAt: string | null;
  /** last fully completed run, or null while only board writes have succeeded */
  tickCompletedAt: string | null;
}
/** Its own subdirectory, so the run-state scanners (`restorePrevious` · `previousDelegations` · `syncQueuedPoolHints`) never parse it as a TickState. */
function completionHeartbeatPath(root: string): string { return join(root, 'loop', 'orchestrator', 'heartbeat', 'completion.json'); }
/** COORD-HA ③ — last completed run and board write, independently. Undefined means neither has been recorded. */
export function readCompletionHeartbeat(root: string): CompletionHeartbeat | undefined {
  const path = completionHeartbeatPath(root);
  if (!existsSync(path)) return undefined;
  try {
    const { runId, node, window, mode, boardWrittenAt, tickCompletedAt } = JSON.parse(readFileSync(path, 'utf8')) as Partial<CompletionHeartbeat>;
    if (typeof runId !== 'string' || typeof node !== 'string' || typeof window !== 'string' || typeof mode !== 'string'
      || (boardWrittenAt !== null && (typeof boardWrittenAt !== 'string' || !Number.isFinite(Date.parse(boardWrittenAt))))
      || (tickCompletedAt !== null && (typeof tickCompletedAt !== 'string' || !Number.isFinite(Date.parse(tickCompletedAt))))) return undefined;
    return { runId, node: node as Node, window: window as Window, mode: mode as Mode, boardWrittenAt, tickCompletedAt };
  } catch { return undefined; }
}
/** Serialize read/merge/write so overlapping runs cannot replace a newer heartbeat with stale timestamps. */
function recordCompletionHeartbeat(root: string, completion: CompletionHeartbeat): void {
  const path = completionHeartbeatPath(root);
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.lock`, () => {
    const previous = readCompletionHeartbeat(root);
    const later = (left: string | null | undefined, right: string | null): string | null => {
      if (!left) return right;
      if (!right) return left;
      return Date.parse(left) >= Date.parse(right) ? left : right;
    };
    const tickCompletedAt = later(previous?.tickCompletedAt, completion.tickCompletedAt);
    const boardWrittenAt = later(previous?.boardWrittenAt, completion.boardWrittenAt);
    const completionIsNewest = !!completion.tickCompletedAt
      && (!previous?.tickCompletedAt || Date.parse(completion.tickCompletedAt) >= Date.parse(previous.tickCompletedAt));
    const metadata = previous && !completionIsNewest ? previous : completion;
    const merged: CompletionHeartbeat = { ...metadata, boardWrittenAt, tickCompletedAt };
    const temp = `${path}.${process.pid}.tmp`;
    try {
      const previousTemp = lstatSync(temp);
      if (previousTemp.isSymbolicLink()) throw new Error(`completion heartbeat temp is a symlink: ${temp}`);
      unlinkSync(temp); // Recover a regular temp left by a crashed writer while holding the record lock.
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const fd = openSync(temp, 'wx'); // Never follow a temp-path symlink.
    try { writeFileSync(fd, JSON.stringify(merged)); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  });
}
function restorePrevious(root: string, day: string, mode: Mode): Pick<TickState, 'cards' | 'cells' | 'launched'> | null {
  const dir = join(root, 'loop', 'orchestrator');
  if (!existsSync(dir)) return null;
  const states = readdirSync(dir).filter(name => /^[a-zA-Z0-9._-]+\.json$/.test(name))
    .map(name => ({ name, state: JSON.parse(readFileSync(join(dir, name), 'utf8')) as TickState }))
    .filter(({ state }) => state.day === day && state.mode === mode && state.window === '08' && state.nodes.delegate === 'ok');
  if (!states.length) return null;
  states.sort((a, b) => a.name.localeCompare(b.name));
  const cards = new Map<string, TaskCard>();
  const cells = new Map<string, Cell>();
  const launched = new Map<string, NonNullable<TickState['launched']>[number]>();
  for (const { state } of states) {
    for (const card of state.cards) cards.set(card.id, card);
    for (const cell of state.cells) cells.set(`${cell.cardId}:${cell.id}`, cell);
    for (const turn of state.launched ?? []) if (turn.queueId) launched.set(turn.queueId, turn);
  }
  return { cards: [...cards.values()], cells: [...cells.values()], launched: [...launched.values()] };
}
function previousDelegations(root: string, day: string, mode: Mode, runId: string): { deferred: Cell[]; keys: string[] } {
  const dir = join(root, 'loop', 'orchestrator');
  if (!existsSync(dir)) return { deferred: [], keys: [] };
  const states = readdirSync(dir).filter(name => /^[a-zA-Z0-9._-]+\.json$/.test(name))
    .flatMap(name => {
      try {
        const path = join(dir, name);
        const state = JSON.parse(readFileSync(path, 'utf8')) as TickState;
        return state.runId !== runId && state.day <= day && state.mode === mode && state.window === '08' &&
          state.nodes?.delegate === 'ok' && Array.isArray(state.deferredCells)
          ? [{ name, state, mtime: statSync(path).mtimeMs }] : [];
      } catch { return []; }
    });
  states.sort((a, b) => a.state.day.localeCompare(b.state.day) || a.mtime - b.mtime || a.name.localeCompare(b.name));
  return { deferred: states.at(-1)?.state.deferredCells ?? [], keys: states.flatMap(({ state }) => Array.isArray(state.delegatedKeys) ? state.delegatedKeys : []) };
}
function initial(runId: string, window: Window, mode: Mode, day: string): TickState {
  return { runId, window, mode, day, cards: [], skippedCards: [], cells: [], placed: 0, delegated: 0, wouldDelegate: 0,
    reconciled: { reached: 0, progressing: 0, blocked: 0, unknown: 0 }, steps: [], nodes: {}, missing: [] };
}
function graphRunId(): string | undefined {
  const context = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!context) return undefined;
  try {
    const value = JSON.parse(readFileSync(context, 'utf8')) as { graphId?: string; runId?: string };
    if (value.graphId !== 'orchestrator' || typeof value.runId !== 'string') throw new Error('invalid orchestrator graph context');
    return value.runId;
  } catch (error) { throw new Error(`orchestrator graph context unavailable: ${String(error)}`); }
}
async function optionalAdapter<T>(path: string, name: string): Promise<T | undefined> {
  try { return (await import(path) as Record<string, unknown>)[name] as T | undefined; }
  catch (error) {
    if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' || (error as { code?: string }).code === 'MODULE_NOT_FOUND') return undefined;
    throw error;
  }
}

/** A graph command invokes one node; only the per-run file carries data across processes. */
export async function runOrchestratorNode(node: Node, deps: TickDeps = {}): Promise<TickState> {
  const currentTime = () => typeof deps.now === 'function' ? deps.now() : deps.now ?? new Date();
  const now = currentTime();
  const window = deps.window ?? kstWindow(now);
  const root = deps.root ?? effectiveInstanceRoot();
  const runId = deps.runId ?? graphRunId() ?? `${kstDay(now)}-${window}`;
  const path = stateFile(root, runId);
  let scheduleSimImpactAuditAfterReport = false;
  const consensus = new ConsensusEngine({ stateDir: root });
  const consensusAllows = (cell: Cell): boolean => {
    if (cell.kind !== 'cross-branch-change' && !cell.consensusProposalId) return true;
    const workKey = `orch:${cell.cardId}:${cell.id}`;
    try {
      if (cell.kind === 'cross-branch-change') {
        const proposal = consensus.proposalForWork(workKey);
        if (!proposal || (cell.consensusProposalId && cell.consensusProposalId !== proposal.id)) return false;
        cell.consensusProposalId = proposal.id;
      }
      return !!cell.consensusProposalId && consensus.canExecute(cell.consensusProposalId);
    } catch (error) {
      debug.log('loop.orchestrator', 'consensus-gate-failed', { id: cell.consensusProposalId, workKey, error: String(error) }, { level: 'warn' });
      return false;
    }
  };
  const orchestratorConfig = getUserConfig().loops?.orchestrator;
  // NO-SHADOW-CLEANUP (대표 12-06): `loops.orchestrator.mode` is retired — the graph's cron was never registered and its
  // config stage was shadow. Only a caller that names the mode runs the tick; the CLI/graph entry is off.
  const mode: Mode = deps.mode ?? 'off';
  const pulse = (health: 'healthy' | 'degraded', at: Date): void => {
    try { emitSignal(root, 'orchestrator', health, at,
      new Date(nextOrchestratorWindowAt(at).getTime() + ORCHESTRATOR_LEASE_GRACE_MS).toISOString(), 60); }
    catch (error) { debug.log('loop.orchestrator', 'heartbeat-failed', { error: String(error).slice(0, 200) }, { level: 'warn' }); }
  };
  if (mode !== 'off') pulse('healthy', now);
  const heartbeatTimer = mode === 'off' ? undefined : setInterval(() => pulse('healthy', currentTime()), deps.heartbeatIntervalMs ?? 60 * 60_000);
  heartbeatTimer?.unref();
  let nodeError: unknown;
  try {
  const state: TickState = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as TickState : initial(runId, window, mode, kstDay(now));
  state.steps ??= [];
  if (state.window !== window || state.mode !== mode) throw new Error('orchestrator run window/mode changed');
  if (deps.degradation) {
    const signal = deps.degradation();
    state.degradation = !signal.board ? { level: 2, reason: signal.llm ? 'board 불가' : 'LLM·board 불가' }
      : !signal.llm ? { level: 1, reason: 'LLM 불가' } : undefined;
    // Only nodes that act on the degradation (split · place · delegate · launch) count toward the reported peak.
    const applies = (['split', 'place', 'delegate', 'launch'] as Node[]).includes(node) && activeNode(node, window);
    if (applies && state.degradation && (!state.degradationPeak || state.degradation.level >= state.degradationPeak.level)) state.degradationPeak = state.degradation;
  }
  const predecessor: Partial<Record<Node, Node>> = { split: 'intake', place: 'split', delegate: 'place', launch: 'delegate', reconcile: 'launch', report: 'reconcile' };
  const preceding = predecessor[node];
  if (preceding && !state.nodes[preceding]) throw new Error(`orchestrator ${node}: missing ${preceding} result`);
  const loadAdapter = deps.loadAdapter ?? optionalAdapter;
  const adapter = async <T>(module: string, name: string): Promise<T | undefined> => {
    const value = await loadAdapter(module, name);
    return typeof value === 'function' ? value as T : undefined;
  };
  const observe = (event: string, reason = '', count = 0, targetLoopId?: string): void => {
    const data = { loopId: 'orchestrator', runId, window, node, reason, count, ...(targetLoopId ? { targetLoopId } : {}) };
    if (event !== 'tick') state.steps.push({ node, reason, count, ...(targetLoopId ? { targetLoopId } : {}) });
    try { (deps.observe ?? ((name, payload) => debug.log('loop.orchestrator', name, payload)))(event, data); }
    catch { /* observation must not change the run */ }
  };
  // A graph node may be replayed with the same runId, and 12/18 skip intake.
  // Drain the bus on every tick command; the message transaction prevents duplicate answers.
  if (mode !== 'off') {
    const inboxPath = join(root, 'msg', 'messages.db');
    const inbox = await (deps.coordinatorInbox ?? (() => {
      const role = resolveConfiguredAgentRoleLlm('coordinator');
      return role
        ? runCoordinatorAgentInbox({ role, pack: loadAgentRolePack('coordinator'), path: inboxPath, root,
            ...(deps.coordinatorAgentRun ? { runAgent: deps.coordinatorAgentRun } : {}),
            ...(deps.coordinatorAgentProvider ? { provider: deps.coordinatorAgentProvider } : {}) })
        : runAskOpContextInbox({ path: inboxPath, limit: 100,
            ...(deps.coordinatorKnowhow === undefined ? {} : { knowhow: deps.coordinatorKnowhow }),
            ...(deps.coordinatorContext ? { context: deps.coordinatorContext } : {}) });
    }))();
    // 생산 tick 경로의 실행 원문: 배수 결과를 이벤트로만 남기지 않고 run 상태에 누적해 다른 프로세스(보호자·리뷰)가 파일로 관측하게 한다.
    state.inbox = { replied: (state.inbox?.replied ?? 0) + inbox.replied, acknowledged: (state.inbox?.acknowledged ?? 0) + inbox.acknowledged };
    if (inbox.replied || inbox.acknowledged) {
      observe('exchange', 'coordinator-inbox-replied', inbox.replied);
      observe('exchange', 'coordinator-inbox-acknowledged', inbox.acknowledged);
    }
  }
  // COORD-ONE 조각 1 — tick 진입에서 coordinator shadow 가 TASK-AGENT 판정 1건을 소비한다: 소비 원장 기록이 전부고
  // live 부수효과(운영 발사·자리 루프 은퇴)는 0, seat-loop 기본 발사 경로는 그대로다(흡수·이관은 후속 조각).
  if (mode !== 'off') consumeTaskAgentVerdict(root, runId, now);
  if (mode !== 'off' && activeNode(node, window) && state.nodes[node] !== 'ok') {
    if (node === 'intake') {
      if (mode === 'live' && deps.cards) { state.cards = wishCards(deps.cards()); state.skippedCards = []; }
      else {
        const snapshot = readCardSnapshot(root);
        state.cards = wishCards(snapshot.cards);
        state.skippedCards = snapshot.skippedCards;
        state.skippedCards.forEach(() => observe('exchange', 'card-unreadable', 1));
      }
      observe('exchange', 'wish-cards', state.cards.length);
    } else if (node === 'split') {
      // Shadow also asks the splitter (it only proposes cells); only live records `orch:split` on the card.
      const ruleOnly = (state.degradation?.level ?? 0) >= 1;
      const split = ruleOnly ? undefined : deps.split ?? await adapter<SplitAdapter>('../../flow-loop/split.js', 'splitCard');
      if (!split && !ruleOnly) { state.missing.push('flow1a-absent'); observe('node-missing', 'flow1a-absent', state.cards.length); }
      state.cells = [];
      for (const card of state.cards) {
        const cells = ruleOnly ? [{ id: card.id, title: card.title }] : split ? await split(card, { shadow: mode === 'shadow' }) : [{ id: card.id, title: card.title }];
        for (const cell of cells) {
          if (!cell.id?.trim() || !cell.title?.trim()) throw new Error('invalid split cell');
          const workKey = `orch:${card.id}:${cell.id}`;
          const proposalId = cell.consensusProposalId ?? (cell.kind === 'cross-branch-change' ? consensus.proposalForWork(workKey)?.id : undefined);
          state.cells.push({ cardId: card.id, id: cell.id, title: cell.title, origin: split ? 'flow1a' : 'candidate',
            ...(ruleOnly ? { priority: rubricPriority(card.sections.map(section => section.content).join('\n')) } : {}),
            ...(cell.kind !== undefined ? { kind: cell.kind } : {}), ...(cell.seat ? { seat: cell.seat } : {}), ...(cell.host !== undefined ? { host: cell.host } : {}),
            ...(proposalId ? { consensusProposalId: proposalId } : {}) });
        }
        observe('exchange', `split:${card.id}`, cells.length);
        if (split && cells.length && mode === 'live') {
          const store = new CardStore(root);
          try {
            store.appendSection(card.id, { key: 'orch:split', owner: 'orchestrator', content: JSON.stringify(cells) });
          } finally { store.close(); }
        }
      }
    } else if (node === 'place') {
      // Carry unfinished assignments into the same place/delegate path before applying this tick's cap.
      const carry = previousDelegations(root, state.day, mode, runId).deferred;
      if (carry.length) {
        // Carried cells keep their place ahead of this tick's new cells (deduplicated) — a cell deferred by the cap is not
        // pushed back again by a newly split cell.
        const carried = new Set(carry.map(cell => `orch:${cell.cardId}:${cell.id}`));
        state.cells = [...carry, ...state.cells.filter(cell => !carried.has(`orch:${cell.cardId}:${cell.id}`))];
      }
      if (state.degradation?.level === 2) {
        state.placeDegraded = true;
        observe('degraded-skip', 'place', 0);
      } else {
        const gridHosts = resolveGridHosts(deps, observe);
        refreshGridHosts(state.cells, gridHosts, mode, root, observe);
        if (mode === 'live') await syncQueuedPoolHints(root, state.launched ?? [], deps, observe);
        const place = deps.placeCell ?? await adapter<PlaceAdapter>('../../release-loop/placement.js', 'placeCell');
        const available = typeof place === 'function';
        if (!available) { state.missing.push('relplan1-absent'); observe('node-missing', 'relplan1-absent', state.cells.length); }
        if (mode === 'shadow' && deps.placeCell) observe('exchange', 'relplan1-shadow-not-invoked', state.cells.length);
        // 담당 없는 칸은 배치를 부르든 안 부르든 센다 — 배치 호출 여부와 집계를 묶지 않는다.
        for (const cell of state.cells) {
          if (cell.origin === 'flow1a' && (!cell.seat || !SEAT_LOOP_IDS[cell.seat])) { state.unplaced = (state.unplaced ?? 0) + 1; observe('exchange', 'unplaced-no-owner', 1); }
        }
        if (available && (mode === 'live' || !deps.placeCell)) for (const cell of state.cells) {
          if (cell.origin !== 'flow1a' || !cell.seat || !SEAT_LOOP_IDS[cell.seat]) continue;
          if (!consensusAllows(cell)) { observe('consensus-blocked', cell.consensusProposalId, 1); continue; }
          // RELPLAN's dryRun calculates the same release without writing a checklist in shadow.
          try {
            const priority = cell.priority === 'P3' || cell.priority === 'P4' ? 'P2' : cell.priority ?? 'P2';
            const placed = await place({ id: cell.id, title: cell.title, owner: cell.seat, priority, predecessors: cell.predecessors ?? [] }, { dryRun: mode === 'shadow', now });
            if (validVersion(placed?.version)) {
              cell.version = placed.version;
              state.placed++;
              // The live placer has returned from its board write. A shadow dry run or null result is not a write.
              if (mode === 'live') state.boardWrittenAt = currentTime().toISOString();
              observe('exchange', mode === 'shadow' ? `would-place:${cell.id}:${cell.version}` : `placed:${cell.id}:${cell.version}`, 1);
            } else {
              state.unplaced = (state.unplaced ?? 0) + 1;
              if (mode === 'live') state.placementFailed = true;
              observe('exchange', 'unplaced-no-release', 1);
            }
          } catch (error) {
            state.unplaced = (state.unplaced ?? 0) + 1;
            state.placementFailed = true;
            observe('exchange', `unplaced:${cell.id}:${String(error).slice(0, 160)}`, 1);
            // Preserve the cell-by-cell recovery contract; the run completion record is withheld at report.
          }
        }
      }
    } else if (node === 'delegate') {
      if (state.degradation?.level === 2) observe('degraded-skip', 'delegate', 0);
      const cap = orchestratorConfig?.maxDelegatePerTick;
      const previous = previousDelegations(root, state.day, mode, runId);
      if (cap !== undefined || state.degradation?.level === 2 || state.placeDegraded || previous.deferred.length) {
        state.deferredCells = [];
        state.delegatedKeys = [];
      }
      // Existing prepared keys always suppress a second consumer. Full queue validation is only
      // required when this tick can write a new live TASK-AGENT assignment.
      const handConfig: Partial<OrchestratorLoopConfig> = deps.handToTaskAgent !== undefined && deps.handToTaskAgentCell !== undefined ? {} : getUserConfig().loops?.orchestrator ?? {};
      const handMode = deps.handToTaskAgent ?? handConfig.handToTaskAgent ?? 'off';
      const readyKeys = mode !== 'live' ? [] : handMode === 'live'
        ? readPreparedTasks(root).map(row => row.key) : [...readPreparedTaskKeys(root)];
      const path = journal(root);
      // live 로 넘긴 칸은 지금 설정(off·칸 필터)과 무관하게 자리 경로로 다시 안 간다 — 발사 주체가 둘이 되지 않게.
      // ⭐ 넘김 claim 과 자리 저널 기록은 «같은 잠금»(자리 저널 잠금) 아래에서 서로를 다시 읽는다 — 동시 틱이 낡은 값을 보지 않게.
      const ledger = handedLedger(root);
      const liveHanded = handedKeys(ledger);
      // Earlier runs' (would-)assignments only count while a cap is configured — they are what the cap carried over.
      // With no cap the tick behaves as before: shadow would-delegates every cell again, live dedups on the seat journal.
      const keys = new Set([...readRequests(root).map(row => row.key), ...readyKeys, ...(cap !== undefined ? previous.keys : [])]);
      // 넘김 뒤 상태 저장 전에 죽은 같은 run 이 다시 돌면 원장에서 handed[] 를 되살린다.
      const ledgerHanded = handedRows(ledger);
      const restoreHanded = (handKey: string, key: string, rows: Map<string, HandedRow> = handedRows(ledger)): void => {
        const row = rows.get(handKey);
        // 이 run 이 넘긴 것만 되살린다 — 다른 run 의 넘김을 «이 run 에서 넘겼다»로 적지 않게.
        if (!row || row.runId !== runId || (state.handed ?? []).some(entry => entry.key === key && entry.mode === row.mode)) return;
        (state.handed ??= []).push({ key, cell: row.cell, cardId: row.cardId, mode: row.mode, launched: row.launched });
      };
      // A retried delegate (died after assigning, before saving state) rebuilds this run's cap usage from what it already
      // wrote: seat rows tagged with this run and live hands claimed by this run.
      if (cap !== undefined && state.delegatedKeys) {
        const used = new Set(state.delegatedKeys);
        if (existsSync(path)) for (const line of readFileSync(path, 'utf8').split('\n')) {
          if (!line) continue;
          let row: { key?: unknown; source?: unknown; orchRunId?: unknown };
          try { row = JSON.parse(line) as typeof row; } catch { throw new Error('invalid seat request journal'); }
          if (row.source === 'orchestrator' && row.orchRunId === runId && typeof row.key === 'string') used.add(row.key);
        }
        for (const row of handedRows(ledger).values()) if (row.runId === runId && row.mode === 'live') used.add(row.key);
        if (existsSync(ledger)) for (const line of readFileSync(ledger, 'utf8').split('\n')) {
          if (!line) continue;
          try {
            const claim = JSON.parse(line) as { key?: unknown; runId?: unknown; mode?: unknown; status?: unknown };
            if (claim.runId === runId && claim.mode === 'live' && claim.status === 'claimed' && typeof claim.key === 'string') used.add(claim.key);
          } catch { /* handedKeys already rejects a broken ledger */ }
        }
        state.delegatedKeys = [...used];
      }
      const journalHas = (key: string): boolean => {
        if (!existsSync(path)) return false;
        return readFileSync(path, 'utf8').split('\n').some(line => {
          if (!line) return false;
          try { return (JSON.parse(line) as { key?: string }).key === key; } catch { throw new Error('invalid seat request journal'); }
        });
      };
      for (const cell of state.cells) {
        if (cell.origin !== 'flow1a' || !cell.seat) continue;
        if (!consensusAllows(cell)) { observe('consensus-blocked', cell.consensusProposalId, 1); continue; }
        const targetLoopId = SEAT_LOOP_IDS[cell.seat];
        if (!targetLoopId) continue;
        const key = `orch:${cell.cardId}:${cell.id}`;
        // 저널 키로 건너뛰기 «전에» 원장에서 복구한다 — shadow 넘김 ⊕ 자리 기록 뒤 상태 저장 전에 죽은 run 도 handed[] 를 되찾게.
        restoreHanded(key, key, ledgerHanded);
        restoreHanded(`shadow:${key}`, key, ledgerHanded);
        if (keys.has(key)) continue;
        if (liveHanded.has(key)) { keys.add(key); observe('exchange', `handed-to-task-agent:${key}`, 1, 'task-agent'); continue; }
        // COORD-HA ②: a live tick skips unplaced cells for assignment; L2 assigns nothing new (live hands included) and the
        // per-tick cap defers the rest to the next tick — both before the TASK-AGENT hand so a hand never bypasses them.
        const unplacedLive = mode === 'live' && !validVersion(cell.version);
        // L2 carries every cell — placed or not — to the next tick: split already marked the card, so a cell skipped here
        // would never be split again.
        if (state.degradation?.level === 2 || (unplacedLive && state.placeDegraded)) {
          state.deferredCells?.push(cell);
          continue;
        }
        // The cap limits assignments (a live hand or a seat row); a shadow card is not an assignment and is still written.
        const capped = !unplacedLive && cap !== undefined && state.delegatedKeys!.length >= cap;
        // ORCH-TA-HAND: hand the picked cell to TASK-AGENT. shadow = card only (the seat path below is unchanged);
        // live (tick live ⊕ hand live) = launch through TASK-AGENT and skip the seat journal so the cell launches once.
        const handCell = deps.handToTaskAgentCell ?? handConfig.handToTaskAgentCell;
        if (handMode !== 'off' && (!handCell || handCell === cell.id) && (TASK_SEATS as readonly string[]).includes(cell.seat)) {
          // live 는 tick 도 live 이고 배치(유효한 판)가 된 칸만 — 나머지는 카드만(shadow · 배치 전 칸도 표본이 된다).
          const handLive = handMode === 'live' && mode === 'live' && validVersion(cell.version) && !capped;
          // shadow 표본은 따로 센다 — 자리 경로로 아직 안 간 칸(shadow 틱·배치 전)이 나중에 live 로 바뀌면 그때 뜬다.
          // ⚠️ 이미 자리 저널에 들어간 칸은 live 로 바꿔도 다시 안 넘긴다(keys.has 에서 끝) — 한 칸의 발사 주체는 하나다(의도).
          const handKey = handLive ? key : `shadow:${key}`;
          // ANOMALY-CLUSTER: the goal·host pair is the hold key (never part of the failure signature). While a
          // signature with 3+ runs is un-judged, its relaunch is held and the cell is carried to the next tick.
          const anomalyGoal = cell.cardId;
          const anomalyHost = cell.seat;
          const anomaly = deps.anomalyCluster ?? defaultAnomalyCluster();
          const hold = anomaly.hold(anomalyGoal, anomalyHost);
          if (hold.hold) {
            (state.deferredCells ??= []).push(cell);
            observe('anomaly-cluster-hold', `${key}:${hold.reason}`, 1, 'task-agent');
            continue;
          }
          mkdirSync(dirname(ledger), { recursive: true });
          mkdirSync(dirname(path), { recursive: true });
          // Claim under the seat-journal lock — the same lock the seat append takes, so a live claim and a seat row never both land.
          const claimed = withFileLockSync(`${path}.lock`, () => {
            if (handedKeys(ledger).has(handKey)) return false;
            if (handLive && journalHas(key)) return false;
            appendFileSync(ledger, `${JSON.stringify({ key: handKey, cell: cell.id, seat: cell.seat, mode: handLive ? 'live' : 'shadow', status: 'claimed', runId, at: now.toISOString() })}\n`);
            return true;
          });
          if (claimed) {
            try {
              // Production coordinator only writes a durable contract. The resident dispatcher is the sole
              // component that will turn this ready row into a TASK-AGENT launch. Explicit handTask injection
              // and launcher injection remain test seams for legacy crash/race characterization cases.
              if (handLive && !deps.handTask && !deps.taskLauncher) {
                const priority = cell.priority === 'P0' || cell.priority === 'P1' ? cell.priority : 'P2';
                const preparedKey = `orch:${cell.cardId}:${cell.id}`;
                enqueuePreparedTask(root, {
                  schemaVersion: 1,
                  key: preparedKey,
                  priority,
                  seat: cell.seat!,
                  contract: { title: cell.title, text: cell.title, checklistId: cell.id, sourceCardId: cell.cardId, sourceRunId: runId },
                  status: 'ready',
                  createdAt: now.toISOString(),
                });
                withFileLockSync(`${path}.lock`, () => appendFileSync(ledger, `${JSON.stringify({ key: handKey, cell: cell.id, mode: 'live', status: 'prepared', runId, at: now.toISOString() })}\n`));
                keys.add(key);
                (state.delegatedKeys ??= []).push(key);
                state.delegated++;
                observe('prepared-for-dispatch', `${key}:${priority}`, 1, 'task-agent');
                if (anomaly.isHeld(anomalyGoal, anomalyHost)) anomaly.release(anomalyGoal, anomalyHost, '원인 판정: TASK-AGENT 준비 큐 기록 성공');
                continue;
              }
              const result = await (deps.handTask ?? (async (opts: HandTaskOptions) => (await import('../../task-agent/task-hand.js')).handTask(opts)))({
                text: cell.title, seat: cell.seat as TaskSeat, checklistId: cell.id, live: handLive, now: () => now,
                statePath: join(root, 'task-agent-actions.json'),
                ...(handLive ? { launcher: deps.taskLauncher ?? (async (args: string[], _cwd?: string, context?: Parameters<TaskLauncher>[2]) => (await import('../../cli/tasks-cli.js')).defaultTaskLauncher(args, undefined, context)) } : {}),
              });
              withFileLockSync(`${path}.lock`, () => appendFileSync(ledger, `${JSON.stringify({ key: handKey, cell: cell.id, cardId: result.card.id, mode: result.mode, launched: result.launched, status: 'handed', runId, at: now.toISOString() })}\n`));
              (state.handed ??= []).push({ key, cell: cell.id, cardId: result.card.id, mode: result.mode, launched: result.launched });
              observe('hand-to-task-agent', `${key}:${result.card.id}:${result.mode}${result.launched ? ':launched' : ''}`, 1, 'task-agent');
              // A hand that went through is the cause verdict for this goal·host — clear a pending hold.
              if (anomaly.isHeld(anomalyGoal, anomalyHost)) anomaly.release(anomalyGoal, anomalyHost, '원인 판정: hand-to-task-agent 성공');
              // A live hand is an assignment: it counts toward maxDelegatePerTick like a seat row (COORD-HA ②).
              if (handLive) { keys.add(key); state.delegatedKeys?.push(key); continue; }
            } catch (error) {
              // ANOMALY-CLUSTER record point: signature from kind·container exit·stage·reason tail of lastLines.
              const failureLines = [String(error)];
              anomaly.record({
                goal: anomalyGoal, host: anomalyHost, runId,
                kind: 'hand-to-task-agent-failed', containerExit: extractContainerExit(failureLines[0]!),
                stage: 'delegate', lastLines: failureLines, at: now.toISOString(),
              });
              observe('hand-to-task-agent-failed', `${key}:${String(error).slice(0, 160)}`, 1, 'task-agent');
              // A failed live hand stays claimed (no relaunch loop) and does not fall back to the seat path — one launcher per cell.
              if (handLive) { keys.add(key); continue; }
              // A failed shadow hand launched nothing — release the claim so a later tick can write the card,
              // but only when no card for this cell was written (a failure after the card must not make a second one).
              let cardWritten = true;
              try {
                const storePath = join(root, 'task-agent-actions.json');
                if (!existsSync(storePath)) cardWritten = false;
                else {
                  // 상태를 믿을 수 있을 때만 «카드 0장»으로 읽는다 — tasks 가 없거나 꼴이 틀리면 claim 을 남긴다.
                  const tasks = readTaskAgentState<{ tasks?: unknown }>(storePath).tasks;
                  if (tasks && typeof tasks === 'object' && !Array.isArray(tasks)
                    && Object.values(tasks).every(card => card && typeof card === 'object' && !Array.isArray(card))) {
                    cardWritten = Object.values(tasks as Record<string, TaskAgentCard>).some(card => card.checklistId === cell.id && card.text === cell.title);
                  }
                }
              } catch { cardWritten = true; /* unreadable store → keep the claim (never risk a duplicate) */ }
              if (!cardWritten) withFileLockSync(`${path}.lock`, () => appendFileSync(ledger, `${JSON.stringify({ key: handKey, cell: cell.id, status: 'released', runId, reason: String(error).slice(0, 160), at: now.toISOString() })}\n`));
            }
          } else {
            restoreHanded(handKey, key);
            if (handLive) { keys.add(key); continue; }
          }
        }
        if (capped) {
          state.deferredCells!.push(cell);
          observe('cap-deferred', key, 1, targetLoopId);
          continue;
        }
        if (unplacedLive) continue;
        if (!validVersion(cell.version)) {
          if (mode === 'shadow') { keys.add(key); state.wouldDelegate++; state.delegatedKeys?.push(key); observe('would-delegate', `${key} (unplaced)`, 1, targetLoopId); }
          continue;
        }
        if (mode === 'shadow') { keys.add(key); state.wouldDelegate++; state.delegatedKeys?.push(key); observe('would-delegate', key, 1, targetLoopId); continue; }
        keys.add(key);
        mkdirSync(dirname(path), { recursive: true });
        // TC review must-fix ①: the seat-requests journal contract needs receiptId, and appends are serialized under the
        // same lock as the traffic node — an invalid row stops request intake for every seat.
        const appended = withFileLockSync(`${path}.lock`, (): boolean | 'handed' => {
          if (journalHas(key)) return false;
          // 잠금 안에서 다시 본다 — 동시 틱이 이 칸을 방금 live 로 넘겼으면 자리 경로로 보내지 않는다.
          if (handedKeys(ledger).has(key)) return 'handed';
          appendFileSync(path, `${JSON.stringify({ key, receiptId: key, seat: cell.seat, ...(cell.kind !== undefined ? { kind: cell.kind } : {}), ...(cell.host !== undefined ? { host: cell.host } : {}), ...(cell.gridHost ? { gridHost: true } : {}), loopId: targetLoopId, text: cell.title, status: 'queued', queuedAt: now.toISOString(), source: 'orchestrator', cell: cell.id, version: cell.version, orchRunId: runId })}\n`);
          return true;
        });
        if (appended === 'handed') { observe('exchange', `seat-suppressed-handed:${key}`, 1, 'task-agent'); continue; }
        if (!appended) continue;
        state.delegated++;
        state.delegatedKeys?.push(key);
        observe('exchange', 'queued', 1, targetLoopId);
      }
    } else if (node === 'launch') {
      if (state.degradation?.level === 2) observe('degraded-skip', 'launch', 0);
      // shadow 는 저널을 읽지 않는다 — 깨진 live 저널이 관측 전용 틱을 넘어뜨리지 않게.
      const latestRequests = new Map(mode === 'live' && state.degradation?.level !== 2 ? readRequests(root).map(row => [row.key, row]) : []);
      const eligible = state.cells.filter(cell => state.degradation?.level !== 2 && cell.origin === 'flow1a' && cell.seat && SEAT_LOOP_IDS[cell.seat]
        && consensusAllows(cell) && validVersion(cell.version) && (mode === 'shadow' || latestRequests.get(`orch:${cell.cardId}:${cell.id}`)?.status === 'queued')
        && (orchestratorConfig?.maxDelegatePerTick === undefined || state.delegatedKeys?.includes(`orch:${cell.cardId}:${cell.id}`)
          || (mode === 'live' && latestRequests.has(`orch:${cell.cardId}:${cell.id}`))));
      const seats = [...new Set(eligible.map(cell => cell.seat!))];
      const supplied = state.cells.filter(cell => cell.origin === 'flow1a' && cell.seat && SEAT_LOOP_IDS[cell.seat]);
      const eligibleKeys = new Set(eligible.map(cell => `orch:${cell.cardId}:${cell.id}`));
      const deferredKeys = new Set((state.deferredCells ?? []).map(cell => `orch:${cell.cardId}:${cell.id}`));
      const skipped: Record<string, number> = {};
      for (const cell of supplied) {
        const key = `orch:${cell.cardId}:${cell.id}`;
        if (eligibleKeys.has(key)) continue;
        const reason = state.degradation?.level === 2 ? 'degraded-skip'
          : deferredKeys.has(key) ? 'cap-deferred' : 'not-queued';
        skipped[reason] = (skipped[reason] ?? 0) + 1;
      }
      if (!supplied.length) skipped['no-supply'] = 1;
      // Use the same process inventory and seat mapping as traffic for production live launches.
      // A shadow/test tick must not synchronously scan host processes (up to 2.5s per tick).
      const observed = seats.length ? deps.launchProcesses?.() ?? (() => {
        if (mode === 'shadow' || testGuard.testProcessSignal()) {
          observe('launch-inventory-skipped', mode === 'shadow' ? 'shadow' : 'test', 1);
          return { status: 'ok' as const, records: [] };
        }
        const snapshot = defaultListHarnessProcesses({ include: record => isTrafficLaunch(record.command), cwdOnly: true, deadlineMs: 2_500 });
        // The inventory itself must be complete; an unreadable cwd is handled as one reserved slot below.
        return snapshot.status === 'ok' ? snapshot : { status: 'incomplete' as const };
      })() : { status: 'ok' as const, records: [] };
      const processes = observed.status === 'ok' ? observed.records : null;
      const identified = (processes ?? []).filter(process => isTrafficLaunch(process.command)).map(process =>
        'seat' in process ? process.seat : seatOfTree(process.cwd, orchestratorConfig ?? ORCHESTRATOR_DEFAULTS));
      const unknown = identified.filter(seat => !seat).length;
      // OP policy: unknown launches together reserve one conservative slot per seat, rather than
      // closing every seat. An incomplete process inventory still fails closed.
      identified.forEach((seat, index) => { if (!seat) observe('launch-unknown-seat', `cwd-unknown:${index}`, 1); });
      const reserve = unknown ? 1 : 0;
      const running = (seat: string): number => identified.filter(value => value === seat).length;
      const free = (seat: string): number => Math.max(0, seatCapDetails({ seat: seat as keyof typeof ORCHESTRATOR_DEFAULTS.seatCaps,
        caps: orchestratorConfig?.seatCaps, gate: orchestratorConfig?.releaseGate }).cap - running(seat) - reserve);
      const launchSeats = seats.filter(seat => {
        const cell = eligible.find(row => row.seat === seat)!;
        const cap = free(seat);
        if (processes === null || !isLaunchEligible({ nextCell: { id: cell.id, title: cell.title, owner: seat, status: 'yellow' },
          running: 0, launchCap: cap })) {
          // Every eligible cell of this seat stays unlaunched, not just one — count them all per reason.
          skipped['capacity'] = (skipped['capacity'] ?? 0) + eligible.filter(row => row.seat === seat).length;
          return false;
        }
        const leftovers = eligible.filter(row => row.seat === seat).length - 1;
        if (leftovers > 0) skipped['seat-occupied'] = (skipped['seat-occupied'] ?? 0) + leftovers;
        return true;
      });
      state.launched = [];
      for (const seat of launchSeats) {
        if (mode === 'shadow') {
          const cell = eligible.find(row => row.seat === seat)!;
          const item: SeatItem = { source: 'request', id: `orch:${cell.cardId}:${cell.id}`, title: cell.title, text: cell.title };
          const action = planAction(item, seat);
          state.launched.push({ seat, key: item.id, status: action.kind === 'harness' ? 'would-launch' : `would-${action.kind}` });
          observe('exchange', `would-${action.kind}:${seat}`, 1, SEAT_LOOP_IDS[seat]);
        } else {
          const selected = eligible.find(cell => cell.seat === seat && latestRequests.get(`orch:${cell.cardId}:${cell.id}`)?.status === 'queued');
          const host = selected && latestRequests.get(`orch:${selected.cardId}:${selected.id}`)?.host;
          const pools = new Map<string, string>([...latestRequests].flatMap(([key, row]) => {
            if (row.status !== 'queued' || row.seat !== seat || row.kind !== 'pod' || !row.gridHost || !row.host || !key.startsWith('orch:')) return [];
            const pool = preferredPoolSpec(row.host);
            // 풀 힌트는 «설정된 풀»의 순서 바꾸기다 — 고른 호스트가 풀에 없으면 힌트를 지어내지 않고 그 사실을 남긴다.
            if (!pool) observe('exchange', `grid-host-unmapped:${key}:${row.host}`, 1, SEAT_LOOP_IDS[seat]);
            return pool ? [[key, pool] as const] : [];
          }));
          const enqueue: SeatDeps['enqueue'] | undefined = pools.size
            ? (queuedSeat, text, queuedRoot, idempotencyKey, item) => addHarnessQueue({ seat: queuedSeat, say: text, idempotencyKey,
              ...(item.source === 'request' && pools.has(item.id) ? { poolHint: pools.get(item.id), poolHintSource: 'grid' as const } : {}) }, { root: queuedRoot })
            : undefined;
          const options = enqueue ? { enqueue } : undefined;
          const turn = await (deps.seatTurn ?? ((assigned: string, stateRoot: string, _preferred?: string, overrides?: Pick<SeatDeps, 'enqueue'>) =>
            runSeatLoopOnce(assigned, { root: stateRoot, needsOwnerGate: true, // autonomous launch: needs-owner hold on
              config: { ...getUserConfig().loops?.seat, mode: 'live-safe', seats: [assigned] }, ...overrides })))(seat, root, host, options);
          // 자리 턴이 «이 틱이 넣은 의뢰»를 처리했을 때만 칸에 잇는다 — 대기열의 다른 의뢰는 이 카드의 발사가 아니다.
          const targets = new Set(eligible.filter(row => row.seat === seat).map(row => `orch:${row.cardId}:${row.id}`));
          const handled = 'item' in turn && turn.item?.source === 'request' ? turn.item.id : undefined;
          const key = handled && targets.has(handled) ? handled : undefined;
          if (handled && !key) observe('exchange', `seat-turn-other-request:${seat}`, 1, SEAT_LOOP_IDS[seat]);
          state.launched.push({ seat, status: turn.status, ...(key ? { key } : {}),
            ...('queueId' in turn && turn.queueId ? { queueId: turn.queueId } : {}),
            ...('runId' in turn && turn.runId ? { runId: turn.runId } : {}) });
          observe('exchange', `seat-turn:${seat}:${turn.status}`, 1, SEAT_LOOP_IDS[seat]);
        }
      }
      // `dispatch` (podTarget · localLane, RFC A3) is record-only at this stage: it is copied from config into the
      // dispatch ledger and does not change launch or capacity decisions — seatCaps · running · isLaunchEligible decide those.
      recordDispatchCycle(root, { at: now.toISOString(), source: 'tick', mode, runId,
        supply: supplied.length, capacity: processes === null ? 0 : seats.reduce((total, seat) => total + free(seat), 0),
        eligible: launchSeats.length, skipped,
        dispatch: orchestratorConfig?.dispatch ?? ORCHESTRATOR_DEFAULTS.dispatch,
      });
    } else if (node === 'reconcile') {
      if (window !== '08') {
        // 새 카드가 있어도 앞 틱의 의뢰·발사를 같이 대조한다 — 지금 틱 것이 같은 키를 이긴다.
        const previous = restorePrevious(root, state.day, mode);
        if (previous) {
          const merge = <T>(older: readonly T[], newer: readonly T[], key: (row: T) => string) =>
            [...new Map([...older, ...newer].map(row => [key(row), row])).values()];
          state.cards = merge(previous.cards, state.cards, card => card.id);
          state.cells = merge(previous.cells, state.cells, cell => `${cell.cardId}:${cell.id}`);
          state.launched = merge(previous.launched ?? [], state.launched ?? [], turn => turn.queueId ?? `${turn.seat}:${turn.key ?? ''}`);
        }
        if (mode === 'live') {
          refreshGridHosts(state.cells, resolveGridHosts(deps, observe), mode, root, observe);
          await syncQueuedPoolHints(root, state.launched ?? [], deps, observe);
        }
      }
      state.queueOutcomes = (state.launched ?? []).filter(turn => turn.queueId).map(turn => {
        const outcome = (deps.queueOutcome ?? ((id: string, stateRoot: string) => harnessQueueOutcome(id, { root: stateRoot })))(turn.queueId!, root);
        observe('exchange', `queue-outcome:${turn.queueId}:${outcome}`, 1, SEAT_LOOP_IDS[turn.seat]);
        return { queueId: turn.queueId!, ...(turn.key ? { key: turn.key } : {}), outcome };
      });
      const requests = readRequests(root);
      state.reconciled = reconciliation(state.cells, requests, mode === 'shadow' ? version => readChecklist(root, version) : (deps.checklist ?? (version => readChecklist(root, version))),
        state.queueOutcomes.flatMap(row => row.key ? [{ key: row.key, outcome: row.outcome }] : []));
      const from = new Date(`${state.day}T00:00:00+09:00`).getTime();
      state.runSummaries = listSelfDevRuns(selfDevRunsDir(root))
        .filter(run => run.updatedAt >= from && run.updatedAt < from + 86_400_000)
        .map(run => runSummaryLine(run));
      observe('exchange', 'reconciled', state.cells.length);
      if (window === '18') {
        const rebalance = await adapter<RebalanceAdapter>('../../release-loop/placement.js', 'rebalance');
        if (!rebalance) { state.missing.push('k1b-absent'); observe('node-missing', 'k1b-absent', 1); }
        else {
          const versions = [...new Set(state.cells.map(cell => cell.version).filter(validVersion))];
          if (mode === 'shadow') observe('exchange', 'rebalance-shadow-not-invoked', versions.length);
          else {
            state.rebalanced = 0;
            state.rebalanceBlocked = [];
            for (const version of versions) {
              const result = await rebalance(version);
              state.rebalanced += result.decisions.length;
              state.rebalanceBlocked.push(...result.blocked);
              for (const blocked of result.blocked) observe('exchange', `rebalance-blocked: ${blocked.id} ${blocked.reason}`, 1);
            }
          }
        }
      }
    } else if (node === 'report') {
      if (mode === 'live') {
        try {
          const signal = readTrafficSignal(deps.hygienePaths?.trafficPath);
          const versions = signal && !('unreadable' in signal) && signal.versions?.length ? signal.versions : [boardVersion()];
          let cells: HygieneCell[] = [];
          if (deps.hygieneCells) cells = deps.hygieneCells();
          else if (signal && !('unreadable' in signal) && signal.hold?.length) {
            for (const version of versions) {
              try { cells.push(...listChecklist(version).items); }
              catch (error) { observe('hold-hygiene-checklist-unreadable', `${version}:${String(error).slice(0, 100)}`, 0); }
            }
          }
          const sent = runHoldHygiene({ root, now, cells, ...deps.hygienePaths });
          for (const notice of sent) observe('exchange', `hold-hygiene:${notice.key}`, 1, SEAT_LOOP_IDS[notice.to]);
        } catch (error) { observe('hold-hygiene-failed', String(error).slice(0, 160), 0); }
        // COORD-DIRECTIVE-AUDIT — 지시 원장 행마다 로직 점검(원장·로그·config)을 실제로 돌린다.
        try {
          const audit = runDirectiveAudit({ root, now: currentTime, ...deps.directiveAudit });
          if (audit.alerts.length > 0) observe('directive-audit', `alerts:${audit.alerts.length}`, audit.alerts.length);
          for (const proposal of audit.proposals) observe('directive-audit', `repair-proposal:${proposal.id}`, 1);
        } catch (error) { observe('directive-audit-failed', String(error).slice(0, 160), 0); }
        if (window === '08' || window === '18') {
          if (deps.simImpactAudit) {
            try {
              const gaps = await deps.simImpactAudit(window, root);
              if (gaps.length) observe('exchange', `sim-impact-not-considered:${gaps.length}`, gaps.length);
            } catch (error) { observe('sim-impact-audit-failed', String(error).slice(0, 160), 0); }
          } else if (deps.scheduleSimImpactAudit || import.meta.main) {
            scheduleSimImpactAuditAfterReport = true;
          }
        }
      }
      (deps.print ?? console.log)(reportLine(state));
    }
    state.nodes[node] = 'ok';
  } else if (state.nodes[node] !== 'ok') {
    // A rerun of a node that already completed keeps its result (review round 3): only never-run nodes become skipped.
    state.nodes[node] = 'skipped';
  }
  observe('tick', state.nodes[node], state.cells.length);
  if (mode === 'live' && node === 'place' && state.boardWrittenAt) {
    // A board write can succeed even when a later cell fails. Advance its clock without claiming run completion.
    recordCompletionHeartbeat(root, { runId, node, window, mode, boardWrittenAt: state.boardWrittenAt, tickCompletedAt: null });
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state));
  if (mode !== 'off' && node === 'report' && !state.placementFailed && !state.placeDegraded) {
    // Only the last node can attest that the whole run completed. Carry the most recent confirmed board write.
    const boardWrittenAt = state.boardWrittenAt ?? readCompletionHeartbeat(root)?.boardWrittenAt ?? null;
    recordCompletionHeartbeat(root, { runId, node, window, mode, boardWrittenAt, tickCompletedAt: currentTime().toISOString() });
  }
  if (scheduleSimImpactAuditAfterReport) {
    try {
      const dispatch = deps.scheduleSimImpactAudit
        ? deps.scheduleSimImpactAudit(window, root, runId)
        : scheduleSimImpactAuditInBackground(window, root, runId);
      try {
        if (dispatch.scheduled) debug.log('loop.orchestrator', 'sim-impact-audit-scheduled', { runId, window, ...dispatch });
        else debug.log('loop.orchestrator', 'sim-impact-audit-not-scheduled', { runId, window, ...dispatch }, { level: 'warn' });
      } catch { /* audit dispatch does not turn a completed report node into a failure */ }
    } catch (error) {
      try { debug.log('loop.orchestrator', 'sim-impact-audit-schedule-failed', { runId, window, error: String(error).slice(0, 160) }, { level: 'warn' }); }
      catch { /* a missing diagnostic sink cannot block the report node */ }
    }
  }
  return state;
  } catch (error) {
    nodeError = error;
    throw error;
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (mode !== 'off') pulse(nodeError === undefined ? 'healthy' : 'degraded', currentTime());
  }
}

export function simImpactAuditLogPath(root: string, runId: string): string {
  const safeRunId = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return join(root, 'loop', 'orchestrator', 'sim-impact-audit', `${safeRunId}.log`);
}

export function runSimImpactAuditWorker(window: Window, root: string, runId: string,
  audit: (window: Window, root: string) => SimImpactGap[] = runSimImpactAudit): number {
  const logPath = simImpactAuditLogPath(root, runId);
  mkdirSync(dirname(logPath), { recursive: true });
  const startedAt = new Date().toISOString();
  appendFileSync(logPath, `${JSON.stringify({ event: 'started', at: startedAt, runId, window })}\n`);
  try { debug.log('loop.orchestrator', 'sim-impact-audit-started', { runId, window, logPath }); } catch { /* log output is best-effort */ }
  try {
    const gaps = audit(window, root);
    const result = { event: 'exited', at: new Date().toISOString(), runId, window, exitCode: 0, gapCount: gaps.length };
    appendFileSync(logPath, `${JSON.stringify(result)}\n`);
    try { debug.log('loop.orchestrator', 'sim-impact-audit-exited', { ...result, logPath }); } catch { /* audit result stays on disk */ }
    return 0;
  } catch (error) {
    const result = { event: 'exited', at: new Date().toISOString(), runId, window, exitCode: 1, error: String(error).slice(0, 1000) };
    appendFileSync(logPath, `${JSON.stringify(result)}\n`);
    try { debug.log('loop.orchestrator', 'sim-impact-audit-exited', { ...result, logPath }, { level: 'error' }); } catch { /* audit result stays on disk */ }
    return 1;
  }
}

function scheduleSimImpactAuditInBackground(window: Window, root: string, runId: string): SimImpactAuditDispatch {
  const script = process.argv[1];
  if (!script) return { scheduled: false };
  const logPath = simImpactAuditLogPath(root, runId);
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${JSON.stringify({ event: 'scheduled', at: new Date().toISOString(), runId, window })}\n`);
  const stdout = openSync(logPath, 'a');
  const stderr = openSync(logPath, 'a');
  let child: ReturnType<typeof spawn> | undefined;
  try {
    child = spawn(process.execPath, [script, 'sim-impact-audit', '--window', window], {
      cwd: process.cwd(), env: { ...process.env, ELANOUS_SIM_IMPACT_AUDIT_RUN_ID: runId,
        ELANOUS_SIM_IMPACT_AUDIT_ROOT: root }, detached: true, stdio: ['ignore', stdout, stderr],
    });
  } catch (error) {
    const result = { event: 'spawn-error', at: new Date().toISOString(), runId, window, exitCode: null, error: String(error).slice(0, 1000) };
    try { appendFileSync(logPath, `${JSON.stringify(result)}\n`); } catch { /* debug.log below may still retain it */ }
    try { debug.log('loop.orchestrator', 'sim-impact-audit-spawn-error', { ...result, logPath }, { level: 'error' }); } catch { /* no synchronous fallback */ }
    return { scheduled: false, logPath };
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  if (!child) return { scheduled: false, logPath };
  child.once('error', (error) => {
    const result = { event: 'spawn-error', at: new Date().toISOString(), runId, window, exitCode: null, error: String(error).slice(0, 1000) };
    try { appendFileSync(logPath, `${JSON.stringify(result)}\n`); } catch { /* debug.log below may still retain it */ }
    try { debug.log('loop.orchestrator', 'sim-impact-audit-spawn-error', { ...result, logPath }, { level: 'error' }); } catch { /* no synchronous fallback */ }
  });
  child.once('exit', (code, signal) => {
    const result = { event: 'child-exit', at: new Date().toISOString(), runId, window, exitCode: code, signal };
    try { appendFileSync(logPath, `${JSON.stringify(result)}\n`); } catch { /* child worker records its own result too */ }
    try { debug.log('loop.orchestrator', 'sim-impact-audit-child-exit', { ...result, logPath }, { level: code === 0 ? 'info' : 'error' }); }
    catch { /* the detached worker writes its own final debug event */ }
    // r3(OP #134414) 배선 1곳: 실제 생산자(child-exit 기록) 뒤 자가 치유 — 원인 분류 → 한 단계 재배치 → 배치 요청 파일 기록.
    void selfHealAfterChildExit(root, debugLogDir()); // fire-and-forget — self-heal 실패는 종료 처리를 막지 않는다
  });
  child.unref();
  return { scheduled: true, ...(child.pid ? { pid: child.pid } : {}), logPath };
}

/** COORD-HA — the production supply of `TickDeps.degradation` (config `loops.orchestrator.degradationSignal`). Shadow (the
 *  default) probes and logs what the tick would have done; only live hands the signal to the tick. */
export async function degradationDeps(node: Node, deps: { config?: () => Partial<OrchestratorLoopConfig> | undefined; root?: string;
  probe?: (root: string) => { llm: boolean; board: boolean; why: string[] } } = {}): Promise<Pick<TickDeps, 'degradation'>> {
  const mode = (deps.config ?? (() => getUserConfig().loops?.orchestrator))()?.degradationSignal ?? 'shadow';
  if (mode === 'off') return {};
  const root = deps.root ?? effectiveInstanceRoot();
  const signal = (deps.probe ?? (await import('./degradation.js')).probeDegradation)(root);
  const level = !signal.board ? 2 : !signal.llm ? 1 : 0;
  debug.log('loop.orchestrator', 'degradation-signal', { node, mode, llm: signal.llm, board: signal.board, level, why: signal.why });
  return mode === 'live' ? { degradation: () => ({ llm: signal.llm, board: signal.board }) } : {};
}

// COORD-ENTRANCE-FOLD (0.2.42 칸 · TASK-AGENT OP 디스패처) — 조율자 루프 하루 틱 생산 진입이
// tick() 을 호출하게 배선한다: 그림자 디스패치(날짜·대상 에이전트·칸·지시서 id)에서 ④ 빌더
// 같은 칸·같은 지시서 달력 기준 3일 연속을 감지하면 «셸 디스패처 은퇴» 결정 카드를 기존 결정
// 원장(DecisionLedger) 부가 형식 그대로 1장 적는다(같은 스탬프=칸+지시서 중복 방지).
// 구현 본체: src/loops/orchestrator/coordinator-shadow.ts · 완료 경계 시험: tick.test.ts.
import { tick as runCoordinatorShadowTick } from './coordinator-shadow.js';

export async function runOrchestratorCli(
  args: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string } = {},
): Promise<number> {
  const node = args[0];
  const index = args.indexOf('--window');
  // ORCH-LIVE-1008: `graph run` recipes pass no flags, so a manual/rehearsal tick picks its window through the
  // environment (`ELANOUS_ORCH_WINDOW=08 elanous graph run graphs/orchestrator/orchestrator.yaml`). The flag wins.
  const window = index < 0 ? env.ELANOUS_ORCH_WINDOW : args[index + 1];
  // A given flag (even without a value) or a set variable must name a real window — never fall back to «now».
  const windowGiven = index >= 0 || env.ELANOUS_ORCH_WINDOW !== undefined;
  if (node === 'sim-impact-audit') {
    if (!['08', '12', '18'].includes(window ?? '')) {
      console.error('orchestrator: sim-impact-audit requires --window 08|12|18');
      return 2;
    }
    try { await (await import('../../domains/standalone-log-sink.js')).registerStandaloneLogSink('orchestrator'); }
    catch { /* file log remains authoritative if debug sink setup fails */ }
    try {
      const root = env.ELANOUS_SIM_IMPACT_AUDIT_ROOT ?? effectiveInstanceRoot();
      const runId = env.ELANOUS_SIM_IMPACT_AUDIT_RUN_ID ?? `${kstDay(new Date())}-${window}-manual-audit`;
      return runSimImpactAuditWorker(window as Window, root, runId);
    } catch (error) { console.error(`orchestrator sim-impact-audit: ${String(error)}`); return 1; }
  } else if (!['intake', 'split', 'place', 'delegate', 'launch', 'reconcile', 'report'].includes(node ?? '') ||
      (windowGiven && !['08', '12', '18'].includes(window ?? ''))) {
    console.error('orchestrator: expected <intake|split|place|delegate|launch|reconcile|report> [--window 08|12|18] (or ELANOUS_ORCH_WINDOW=08|12|18)');
    return 2;
  } else {
    try {
      try { await (await import('../../domains/standalone-log-sink.js')).registerStandaloneLogSink('orchestrator'); }
      catch { /* local execution can still use the per-run file */ }
      // 관측(그림자 틱)은 본 루프를 봉쇄할 수 없다: 파손 원장 등으로 reject 하면 원인만 warn 로그로 남기고 본 노드 실행은 계속한다.
      try { await runCoordinatorShadowTick({ root: options.cwd ?? process.cwd() }); }
      catch (error) {
        try { debug.log('loop.orchestrator', 'coordinator-shadow-tick-failed', { node, error: String(error).slice(0, 200) }, { level: 'warn' }); }
        catch { /* even the diagnostic sink must not block the node */ }
      }
      await runOrchestratorNode(node as Node, { window: window as Window | undefined, ...await degradationDeps(node as Node) });
      return 0;
    } catch (error) {
      console.error(`orchestrator ${node}: ${String(error)}`);
      return 1;
    }
  }
}

if (import.meta.main) void runOrchestratorCli().then(exitCode => { process.exitCode = exitCode; });
