import { simWorldScenes, simWorldNames } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { contractRowDevice, contractSceneNames } from '../kit/goal-contract/door-address.js';
import { claimsFromHistory } from '../kit/cell-busy/index.js';
import { isDeepStrictEqual } from 'node:util';
import { parseGoalContract, type GoalContract } from '../kit/goal-contract/index.js';
import { contractMark, dropUnprovenRed, redBeforeNote, withoutRedBefore } from '../kit/goal-contract/red-before.js';
import { contractRowsState, copiedRowLine, copiedRows, type CopiedRow } from '../kit/goal-contract/copied-rows.js';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import * as store from './feature-store.js';
import { recordFact } from '../fed-state/ledger.js';
import { debug } from '../debug/log.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { parseTargetPathHintLine } from './checklist-target-path-hint.js';
import { parseEvidenceRunCommand, simEvidenceHead } from './checklist-evidence-run.js';
import { replayUpstreamCheck } from './upstream-check-replay.js';
import { parseProvenanceEvidenceLine, provenanceEvidenceLine, validateProvenance, type Provenance } from '../provenance/provenance.js';
import { messageRouteFor } from '../loops/msg-address.js';
import { resolveSeatStateRoot } from '../loops/msg-wake.js';
import { readSeatRegistry, readSeatRegistryV2, seatRegistryPath } from '../loops/seat-registry.js';
import { openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { assertNotTestWritingOps } from '../instance/test-write-guard.js';
import type { CellOrigin, DoneProof } from '../kit/principles-lint/index.js';
import { normalizeCellDataPointer, validateCellDataPointer, type CellDataPointer } from '../kit/cell-data-pointer/index.js';
import { principlesDoor } from '../kit/principles-lint/live.js';
import { countRefusal, machineCard, noteRefusal, recordRefusal, sensitiveCell } from './machine-cells.js';
import { checkAssignDoor, isNeverWork, isVacancy, liveAssignPolicy, liveCoordinator, recordAssign, type AssignRequest } from '../kit/stage-ledger/assign.js';
import { fixtureMarkerMatch, type FixtureMarkers } from '../kit/work-pull/policy.js';
export { parseTargetPathHintLine } from './checklist-target-path-hint.js';
export type { TargetPathHintLine } from './checklist-target-path-hint.js';

export type ChecklistStatus = 'green' | 'yellow' | 'red' | 'done';
export type ChecklistDisposition = 'move' | 'known-issue' | 'block';
/** `screen` = a five-surface feature cell — its evidence carries a `짝:` line (MANUAL-five-surface-parity §A). `postpub` = measured after publication, outside the pre-publication gate. */
export type ChecklistKind = 'screen' | 'postpub';
const CHECKLIST_KINDS: readonly ChecklistKind[] = ['screen', 'postpub'];
export type ChecklistDispatchKind = 'code' | 'ops' | 'measure' | 'decision' | 'umbrella';
const CHECKLIST_DISPATCH_KINDS: readonly ChecklistDispatchKind[] = ['code', 'ops', 'measure', 'decision', 'umbrella'];
/** MUST 지정 — 이 칸이 지켜야 하는 조건과 그 효과. 원장에는 `must` 이벤트(전체 값)로만 실린다. */
export interface ChecklistMust {
  version: string;
  reason: string;
  setBy: string;
  setAt: string;
  effect: string;
}
const MUST_FIELDS = ['version', 'reason', 'setBy', 'setAt', 'effect'] as const;
export interface ChecklistItem {
  id: string;
  title: string;
  status: ChecklistStatus;
  owner?: string;
  /** Latest claim for this owner. Lease expiry is evaluated at pick time. */
  claimedBy?: string;
  claimedAt?: string;
  priority?: 'P0' | 'P1' | 'P2';
  predecessors?: string[];
  deadlineVersion?: string;
  ceoMinutes?: number;
  ceoDate?: string;
  /** 다른 칸의 처리량을 올리는 칸(자율성·효율성·동시성). 없으면 가속 등급이 아니다. */
  accelerator?: true;
  /** CHECKLIST-RESERVE-MARKER — 예비 칸: `eln work next` 는 로스터 칸이 하나도 집을 수 없을 때만 준다. 없으면 로스터 칸
   *  (근거 첫 줄 «[예비 …]» 는 이 필드 전의 표시 — kit/work-pull 이 대체로 읽는다). */
  reserve?: true;
  /** 이 칸이 근거로 삼는 문서(저장소 상대 경로, 선택적으로 `#절`). 없으면 칸에 실리지 않는다. */
  refs?: string[];
  evidence?: string;
  /** Public known-issue wording, independent from the internal checklist title. */
  knownIssue?: string;
  /** What the cell is and why it exists — free text beyond the one-line title. */
  body?: string;
  /** The completion criterion: what must be observed to call this cell done. */
  doneCriterion?: string;
  /** PRINCIPLES-LINT — the structured E4 proof of done: a synthetic universe (test · ops-synthetic · sim) and its one
   *  command, or `live` (then the cell door wants an exception row). The cell door judges this field, never the criterion text. */
  doneProof?: DoneProof;
  contract?: GoalContract;
  /** CELL-DATA-POINTER — canonical paths and read/measure commands shown first by `eln work next` and TA/seat-assign cards. */
  dataPointer?: CellDataPointer;
  /** Where the cell came from — the original request wording or the origin message id. */
  source?: string;
  /** Who made the cell: the name of the machine, or `hand:<seat>`. Written once, when the cell is made; it goes along to every later board. */
  maker?: string;
  disposition?: ChecklistDisposition;
  kind?: ChecklistKind;
  /** Whether the seat dispatcher should launch a coding task. Missing in old rows means code. */
  dispatchKind?: ChecklistDispatchKind;
  /** Structured worker-selector nature traits (`칸 성격 필드`: TA vs hand-tab boolean flags). */
  nature?: Readonly<Record<string, boolean>>;
  /** MUST 지정(있으면 이 칸은 MUST 다). 원장 스키마에 must 컬럼이 없어 `must` 이벤트에서 복원한다. */
  must?: ChecklistMust;
  /** WORK-PULL-REACHES-ROSTER — the hand writing a coordinator-held cell (the coordinator stays owner). Restored from the
   *  last `writer` event since the cell's last owner change; whether it is still live is the reader's lease rule. */
  writer?: ChecklistWriter;
  updatedAt: string;
  updatedBy: string;
}
export interface ChecklistWriter { seat: string; at: string; by: string }
export interface ChecklistHistory {
  at: string;
  by: string;
  id: string;
  field: string;
  from: unknown;
  to: unknown;
  released: string;
  dev: string;
  force?: true;
  reason?: string;
  generation?: number;
}
export interface Checklist {
  version: string;
  released: string;
  dev: string;
  items: ChecklistItem[];
  history: ChecklistHistory[];
}

export type ChecklistEvidenceState = 'observed' | 'missing' | 'unmeasurable';
export type ChecklistEvidenceStageId = 'E1' | 'E3' | 'E4' | 'E5';
export interface ChecklistEvidenceStage {
  id: ChecklistEvidenceStageId;
  state: ChecklistEvidenceState;
  source: string | null;
  measuredAt: string | null;
  reason: string;
  verificationCommand?: string | null;
}
export interface ChecklistEvidenceChain {
  id: string;
  version: string;
  stages: ChecklistEvidenceStage[];
  greenEligible: boolean;
  reason: string | null;
}

/** Build a read-only, fail-closed evidence verdict. Claims are observed only when a source adapter verifies them. */
export function checklistEvidenceChain(input: {
  item: ChecklistItem;
  version: string;
  stages: readonly ChecklistEvidenceStage[];
}): ChecklistEvidenceChain {
  const required: ChecklistEvidenceStageId[] = ['E1', 'E3', 'E4', 'E5'];
  const byId = new Map(input.stages.map((stage) => [stage.id, stage]));
  const stages = required.map((id) => {
    const stage = byId.get(id);
    if (!stage) return { id, state: 'unmeasurable' as const, source: null, measuredAt: null, reason: '출처 어댑터 결과가 없다' };
    if (stage.state === 'observed' && (!stage.source?.trim() || !stage.measuredAt || !Number.isFinite(Date.parse(stage.measuredAt))))
      return { ...stage, state: 'unmeasurable' as const, reason: 'observed 판정에 유효한 출처와 측정 시각이 없다' };
    return stage;
  });
  const unresolved = stages.filter((stage) => stage.state !== 'observed');
  return {
    id: input.item.id,
    version: input.version,
    stages,
    greenEligible: unresolved.length === 0,
    reason: unresolved.length ? `${unresolved.map((stage) => `${stage.id}=${stage.state}: ${stage.reason}`).join('; ')}` : null,
  };
}

/** CHECKLIST-E4-RUN-RECEIPT — the logs.db event a cell's evidence run leaves; E4 binds it to the cell id it names. */
export const CHECKLIST_EVIDENCE_RUN_EVENT = 'checklist.evidence.run';

/**
 * The cell's «완료 경계 증거 명령: <cmd>» from its title only (the last such marker when there are several) (0.3.31 titles write it as its own «- 완료 경계 증거 명령: …» line).
 * The command runs to the end of the line or to the next «완료 경계 <이름>:» marker; a quoted «완료 경계 증거 명령» mention has no colon and is not a marker.
 */
export function checklistEvidenceCommand(title: string): string | null {
  // OP #112499: titles are append-only — a corrected «완료 경계 증거 명령:» line is appended, so the LAST one wins.
  const commands = [...title.matchAll(/(?:^|[\s·])(?:[-*]\s*)?완료 경계 증거 명령\s*[:=]\s*(.+?)(?=\s+[-*·]?\s*완료 경계 [^\s:]+(?: [^\s:]+)?\s*:|\s*$)/gmu)]
    .map((match) => match[1]?.trim()).filter((command): command is string => Boolean(command));
  return commands.at(-1) ?? null;
}

/** Done-when marker. Owners write «완료 증거 명령:» (the title form keeps «경계»). The command stops before a note
 *  paren or the next «·» field; a quoted mention without a colon is not a command. Last marker wins. */
export function doneWhenEvidenceCommand(doneCriterion: string | undefined): string | null {
  const commands = [...(doneCriterion ?? '').matchAll(/(?:^|[\s·])(?:[-*]\s*)?완료(?:\s+경계)?\s+증거\s+명령\s*[:=]\s*(\S(?:.*?\S)?)(?=\s*(?:·|\(|$))/gmu)]
    .map((match) => match[1]?.trim()).filter((command): command is string => Boolean(command));
  return commands.at(-1) ?? null;
}
/** SUPERVISORS-EXECUTE-NOT-PROPOSE (E4 noCommand): no «완료 경계 증거 명령» in the title → the done-when's declared
 *  «완료 증거 명령:», else the repo test files it names («src/…/x.test.ts») as one `bun test` (the run still applies
 *  its own allow-list) · null = the done-when names none. Prose that is not the marker is not a command. */
export function criterionEvidenceCommand(doneCriterion: string | undefined): string | null {
  const declared = doneWhenEvidenceCommand(doneCriterion);
  if (declared && !('refused' in parseEvidenceRunCommand(declared))) return declared;
  const paths = [...new Set((doneCriterion ?? '').match(/(?<![\w./-])(?:src|scripts|apps|packages)\/[\w./-]+\.test\.tsx?(?![\w-])/gu) ?? [])];
  const fallback = paths.length ? `bun test ${paths.join(' ')}` : null;
  return fallback && !('refused' in parseEvidenceRunCommand(fallback)) ? fallback : declared ?? fallback;
}
type EvidenceCommandCell = Partial<Pick<ChecklistItem, 'title' | 'doneCriterion' | 'doneProof'>>;

/** Raw execution candidate, kept so the run path can explain a refusal. */
export const evidenceCommandCandidateOf = (item: EvidenceCommandCell): string | null =>
  item.doneProof?.command || (checklistEvidenceCommand(item.title ?? '') ?? criterionEvidenceCommand(item.doneCriterion));

export type EvidenceCommandSource = 'doneProof' | 'title' | 'done-when';
/** JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK: which declaration the evidence command came from, and each one passed over
 *  (outside the allow-list) with its refusal — the run's E4 line and the butler's «missing» request name them. */
export interface EvidenceCommandResolution {
  readonly command: string | null;
  readonly source: EvidenceCommandSource | null;
  readonly refused: readonly { readonly source: EvidenceCommandSource; readonly command: string; readonly why: string }[];
}

/** Prefer an executable structured proof. Older cells still resolve their title and done-when declarations. */
export function evidenceCommandResolution(item: EvidenceCommandCell): EvidenceCommandResolution {
  const refused: { source: EvidenceCommandSource; command: string; why: string }[] = [];
  const pick = (source: EvidenceCommandSource, command: string | null): EvidenceCommandResolution | null => {
    if (!command) return null;
    const parsed = parseEvidenceRunCommand(command);
    if (!('refused' in parsed)) return { command, source, refused };
    refused.push({ source, command, why: parsed.refused });
    return null;
  };
  const proofCommand = item.doneProof?.command;
  // Contract-generated bun commands single-quote the path. Unquote only safe path tokens.
  const proof = proofCommand ? proofCommand.replace(/^(bun +test +)('[A-Za-z0-9_./-]+'(?: +'[A-Za-z0-9_./-]+')*)$/u,
    (_, prefix: string, paths: string) => prefix + paths.replaceAll("'", '')) : null;
  const chosen = pick('doneProof', proof) ?? pick('title', checklistEvidenceCommand(item.title ?? ''));
  if (chosen) return chosen;
  // the done-when's declared «완료 증거 명령:» may be refused while its named test files still run — record that refusal too
  const declared = doneWhenEvidenceCommand(item.doneCriterion);
  const fromCriterion = criterionEvidenceCommand(item.doneCriterion);
  if (declared && fromCriterion !== declared) {
    const parsed = parseEvidenceRunCommand(declared);
    if ('refused' in parsed) refused.push({ source: 'done-when', command: declared, why: parsed.refused });
  }
  return pick('done-when', fromCriterion) ?? { command: null, source: null, refused };
}

export const evidenceCommandOf = (item: EvidenceCommandCell): string | null => evidenceCommandResolution(item).command;

/** The one reason line a fallback leaves: «doneProof «X» 허용 밖(사유) → done-when 폴백» · null = the first declaration ran. */
export function evidenceFallbackNote(resolution: EvidenceCommandResolution): string | null {
  if (!resolution.refused.length) return null;
  const passed = resolution.refused.map(r => `${r.source} «${r.command}» 허용 밖(${r.why})`).join(' · ');
  return resolution.command ? `${passed} → ${resolution.source} 폴백` : `${passed} → 실행할 증거 명령 없음`;
}

/** A checklist item as a judge reads it — the judge butler's first read and its re-read before signing share this one shape,
 *  so the stored doneProof travels with the cell (JUDGE-EVIDENCE-ACCEPT-SIM-RUN). */
export function judgeCellInput(i: ChecklistItem, writerSeat?: string, marks?: store.JudgeHistoryMark | 'unread') {
  return { id: i.id, title: i.title, status: i.status, contract: i.contract, ...(contractRowsState(i, [i]).state === 'empty' ? { noRows: true } : {}), doneProof: i.doneProof, ...(i.owner ? { owner: i.owner } : {}), evidence: i.evidence ?? '', ...(i.doneCriterion !== undefined ? { doneCriterion: i.doneCriterion } : {}), ...(i.source !== undefined ? { source: i.source } : {}), ...(i.body !== undefined ? { body: i.body } : {}), updatedAt: i.updatedAt, updatedBy: i.updatedBy, ...(writerSeat ? { writerSeat } : {}), ...(marks === 'unread' ? { historyUnread: true as const } : { ...(marks?.takenBack ? { takenBack: marks.takenBack } : {}), ...(marks?.opReading ? { opReading: marks.opReading } : {}) }) };
}

/** Test runs (bun test · tsc · pregate) — the seat host refuses to execute these locally. */
export function isTestRunCommand(command: string): boolean {
  // EVIDENCE-RUN-TREE-SIM-FORM: every policy head (judging.yaml evidence_command.sim_heads) is a sim run — dispatched like `eln sim`
  if (simEvidenceHead(command)) return true;
  return /(?:^|[\s;&|(])(?:bun\s+(?:run\s+)?test|bunx?\s+tsc|tsc|npx\s+tsc|(?:\S*\/)?pregate(?:\.py)?)(?=$|[\s;&|)])/u.test(command);
}

/** Short commit form in the evidence line (git's default abbreviation is 7; 12 keeps it unambiguous across this repo's history). */
export const EVIDENCE_COMMIT_ABBREV = 12;
/**
 * The one evidence line an rc-0 evidence run appends; E4 reads runId·event·ISO 시각·host from it and binds the event to «칸 <id>».
 * «host» is the registry name of the host whose logs.db holds the event (the only «host» token on the line). A run dispatched
 * from the HQ host also names the ledger host and the commit it ran at («원장 <hq> · 실행 @<sha12>»). A run that fell back past a
 * declaration outside the allow-list ends with «· 폴백: <evidenceFallbackNote>» (JUDGE-DONEPROOF-UNSUPPORTED-FALLBACK).
 */
export function checklistEvidenceRunLine(input: { runId: string; at: string; cellId: string; command: string; host: string; ledgerHost?: string; commit?: string; cwd?: string; fallback?: string | null; universe?: string }): string {
  const dispatched = input.ledgerHost && input.commit ? ` · 원장 ${input.ledgerHost} · 실행 ${input.host} @${input.commit.slice(0, EVIDENCE_COMMIT_ABBREV)}` : '';
  // EVIDENCE-RUN-TREE-SIM-FORM: a tree-form sim command names its universe and the HEAD it ran at («universe tree @<sha>»).
  const universe = input.universe ? ` · universe ${input.universe}${input.commit ? ` @${input.commit.slice(0, EVIDENCE_COMMIT_ABBREV)}` : ''} · tree_clean=true` : '';
  // A workspace package's tests run from that package directory («cwd apps/pwa»); a root run carries no cwd token.
  const cwd = input.cwd ? ` · cwd ${input.cwd}` : '';
  const label = input.command.trimStart().startsWith('eln ') || simEvidenceHead(input.command) ? '증거 명령' : '명령';
  return `E4 test 층 — runId ${input.runId} · event: ${CHECKLIST_EVIDENCE_RUN_EVENT} · ${input.at} · host ${input.host} · 칸 ${input.cellId} · ${label}: ${input.command}${cwd} · rc 0${dispatched}${universe} (evidence run · synthetic/test)${input.fallback ? ` · 폴백: ${input.fallback}` : ''}`;
}

export function devVersion(): string {
  return (JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
}

/** The checklist version of the development tree: package.json says `0.2.18-dev.0` once a release branch is cut,
 * but the checklist only knows `0.2.18` (10-07: every server caller that passed devVersion() raw got null/throw). */
export function checklistDevVersion(version = devVersion()): string {
  return version.replace(/-dev\.\d+$/, '');
}

// MVP-A..Z are retained for checklist history compatibility; ROSTER-0.3.7 names A-D as currently active.
const MVP_CHECKLIST_SEATS = Array.from({ length: 26 }, (_, index) => `MVP-${String.fromCharCode(65 + index)}`);
const MANUAL_CHECKLIST_SEATS = new Set([...MVP_CHECKLIST_SEATS, 'MVP-*', 'NM-*', 'NT-*', 'GATE-G']);

function runtimeMessageSeats(): ReadonlySet<string> {
  const registry = readSeatRegistry(seatRegistryPath(resolveSeatStateRoot()));
  return registry.status === 'ready' ? new Set(registry.registry.seats.map(({ address }) => address)) : new Set();
}

/**
 * CHECKLIST-OWNER-HAND-SEATS (TRACE-OP-RESOURCE-OPTIMIZATION-1125 §6-2): a registered hand seat may own a cell. The v1
 * reader above misses v2 registries and seats declared only in federation.yaml, so the owner validator also takes the
 * declared federation seat set (seat registry v1|v2 ⊕ federation.yaml) — the same set seat mail trusts.
 */
function federationOwnerSeats(): ReadonlySet<string> {
  // Uncached on purpose: an owner write must see a seat the moment it is registered (and stop seeing a removed one).
  const seats = new Set<string>();
  try {
    const read = readSeatRegistryV2(seatRegistryPath(resolveSeatStateRoot()));
    if (read.status === 'ready') for (const entry of read.registry.seats) seats.add(entry.address);
  } catch { /* an unreadable registry declares nothing */ }
  try {
    const { effectiveInstanceRoot, isOperatingHouse } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const { readWorkspaceFile, dynamicHandSeatIds } = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
    const root = effectiveInstanceRoot();
    // The test universe never reads the operator's HOME declaration (same rule as seat-mail trust).
    const decl = readWorkspaceFile(process.cwd(), isOperatingHouse(root) ? homedir() : root);
    if (decl.path && decl.config) {
      for (const id of Object.keys(decl.config.seats)) seats.add(id.toUpperCase());
      for (const space of Object.values(decl.config.spaces)) for (const id of space.seats) seats.add(id.toUpperCase());
      // FEDERATION-DYNAMIC-HANDS (#41642) moved hands out of `seats:` — the live hands at the last export are declared seats too.
      for (const id of dynamicHandSeatIds(decl.config)) seats.add(id);
    }
  } catch { /* an unreadable declaration declares nothing */ }
  return seats;
}

/** A hand id matching the federation's `dynamic.hands.match` globs is a declared seat even before the next export. */
function federationDynamicHand(seat: string): boolean {
  try {
    const { effectiveInstanceRoot, isOperatingHouse } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const { readWorkspaceFile, isDynamicHandSeat } = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
    const root = effectiveInstanceRoot();
    const decl = readWorkspaceFile(process.cwd(), isOperatingHouse(root) ? homedir() : root);
    return !!(decl.path && decl.config && isDynamicHandSeat(decl.config, seat));
  } catch { return false; }
}

export function parseOwner(value: string): { seat: string; sub?: string } {
  // Match seat-registry.ts ADDRESS; the legacy wildcard branch is gated by MANUAL_CHECKLIST_SEATS.
  const match = /^([A-Z][A-Z0-9_-]{0,63}|[A-Z]{2,8}-\*)(?:\/([a-z][a-z0-9-]{0,31}))?$/.exec(value);
  const seat = match?.[1];
  const legacySeat = seat !== undefined && /^[A-Z]{2,8}(?:-[0-9]{1,8})?$/.test(seat);
  const manualSeat = seat !== undefined && MANUAL_CHECKLIST_SEATS.has(seat);
  const declaredAddress = seat !== undefined && !legacySeat && !manualSeat &&
    (messageRouteFor(seat) !== null || runtimeMessageSeats().has(seat) || federationOwnerSeats().has(seat) || federationDynamicHand(seat));
  if (!match || match[0] !== value || (!legacySeat && !manualSeat && !declaredAddress))
    throw new CliUserError(`잘못된 담당: ${value}`, '자리 이름(예: TC-1, MVP-D, MVP-*, GATE-G) 또는 자리/하위자리(예: TC/rel)');
  return match[2] ? { seat: seat!, sub: match[2] } : { seat: seat! };
}

export function ownerMatches(owner: string | undefined, filter: string): boolean {
  if (owner === undefined) return false;
  try {
    const parsed = parseOwner(owner);
    const requested = parseOwner(filter);
    return parsed.seat === requested.seat && (requested.sub === undefined || parsed.sub === requested.sub);
  } catch { return false; }
}

// The ledger event schema has no force column; decode its claim target for every checklist snapshot.
export function decodeClaimHistoryEntry<T extends ChecklistHistory>(entry: T): T {
  if (entry.field !== 'claim' || !entry.to || typeof entry.to !== 'object') return entry;
  const target = entry.to as { owner?: unknown; force?: unknown };
  return typeof target.owner === 'string' && target.force === true ? { ...entry, to: target.owner, force: true } as T : entry;
}

function decodeClaimHistory(data: Checklist): Checklist {
  const history = data.history.map(decodeClaimHistoryEntry);
  const claims = claimsFromHistory(history);
  if (!claims.size) return { ...data, history };
  const items = data.items.map(item => {
    const claim = claims.get(item.id);
    return claim && claim.seat === item.owner ? { ...item, claimedBy: claim.seat, claimedAt: claim.at } : item;
  });
  return { ...data, history, items };
}

/** A `must` event carries the whole MUST value in `to`; anything that is not five strings is not a MUST. */
function mustValue(value: unknown): ChecklistMust | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (!MUST_FIELDS.every((field) => typeof record[field] === 'string')) return null;
  return { version: record.version as string, reason: record.reason as string, setBy: record.setBy as string, setAt: record.setAt as string, effect: record.effect as string };
}

function decodeMustEntry<T extends ChecklistHistory>(entry: T): T {
  if (entry.field !== 'must') return entry;
  const must = mustValue(entry.to);
  return must ? { ...entry, to: must } as T : entry;
}

/** The ledger event schema has no must column either; the last `must` event is this cell's MUST. */
function decodeMustHistory(data: Checklist): Checklist {
  const latest = new Map<string, ChecklistMust>();
  for (const entry of data.history) {
    if (entry.field !== 'must') continue;
    const must = mustValue(entry.to);
    if (must) latest.set(entry.id, must);
  }
  if (!latest.size) return data;
  return { ...data, items: data.items.map((item) => {
    const must = latest.get(item.id);
    return must ? { ...item, must } : item;
  }) };
}

function latestMust(history: readonly ChecklistHistory[], id: string): ChecklistMust | null {
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index]!;
    if (entry.id !== id || entry.field !== 'must') continue;
    return mustValue(entry.to);
  }
  return null;
}

export function listChecklist(v: string, root?: string): Checklist {
  return decodeChecklist(root === undefined ? store.list(v) : store.list(v, undefined, undefined, root));
}

export function decodeChecklist(data: Checklist): Checklist {
  return decodeWriterHistory(decodeMustHistory(decodeClaimHistory(data)));
}

// WORK-PULL-REACHES-ROSTER — the writer of a coordinator-held cell is an event, not a column (as `must`): the last
// `writer` event since the cell's last owner change (`claim`) or status change. `to` = { seat } | null (released).
function writerOf(history: readonly ChecklistHistory[], id?: string): Map<string, ChecklistWriter> {
  const out = new Map<string, ChecklistWriter>();
  for (const entry of history) {
    if (id !== undefined && entry.id !== id) continue;
    if (entry.field === 'claim' || entry.field === 'status') { out.delete(entry.id); continue; }
    if (entry.field !== 'writer') continue;
    const to = entry.to as { seat?: unknown } | null;
    if (to && typeof to === 'object' && typeof to.seat === 'string') out.set(entry.id, { seat: to.seat, at: entry.at, by: entry.by });
    else out.delete(entry.id);
  }
  return out;
}

function changesOwnership(entry: ChecklistHistory, id: string): boolean {
  return entry.id === id && ['claim', 'owner', 'writer', 'add', 'remove', 'move', 'status'].includes(entry.field);
}

/** Ownership-affecting entries are append-only and scoped to this cell and board. */
export function ownershipRevision(history: readonly ChecklistHistory[], id: string): number {
  return history.filter((entry) => changesOwnership(entry, id)).length;
}

function decodeWriterHistory(data: Checklist): Checklist {
  const writers = writerOf(data.history);
  if (!writers.size) return data;
  return { ...data, items: data.items.map((item) => {
    const writer = writers.get(item.id);
    return writer && item.status === 'yellow' ? { ...item, writer } : item;
  }) };
}

/** WORK-STIMULUS-PULL — atomic cross-board WIP-1 check inside the same SQLite BEGIN IMMEDIATE transaction as a claim. */
export interface AtomicWipGuard {
  /** All boards to check for an active yellow cell held by the claiming hand (default: current board `v`). */
  readonly versions?: readonly string[];
  /** Cell ids already known to be waiting/parked (excluded from active WIP conflict). */
  readonly excludeCells?: readonly string[];
  /** Policy fixture markers excluded across every walked board version inside the atomic check. */
  readonly fixtureMarkers?: FixtureMarkers;
  /** Shared seats count distinct work cells, including PR-backed cells from the pull snapshot. */
  readonly sharedCapacity?: number;
  readonly knownActiveCells?: readonly string[];
  /** Coordinator-owned rows without a writer are queue entries. */
  readonly writerOnly?: boolean;
}

function findActiveWipConflict(
  targetSeatRaw: string,
  currentVersion: string,
  currentId: string,
  currentBoard: Checklist,
  readVersion: (version: string) => Checklist,
  guard: AtomicWipGuard,
): string | null {
  const target = targetSeatRaw.split('/')[0]!.trim().toUpperCase();
  if (!target) return null;
  const excluded = new Set(guard.excludeCells ?? []);
  const active = new Set(guard.knownActiveCells?.filter(id => id !== currentId && !excluded.has(id)));
  const cap = guard.sharedCapacity ?? 1;
  const versions = [...new Set([currentVersion, ...(guard.versions ?? [])])];
  for (const ver of versions) {
    let board: Checklist;
    if (ver === currentVersion) {
      board = currentBoard;
    } else {
      try { board = readVersion(ver); } catch { continue; }
    }
    const writers = writerOf(board.history);
    for (const other of board.items) {
      if (ver === currentVersion && other.id === currentId) continue;
      if (other.status !== 'yellow') continue;
      if (other.dispatchKind === 'decision' || other.dispatchKind === 'umbrella') continue;
      if (excluded.has(other.id)) continue;
      if (fixtureMarkerMatch(other, guard.fixtureMarkers)) continue;
      const holderRaw = writers.get(other.id)?.seat ?? (guard.writerOnly ? '' : other.owner ?? '');
      const holder = holderRaw.split('/')[0]!.trim().toUpperCase();
      if (holder === target) active.add(other.id);
      if (active.size >= cap) return active.values().next().value ?? null;
    }
  }
  return active.size >= cap ? active.values().next().value ?? null : null;
}

export class HandPushWipError extends CliUserError {}

/** Pushes use the same transactional holder check as work-next. SeatAssign can first return stale cells through veto. */
function guardHandPush(
  data: Checklist,
  item: Pick<ChecklistItem, 'id' | 'status' | 'dispatchKind'>,
  owner: string,
  readVersion: (version: string) => Checklist,
  request: AssignRequest,
): void {
  if (item.status !== 'yellow' || isNeverWork(item)) return;
  const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  const { poolHands } = require('../seat/hand-pool.js') as typeof import('../seat/hand-pool.js');
  const { effectiveInstanceRoot, isOperatingHouse } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const root = effectiveInstanceRoot();
  const ladder = loadFederationLadder({ home: isOperatingHouse(root) ? homedir() : root });
  const seat = owner.split('/')[0]!;
  if (!poolHands(new Set([seat]), ladder).length) return;
  const holder = findActiveWipConflict(seat, data.version, item.id, data, readVersion, {
    versions: data.dev ? [data.dev.replace(/-dev\.\d+$/, '')] : [],
    excludeCells: [item.id], // A rollover can carry the same cell on both boards.
  });
  if (!holder) return;
  const reason = `WIP-1: ${seat} already holds ${holder}; finish or return it before assigning ${item.id}`;
  recordAssign(request, 'refused', { refusal: reason });
  throw new HandPushWipError(reason);
}

/**
 * WORK-PULL-REACHES-ROSTER — compare-and-set the WRITER of a yellow cell whose owner (a coordinator) stays: succeeds only
 * when the owner is still `expectedOwner` and the current writer seat is `expectedWriter` (null = none). `to` null =
 * release. One `writer` history event (by = actor · reason) — the claim ledger every reader restores the writer from.
 */
export function setWriterIf(v: string, id: string, input: { expectedOwner: string | null; expectedWriter: string | null; to: string | null; actor: string; reason: string; wipGuard?: AtomicWipGuard; captureParkedRevision?: boolean }):
  { outcome: 'swapped' | 'lost' | 'missing'; writer: string | null; wipConflict?: string; parkedRevision?: number } {
  if (input.to !== null) parseOwner(input.to);
  let outcome: 'swapped' | 'lost' | 'missing' = 'missing';
  let writer: string | null = null;
  let priority: string | undefined;
  let wipConflict: string | undefined;
  let parkedRevision: number | undefined;
  mutate(v, (data, _otherItems, readVersion) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) return false;
    priority = item.priority;
    writer = writerOf(data.history, id).get(id)?.seat ?? null;
    if ((item.owner ?? null) !== input.expectedOwner || writer !== input.expectedWriter || item.status !== 'yellow') { outcome = 'lost'; return false; }
    if (input.to !== null && input.wipGuard) {
      const conflict = findActiveWipConflict(input.to, v, id, data, readVersion, input.wipGuard);
      if (conflict) { outcome = 'lost'; wipConflict = conflict; return false; }
    }
    const at = new Date().toISOString();
    item.updatedAt = at;
    item.updatedBy = input.actor;
    data.history.push({ at, by: input.actor, id, field: 'writer', from: writer, to: input.to === null ? null : { seat: input.to }, released: data.released, dev: data.dev, reason: input.reason });
    if (input.captureParkedRevision) parkedRevision = ownershipRevision(data.history, id);
    outcome = 'swapped';
    writer = input.to;
    return true;
  });
  debug.log('release-loop.checklist', 'set-writer', { version: v, id, expectedOwner: input.expectedOwner, expectedWriter: input.expectedWriter, to: input.to, actor: input.actor, outcome, ...(wipConflict ? { wipConflict } : {}) });
  atDoor({ version: v, cell: id, via: 'writer', field: 'writer', actor: input.actor, reason: input.reason, from: input.expectedWriter, to: input.to, ...(priority ? { priority } : {}) }, outcome);
  return { outcome, writer, ...(wipConflict ? { wipConflict } : {}), ...(parkedRevision !== undefined ? { parkedRevision } : {}) };
}

/** ASSIGN-ONE-DOOR — every writer / owner write is one request at DSP's door (kit/stage-ledger/assign · assign.yaml): request ⊕
 *  result rows, and a `vacated` event when a P0 cell's writer / hand owner empties. Fail-soft (never blocks the write). */
function atDoor(req: AssignRequest, outcome: 'swapped' | 'lost' | 'missing' | 'claimed' | 'assigned' | 'same' | 'refused'): void {
  if (outcome === 'missing') return;
  const done = outcome === 'swapped' || outcome === 'claimed' || outcome === 'assigned';
  let vacancy = false;
  let coord: ((seat: string) => boolean) | undefined;
  try { vacancy = done && isVacancy(liveAssignPolicy().policy, req, (seat) => (coord ??= liveCoordinator())(seat)); } catch { vacancy = false; }
  recordAssign(req, done ? 'done' : outcome === 'same' ? 'same' : outcome === 'refused' ? 'refused' : 'lost', { vacancy });
}

/** ASSIGN-ONE-DOOR — a PUSH that moves a hand (claim --by · seat assign) empties the hand's writer row on its other open cells of
 *  the vacancy priorities (P0): the hand cannot write two cells, and the old cell must not look held while nobody writes it
 *  (11-30 LAND-AUTHOR-ATTRIBUTION lost its writer twice). Inside the write transaction · returns the vacated requests. A pull
 *  (`work next`) never comes here — WIP 1 already handed the hand its active cell first. */
function vacateMovedWriter(data: Checklist, seat: string, id: string, actor: string): AssignRequest[] {
  const hand = seat.split('/')[0]!.trim().toUpperCase();
  let priorities: readonly string[] = ['P0'];
  try { priorities = liveAssignPolicy().policy.vacancyPriorities; } catch { /* the file's rule */ }
  const writers = writerOf(data.history);
  const out: AssignRequest[] = [];
  for (const other of data.items) {
    if (other.id === id || other.status !== 'yellow' || !priorities.includes(other.priority ?? '')) continue;
    const w = writers.get(other.id);
    if (!w || w.seat.toUpperCase() !== hand || (other.owner ?? '').split('/')[0]!.trim().toUpperCase() === hand) continue;
    const at = new Date().toISOString();
    const reason = `moved: ${hand} now on ${id} (by ${actor}) — ${other.id} writer emptied for DSP`;
    data.history.push({ at, by: actor, id: other.id, field: 'writer', from: w.seat, to: null, released: data.released, dev: data.dev, reason });
    other.updatedAt = at;
    other.updatedBy = actor;
    out.push({ version: data.version, cell: other.id, via: 'writer', field: 'writer', actor, reason, from: w.seat, to: null, ...(other.priority ? { priority: other.priority } : {}) });
  }
  return out;
}

/** Events for this id across every release, ordered by event time (then ledger sequence). */
export function checklistHistory(id: string): Array<ChecklistHistory & { version: string; seq: number }> {
  return store.history(id).map((entry) => decodeMustEntry(decodeClaimHistoryEntry(entry)));
}

/** Rename a cell id in one transaction across rows, history, PR evidence links, and predecessor references. */
export function renameItem(oldId: string, newId: string, by: string): store.RenameFeatureResult {
  return store.rename(oldId, newId, by);
}

/** Return the new id if `id` was previously renamed, or null otherwise. */
export function renamedCell(id: string, root?: string): store.FeatureRenameRecord | null {
  return store.renamedTo(id, root);
}

/** JUDGE-GREEN-PR-BINDING-LEGACY: evidence writes ⊕ the seats that held each cell, every release (one ledger read). */
export function checklistTrails(ids: readonly string[], root?: string): ReturnType<typeof store.trails> {
  return store.trails(ids, root);
}

/** Batch-read across all versions: latest take-back and OP evidence reading per cell. */
export function judgeHistoryMarks(ids: readonly string[], root?: string): ReturnType<typeof store.judgeHistoryMarks> {
  return store.judgeHistoryMarks(ids, root);
}

/** Status events in the requested window; other ledger fields never become status changes. */
export function statusChangesSince(history: readonly ChecklistHistory[], sinceIso: string): ChecklistHistory[] {
  const since = Date.parse(sinceIso);
  return history.filter((entry) => entry.field === 'status' && Date.parse(entry.at) >= since);
}

/** CELL-DEPENDS-ID: a predecessor must name a cell that exists in SOME version — this one (data.items) or any other (otherItems). */
function assertPredecessorsExist(predecessors: readonly string[] | undefined, data: Checklist, otherItems: (id: string) => store.ChecklistCollision[]): void {
  for (const id of predecessors ?? []) {
    if (data.items.some((item) => item.id === id) || otherItems(id).length) continue;
    throw new CliUserError(`없는 선행 칸: ${JSON.stringify(id).slice(1, -1)}`, '어느 판에도 없는 id 다 — release checklist status --json 으로 칸 id 를 확인한다');
  }
}

function mutate(v: string, apply: (data: Checklist, otherItems: (id: string) => store.ChecklistCollision[], readVersion: (version: string) => Checklist) => boolean): Checklist {
  // addItem/setItem/claimItem/removeItem/seedFromRoadmap/setMust reach the generation-fenced ledger write here.
  return decodeWriterHistory(decodeMustHistory(decodeClaimHistory(store.mutate(v, store.releasedVersion(), devVersion(), apply))));
}

function change(data: Checklist, id: string, field: string, from: unknown, to: unknown, by: string, at: string, reason?: string): void {
  data.history.push({ at, by, id, field, from: from ?? null, to: to ?? null, released: data.released, dev: data.dev, ...(reason ? { reason } : {}) });
  debug.log('release-loop.checklist', 'change', { version: data.version, id, field, from: from ?? null, to: to ?? null, by, ...(reason ? { reason } : {}) });
}

/** CHECKLIST-CONTRACT-AMEND — the history field of a contract revision row (from = rev N-1 · to = rev N · reason = the diff line). */
export const CONTRACT_REV_FIELD = 'contract-rev';

/** The revision number the next amendment of `id`'s contract gets — the registered contract is rev 1. */
function contractRevision(history: readonly ChecklistHistory[], id: string): number {
  return 2 + history.filter((row) => row.id === id && row.field === CONTRACT_REV_FIELD).length;
}

/** What a contract amendment changed, by row id: `core +C2 −C3 ~C1 · edges +E2 · universe ~U1 · sim ~` (only the parts that moved). */
export function contractDiffLine(before: GoalContract, after: GoalContract): string {
  const rows = (list: readonly { id: string }[] | undefined) => new Map((list ?? []).map((row) => [row.id, JSON.stringify(row)]));
  const part = (name: string, a: readonly { id: string }[] | undefined, b: readonly { id: string }[] | undefined): string | null => {
    const x = rows(a); const y = rows(b);
    const marks = [...[...y.keys()].filter((k) => !x.has(k)).map((k) => `+${k}`), ...[...x.keys()].filter((k) => !y.has(k)).map((k) => `−${k}`),
      ...[...y.keys()].filter((k) => x.has(k) && x.get(k) !== y.get(k)).map((k) => `~${k}`)];
    return marks.length ? `${name} ${marks.join(' ')}` : null;
  };
  const parts = [part('core', before.core, after.core), part('edges', before.edges, after.edges), part('universe', before.universe, after.universe),
    isDeepStrictEqual(before.sim, after.sim) ? null : 'sim ~',
    (before.goal ?? '') === (after.goal ?? '') && (before.edges_none_reason ?? '') === (after.edges_none_reason ?? '') && (before.fault_without_edge ?? '') === (after.fault_without_edge ?? '') && isDeepStrictEqual(before.proof_budget, after.proof_budget) ? null : 'meta ~',
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join(' · ') : '변화 없음';
}

const REPO_ROOT = join(import.meta.dir, '..', '..');

const PATH_TOKEN = /(?:^|[^A-Za-z0-9_.\/-])((?:(?:[A-Za-z0-9_.-]+\/)+)?[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yaml|yml|sh|py|css|html|toml|sql|rs|swift))(?![A-Za-z0-9_.\/-])/g;
function mentionedPaths(text: string): string[] {
  return [...text.matchAll(PATH_TOKEN)].map((match) => match[1]!).filter((path) => !path.split('/').includes('..'));
}

/** `docs/goal-context/03-verification-menu.md` §선택 원칙: merge SHA·타입검사는 수용선이 아니다. */
export const MERGE_OR_TYPECHECK_ONLY_REAL_WARNING = '- 완료 경계 실물: merge sha·타입검사만으로는 실물이 아니다 — docs/goal-context/03-verification-menu.md 에서 동작을 재는 방법을 고른다';
/** 통합 이력·정적 타입 상태만 말하는 낱말(조사 뗀 꼴). 이 밖의 낱말이 하나라도 있으면 실물 주장으로 본다. */
const MERGE_OR_TYPECHECK_WORD = /^(?:pr|merge|merged|머지|병합|착지|landed|land|sha|merge-sha|commit|커밋|origin|main|tsc|typecheck|type-check|typecheck-changed|타입검사|타입|검사|type|check|changed|통과|pass|passed|green|clean|errors?|error|오류|에러|없음|후|뒤|완료|확인|and|및|만|됨|된다)$/i;
const MERGE_OR_TYPECHECK_SIGNAL = /^(?:merge|merged|머지|병합|착지|landed|land|sha|merge-sha|tsc|typecheck|type-check|타입검사)$/i;
const KOREAN_PARTICLE_TAIL = /(?:했다|했음|하였다|했고|함|으로|로|이|가|은|는|을|를|와|과|에|의|만|됨|된|된다)$/u;

/** 「완료 경계 실물」 값이 merge sha·PR 착지·타입검사 낱말로만 이뤄졌나(동작 관측이 하나도 없나). */
export function isMergeOrTypecheckOnlyEvidence(value: string): boolean {
  const words = value.split(/[\s.!?。…~`'"·,⊕+()[\]:;/=|→-]+/u).map((word) => word.replace(/^#/, '')).filter(Boolean);
  if (!words.length) return false;
  let signal = false;
  for (const raw of words) {
    if (/^\d+$/.test(raw) || /^[0-9a-f]{7,40}$/i.test(raw)) continue;
    let word = raw;
    for (let strip = 0; strip < 3 && !MERGE_OR_TYPECHECK_WORD.test(word); strip++) word = word.replace(KOREAN_PARTICLE_TAIL, '');
    if (!MERGE_OR_TYPECHECK_WORD.test(word)) return false;
    if (MERGE_OR_TYPECHECK_SIGNAL.test(word)) signal = true;
  }
  return signal;
}

/** Parsed target path fragments, preserving order and raw path spelling while trimming separator whitespace. */
// parseChecklistTargetPaths lives in checklist-target-path-hint.ts (re-exported) so kit/seat-area reads it without the checklist (CHAIN-CUT-HAND-RAISE-LADDER).
export { parseChecklistTargetPaths } from './checklist-target-path-hint.js';
import { parseChecklistTargetPaths } from './checklist-target-path-hint.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

/** Shadow check at checklist authorship. Callers supply the origin/main file probe and merged-PR file reader. */
export function inspectChecklistTargetPaths(input: {
  title: string; evidence?: string; refs?: readonly string[]; dispatchKind?: ChecklistDispatchKind;
}, deps: { existsAtMain: (path: string) => boolean; objectTypeAtMain?: (path: string) => 'blob' | 'tree' | 'commit' | 'blocked-blob' | 'blocked-gitlink' | 'unavailable' | null; mergedPrFiles?: (number: number) => readonly string[] }): {
  targets: string[]; warnings: string[]; candidates: string[];
} {
  const lines = input.title.split(/\r?\n/);
  const first = /^대상 경로:\s*(.*)$/.exec(lines[0] ?? '');
  const rawTargets = parseChecklistTargetPaths(lines[0] ?? '');
  const validPath = (path: string): boolean => path.length > 0 && path.length < 4096
    && !path.startsWith('/') && !path.includes('\\') && !/[\u0000-\u001f\u007f]/u.test(path)
    && path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  const targets = [...new Set(rawTargets.filter(validPath))];
  const misplacedNewFiles = lines.slice(2).filter((line) => /^신설:\s*/.test(line));
  const rawNewFiles = lines.slice(1, 2).filter((line) => /^신설:\s*/.test(line))
    .flatMap((line) => line.slice('신설:'.length).split(' · ').map((path) => path.trim()));
  const newFiles = new Set(rawNewFiles.filter(validPath));
  const warnings: string[] = [];
  if ((input.dispatchKind ?? 'code') === 'code') {
    if (!first || !first[1]!.trim()) warnings.push('첫 줄 대상 경로가 없다');
    else if (targets.length !== rawTargets.length || targets.length === 0) warnings.push('첫 줄은 실제 파일 경로만 « · »로 구분한다');
    if (misplacedNewFiles.length) warnings.push('신설: 선언은 제목 둘째 줄에만 둔다');
    for (const path of rawNewFiles) if (!validPath(path)) warnings.push(`신설: ${path || '(빈 항목)'}: 정확한 새 파일 경로가 아니다`);
    for (const path of targets) {
      const objectType = deps.objectTypeAtMain?.(path);
      const exists = objectType ? objectType === 'blob' : deps.existsAtMain(path);
      if (objectType === 'unavailable') warnings.push(`${path}: origin/main Git 조회 실패 · 대상 검증 불가`);
      if (objectType === 'tree' || objectType === 'commit') warnings.push(`${path}: origin/main의 ${objectType === 'tree' ? '디렉터리' : 'gitlink'}는 파일 대상이 아니다`);
      if (objectType === 'blocked-blob' || objectType === 'blocked-gitlink')
        warnings.push(`${path}: origin/main의 상위 ${objectType === 'blocked-blob' ? '파일' : 'gitlink'} 아래에는 신설할 수 없다`);
      if (!exists && !newFiles.has(path)) warnings.push(`${path}: origin/main에 없는 파일 · 신설: 줄에 해당 경로 선언 필요`);
      if (exists && newFiles.has(path)) warnings.push(`${path}: 이미 있는 파일은 신설:에서 뺀다`);
    }
    for (const path of newFiles) if (!targets.includes(path)) warnings.push(`${path}: 신설: 경로가 첫 줄 대상에 없다`);
    for (const path of newFiles) {
      const objectType = deps.objectTypeAtMain?.(path);
      if (objectType === 'unavailable' && !targets.includes(path))
        warnings.push(`${path}: origin/main Git 조회 실패 · 신설 검증 불가`);
      if ((objectType === 'tree' || objectType === 'commit') && !targets.includes(path))
        warnings.push(`${path}: origin/main의 ${objectType === 'tree' ? '디렉터리' : 'gitlink'}는 신설 파일이 아니다`);
      if ((objectType === 'blocked-blob' || objectType === 'blocked-gitlink') && !targets.includes(path))
        warnings.push(`${path}: origin/main의 상위 ${objectType === 'blocked-blob' ? '파일' : 'gitlink'} 아래에는 신설할 수 없다`);
    }
    for (const label of ['코드', '실물', '증거 명령']) {
      if (!lines.some((line) => line.startsWith(`- 완료 경계 ${label}:`) && line.slice(`- 완료 경계 ${label}:`.length).trim()))
        warnings.push(`- 완료 경계 ${label}: 줄이 없다`);
    }
    const real = lines.find((line) => line.startsWith('- 완료 경계 실물:'))?.slice('- 완료 경계 실물:'.length).trim();
    if (real && isMergeOrTypecheckOnlyEvidence(real)) warnings.push(MERGE_OR_TYPECHECK_ONLY_REAL_WARNING);
  }
  if (!warnings.length) return { targets, warnings, candidates: [] };
  const sources = [input.title, input.evidence ?? '', ...(input.refs ?? [])].join('\n');
  const candidates = [...new Set(mentionedPaths(sources).filter(deps.existsAtMain))];
  for (const match of sources.matchAll(/(?:^|[^\d])#(\d{2,8})\b/g)) {
    for (const path of deps.mergedPrFiles?.(Number(match[1])) ?? []) {
      if (deps.existsAtMain(path) && !candidates.includes(path)) candidates.push(path);
    }
  }
  return { targets, warnings, candidates };
}

/** `--ref` 문서를 찾는 뿌리들 — 이 코드의 트리 ⊕ 지금 작업 디렉토리의 git 뿌리.
 *  ⭐ 설치본(`~/.local/share/elanous/current`)에는 `docs/` 가 없다 — 저장소 안에서 부른 설치본도 저장소 문서를 인용할 수 있게. */
export function refRoots(cwd = process.cwd()): string[] {
  const roots = [REPO_ROOT];
  try {
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 5_000 });
    const path = top.status === 0 ? top.stdout.trim() : '';
    if (path && !roots.includes(path)) roots.push(path);
  } catch { /* git 없음 — 코드 트리만 */ }
  return roots;
}

/** `--ref` 값 검사: 저장소 상대 경로(⊕ `#절`)이고 그 파일이 뿌리들 중 하나에 있어야 한다. 중복은 순서를 지키며 지운다. */
export function normalizeRefs(refs: readonly string[], root: string | readonly string[] = refRoots()): string[] {
  const roots = typeof root === 'string' ? [root] : root;
  const out: string[] = [];
  for (const raw of refs) {
    const ref = raw.trim();
    const path = ref.split('#')[0] ?? '';
    if (!path || isAbsolute(path) || path.split(/[\\/]/).some((part) => part === '..')) throw new CliUserError(`잘못된 문서 참조: ${raw}`, '저장소 상대 경로[#절] — 예: docs/manual/MANUAL-x.md#§1');
    let isFile = false;
    for (const base of roots) {
      try { if (statSync(join(base, path)).isFile()) { isFile = true; break; } } catch { /* 없음 */ }
    }
    if (!isFile) throw new CliUserError(`없는 문서: ${path}`, '저장소 상대 «파일» 경로로 준다(폴더는 안 된다)');
    if (!out.includes(ref)) out.push(ref);
  }
  return out;
}

/** 한 문서를 인용하는 칸 한 줄 — `release checklist refs <doc>` 의 «구현 현황» 행. */
export interface DocRefRow { version: string; id: string; title: string; status: ChecklistStatus; owner: string | null; section: string | null }

function splitRef(ref: string): { path: string; section: string | null } {
  const at = ref.indexOf('#');
  const path = (at < 0 ? ref : ref.slice(0, at)).trim().replace(/^\.\//, '');
  return { path, section: at < 0 ? null : ref.slice(at + 1) };
}

/** 읽기 전용: 칸의 refs 중 경로(`#` 앞)가 doc 의 경로와 같은 것을 행으로 낸다. doc 에 `#절`이 붙으면 그 절과 정확히 같은 ref 만. */
export function cellsReferencingDoc(doc: string, checklists: readonly Checklist[]): DocRefRow[] {
  const want = splitRef(doc.trim());
  const rows: DocRefRow[] = [];
  for (const data of checklists) {
    for (const item of data.items) {
      // 칸마다 한 행 — 같은 문서의 절을 여럿 인용해도 절을 모아 한 줄로(절 없는 인용이 섞이면 문서 전체로 본다).
      const sections: string[] = [];
      let whole = false;
      for (const ref of item.refs ?? []) {
        const got = splitRef(ref);
        if (got.path !== want.path) continue;
        if (want.section !== null && got.section !== want.section) continue;
        if (got.section === null) whole = true;
        else if (!sections.includes(got.section)) sections.push(got.section);
      }
      if (!whole && sections.length === 0) continue;
      rows.push({ version: data.version, id: item.id, title: item.title, status: item.status, owner: item.owner ?? null, section: whole ? null : sections.join(' · ') });
    }
  }
  return rows;
}

/** 문서 절과 판 칸의 `#절` 인용을 양방향으로 대조한다. 원장은 전달받은 스냅샷만 읽는다. */
export function lintDocRefs(docPath: string, docText: string, checklists: readonly Checklist[]): {
  sections: string[];
  uncoveredSections: string[];
  danglingRefs: Array<{ version: string; id: string; ref: string }>;
} {
  const path = splitRef(docPath.trim()).path;
  const sections: string[] = [];
  let fence: { marker: string; length: number } | null = null;
  for (const line of docText.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence.marker && marker.length >= fence.length && /^\s*$/.test(line.slice(line.indexOf(marker) + marker.length))) fence = null;
      continue;
    }
    if (marker) { fence = { marker: marker[0]!, length: marker.length }; continue; }
    const heading = /^ {0,3}#{2,4}[ \t]+(\S+)/.exec(line);
    if (heading) {
      const section = heading[1]!.replace(/[.:]$/, '');
      if (!sections.includes(section)) sections.push(section);
    }
  }
  const known = new Set(sections);
  const cited = new Set<string>();
  const danglingRefs: Array<{ version: string; id: string; ref: string }> = [];
  for (const data of checklists) {
    for (const item of data.items) {
      for (const ref of item.refs ?? []) {
        const got = splitRef(ref);
        if (got.path !== path || !got.section) continue;
        if (known.has(got.section)) cited.add(got.section);
        else danglingRefs.push({ version: data.version, id: item.id, ref });
      }
    }
  }
  return { sections, uncoveredSections: sections.filter((section) => !cited.has(section)), danglingRefs };
}

/** `| 판 | 칸 | 상태 | 절 | 제목 |` 마크다운 표 — 행이 없으면 머리줄 둘만. */
export function renderRefsStatus(rows: readonly DocRefRow[]): string {
  const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return ['| 판 | 칸 | 상태 | 절 | 제목 |', '| --- | --- | --- | --- | --- |', ...rows.map((row) => `| ${cell(row.version)} | ${cell(row.id)} | ${row.status} | ${cell(row.section ?? '-')} | ${cell(row.title)} |`)].join('\n');
}

export function validateCeoLoad(input: { ceoMinutes?: number; ceoDate?: string }): void {
  if (input.ceoMinutes !== undefined && (!Number.isSafeInteger(input.ceoMinutes) || input.ceoMinutes < 0)) throw new CliUserError('대표 손 분량은 0 이상의 정수 분이어야 한다');
  if (input.ceoDate !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(input.ceoDate) || !Number.isFinite(Date.parse(`${input.ceoDate}T00:00:00Z`)) || new Date(`${input.ceoDate}T00:00:00Z`).toISOString().slice(0, 10) !== input.ceoDate)) throw new CliUserError('대표 손 날짜는 YYYY-MM-DD 이어야 한다');
}

/** CHECKLIST-ID-TRIM (OP #134563) — a cell id with leading or trailing whitespace is refused outright in English, never auto-trimmed: auto-trimming would silently alias the padded id to its trimmed twin. */
function assertNoOuterWhitespaceCellId(id: string): void {
  if (id !== id.trim()) throw new CliUserError('checklist id must not carry leading or trailing whitespace', '칸 id 앞뒤 공백을 직접 없애 준다 — 자동 손질은 조용한 별칭(aliasing)이 된다');
}

export type ChecklistAddInput = { id: string; title: string; refs?: string[]; owner?: string; kind?: ChecklistKind; dispatchKind?: ChecklistDispatchKind; nature?: Readonly<Record<string, boolean>>; priority?: ChecklistItem['priority']; predecessors?: string[]; deadlineVersion?: string; ceoMinutes?: number; ceoDate?: string; accelerator?: boolean; reserve?: boolean; body?: string; doneCriterion?: string; doneProof?: DoneProof; contract?: GoalContract; dataPointer?: CellDataPointer; source?: string; disposition?: ChecklistDisposition;
  /** PRINCIPLES-LINT — who writes the cell. A generator names itself and the cell's purpose (edge-fu · e4-paper are refused
   *  at the cell door); absent = nobody said so. The cell keeps the name as `maker`. */
  origin?: CellOrigin;
  /** GOAL-CONTRACT-AT-REGISTRATION — the writer's security4 DECLARATION for a contract drafted at the door (never inferred) · not stored */
  security4?: 'none' | 'secret' | 'authz' | 'exec-approval' | 'data-loss' | 'unknown' };

function validateCellNature(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) throw new CliUserError('잘못된 칸 성격 필드(nature): 객체여야 한다');
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!k.trim() || typeof v !== 'boolean') throw new CliUserError(`잘못된 칸 성격 필드(nature.${k}): boolean 이어야 한다`);
  }
}

export function requireChecklistContract(raw: unknown, deviceRegistered?: (device: string) => boolean): GoalContract {
  const result = parseGoalContract(raw);
  if ('error' in result) throw new CliUserError(result.error, 'Supply goal-contract@1 YAML with --contract <file>');
  return settleExistingDevice(result.value, deviceRegistered);
}

/** The contract the board holds after a write: parsed, with this cell's scene under the address where it is registered now. */
export function contractAsWritten(raw: unknown, id: string): GoalContract {
  return requireChecklistContract(contractRowDevice(contractSceneNames(contractRowDevice(requireChecklistContract(raw)), id, simWorldScenes, simWorldNames())));
}

/** JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE (대표 OP 12-12 정본): the door never writes «build sim device <d>» as unbuilt work when <d>'s
 *  world is already on main — `sim.status: new` → `exists` and the reserved C0 row keeps its place as a SETTLED row (proof status
 *  exists · the judge settles it from the registered world · it still carries the sim slot of a test-only contract). Only a device
 *  with no world stays «new» — that cell builds it. Stored rows are not rewritten; the judge reads them the same way at judge time. */
export function settleExistingDevice(contract: GoalContract, deviceRegistered?: (device: string) => boolean): GoalContract {
  if (contract.sim?.status !== 'new') return contract;
  const { device } = contract.sim;
  const registered = deviceRegistered ?? ((d: string) => {
    const { deviceWorldRegistered } = require('../kit/requirement-judge/sim-evidence.js') as typeof import('../kit/requirement-judge/sim-evidence.js');
    return deviceWorldRegistered(d);
  });
  if (!registered(device)) return contract;
  return {
    ...contract, sim: { ...contract.sim, status: 'exists' },
    core: contract.core.map(row => row.id === 'C0' && row.proof.kind === 'sim' && row.proof.ref === `${device}/BUILD-SIM-DEVICE`
      ? { ...row, proof: { ...row.proof, status: 'exists' as const } } : row),
  };
}

/** PRINCIPLES-LINT — a doneProof value is { universe, command } strings (the universe vocabulary is the policy's). */
function validateDoneProof(value: unknown): void {
  if (value === undefined || value === null) return;
  const v = value as Record<string, unknown>;
  if (typeof v !== 'object' || typeof v.universe !== 'string' || !v.universe.trim() || typeof v.command !== 'string')
    throw new CliUserError('잘못된 완료 증명: { universe, command }', '--proof-universe test|ops-synthetic|sim --proof-command <명령>');
}

/** PRINCIPLES-LINT cell door — the one principles checker on a cell write (refuse = throws with the fix line). Every store
 *  write of a new cell (addItem · addItems · every generator) and of a done-when change (setItem*) passes it; retitle calls it
 *  with the cell as it stands. Rollover copies are not new cells and do not pass it. */
export function cellDoor(input: Pick<ChecklistAddInput, 'id' | 'owner' | 'kind' | 'dispatchKind' | 'doneCriterion' | 'doneProof' | 'contract' | 'title' | 'body' | 'origin' | 'disposition'> & { existingCard?: boolean }, op: 'add' | 'set' = 'add'): void {
  const doneProof = input.doneProof ?? (input.contract?.core[0] ? contractCompletion(input.contract).doneProof : undefined);
  // A pinned draft can record an unproven finding, but still goes through the owner, paper-cell and contract checks.
  const stages = op === 'set' ? ['cell-door', 'cell-set'] as const
    : input.disposition === 'block' && !input.contract && !doneProof ? ['cell-door'] as const
    : ['cell-door', 'cell-add'] as const;
  principlesDoor(stages, { subject: 'cell', id: input.id, contract: input.contract, doneCriterion: input.doneCriterion, existingCard: input.existingCard, targetPaths: parseChecklistTargetPaths(input.title), body: input.body, goalText: [input.title, input.body, input.doneCriterion].filter(Boolean).join('\n'), ...(input.owner !== undefined ? { owner: input.owner } : {}), ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.dispatchKind !== undefined ? { dispatchKind: input.dispatchKind } : {}), ...(doneProof ? { doneProof } : {}), ...(input.origin ? { origin: input.origin } : {}) });
}

/** Content fields (body · done criterion · source) are free text; an empty or whitespace-only value is not stored. */
function contentText(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new CliUserError(`${label} 은 문자열이어야 한다`);
  return value.trim() ? value : undefined;
}

/** Row-local checks (no ledger read). Returns the normalized refs. `door: false` = a copy (rollover), not a new cell. */
function validateAddInput(input: ChecklistAddInput, door = true): string[] | undefined {
  if (typeof input.id !== 'string' || !input.id.trim()) throw new CliUserError('칸 id 가 비었다');
  assertNoOuterWhitespaceCellId(input.id);
  if (typeof input.title !== 'string' || !input.title.trim()) throw new CliUserError('칸 제목이 비었다');
  if (input.kind !== undefined && !CHECKLIST_KINDS.includes(input.kind)) throw new CliUserError(`잘못된 종류: ${input.kind}`, 'screen|postpub');
  if (input.dispatchKind !== undefined && !CHECKLIST_DISPATCH_KINDS.includes(input.dispatchKind)) throw new CliUserError(`잘못된 발사 종류: ${input.dispatchKind}`, 'code|ops|measure|decision|umbrella');
  if (input.owner !== undefined) parseOwner(input.owner);
  if (input.priority !== undefined && !['P0', 'P1', 'P2'].includes(input.priority)) throw new CliUserError(`잘못된 우선순위: ${input.priority}`);
  if (input.predecessors !== undefined && (!Array.isArray(input.predecessors) || input.predecessors.some((p) => typeof p !== 'string' || !p.trim() || p === input.id))) throw new CliUserError('잘못된 선행 칸');
  if (input.deadlineVersion !== undefined) store.validateVersion(input.deadlineVersion);
  if (input.accelerator !== undefined && input.accelerator !== true) throw new CliUserError('가속 등급은 true 이거나 생략한다');
  if (input.reserve !== undefined && input.reserve !== true) throw new CliUserError('예비 표시는 true 이거나 생략한다');
  if (input.refs !== undefined && (!Array.isArray(input.refs) || input.refs.some((ref) => typeof ref !== 'string'))) throw new CliUserError('잘못된 근거 문서 목록');
  contentText(input.body, 'body'); contentText(input.doneCriterion, 'done'); contentText(input.source, 'source');
  validateCeoLoad(input);
  validateDoneProof(input.doneProof);
  if (input.contract !== undefined) requireChecklistContract(input.contract);
  if (input.disposition !== undefined && !['move', 'known-issue', 'block'].includes(input.disposition)) throw new CliUserError(`잘못된 처분: ${input.disposition}`);
  validateCellNature(input.nature);
  validateCellDataPointer(input.dataPointer);
  if (door) cellDoor(input);
  return input.refs !== undefined && input.refs.length ? normalizeRefs(input.refs) : undefined;
}

/** The legacy (doneCriterion, doneProof) pair projected from a contract. The one doneProof runs core[0]'s proof, so the
 *  criterion names only the core claims that proof covers (same kind ⊕ ref) — a core with its own proof stays in the cell's
 *  `contract` (the settlement reads every core there) instead of riding on core[0]'s run. */
function contractCompletion(contract: GoalContract): { doneCriterion: string; doneProof: DoneProof } {
  // the reserved C0 «build sim device» row (a new device) is not the work's completion — project the first real core row
  const lead = contract.core.find(row => !(row.id === 'C0' && row.proof.ref.endsWith('/BUILD-SIM-DEVICE'))) ?? contract.core[0]!;
  const { kind, ref, command } = lead.proof;
  const quoted = "'" + ref.replaceAll("'", "'\"'\"'") + "'";
  const covered = contract.core.filter(row => row.proof.kind === kind && row.proof.ref === ref && row.proof.command === command);
  const own = contract.core.length - covered.length;
  return {
    doneCriterion: covered.map(row => row.claim).join(' · ') + (own ? ` (+${own} core with its own proof in contract)` : ''),
    doneProof: kind === 'synthetic' ? { universe: 'ops-synthetic', command: command ?? ref }
      : kind === 'test' ? { universe: 'test', command: command ?? `bun test ${quoted}` }
        : { universe: 'sim', command: command ?? `eln sim run ${quoted}` },
  };
}

/** «unnamed» = a writer in the code that did not say who it is: it shows in `checklist makers` and is given a name there. */
const makerOf = (origin: CellOrigin | undefined, by: string): string => origin?.by === 'generator' ? origin.generator : `${origin ? 'hand' : 'unnamed'}:${by}`;

function buildAddedItem(input: ChecklistAddInput, refs: string[] | undefined, by: string, at: string): ChecklistItem {
  const parsed = input.contract === undefined ? undefined : parseGoalContract(input.contract);
  const complete = parsed && 'value' in parsed && !parsed.legacy && !parsed.incomplete?.length;
  const programmatic = input.origin?.by === 'generator'
    || (input.origin?.by === 'hand' && input.origin.via !== undefined && input.origin.via !== 'cli');
  const disposition = programmatic && !complete ? 'block' : input.disposition;
  if (input.contract) {
    const contract = contractAsWritten(input.contract, input.id);
    input = { ...contractCompletion(contract), ...input, contract };
  }
  const body = contentText(input.body, 'body'), doneCriterion = contentText(input.doneCriterion, 'done'), source = contentText(input.source, 'source');
  return { id: input.id, title: input.title, status: 'yellow', maker: makerOf(input.origin, by), ...(disposition ? { disposition } : {}), ...(input.owner !== undefined ? { owner: input.owner } : {}), ...(input.kind !== undefined ? { kind: input.kind } : {}), ...(input.dispatchKind !== undefined ? { dispatchKind: input.dispatchKind } : {}), ...(input.nature ? { nature: { ...input.nature } } : {}), ...(input.priority !== undefined ? { priority: input.priority } : {}), ...(input.predecessors !== undefined ? { predecessors: input.predecessors } : {}), ...(input.deadlineVersion !== undefined ? { deadlineVersion: input.deadlineVersion } : {}), ...(input.ceoMinutes !== undefined ? { ceoMinutes: input.ceoMinutes } : {}), ...(input.ceoDate !== undefined ? { ceoDate: input.ceoDate } : {}), ...(input.accelerator === true ? { accelerator: true as const } : {}), ...(input.reserve === true ? { reserve: true as const } : {}), ...(refs ? { refs } : {}), ...(body !== undefined ? { body } : {}), ...(doneCriterion !== undefined ? { doneCriterion } : {}), ...(input.doneProof ? { doneProof: { universe: input.doneProof.universe.trim(), command: input.doneProof.command } } : {}), ...(input.contract ? { contract: input.contract } : {}), ...(input.dataPointer ? { dataPointer: normalizeCellDataPointer(input.dataPointer) } : {}), ...(source !== undefined ? { source } : {}), updatedAt: at, updatedBy: by };
}

/** GOAL-CONTRACT-AT-REGISTRATION — a new code cell without a contract gets a goal-contract@1 drafted at the door from its own fields
 *  (src/kit/contract-intake) when the writer DECLARES security4 (`security4` · never inferred — OP 12-17 fail-closed) · otherwise the
 *  door's refusal names why (needs-contract: <reason> · e.g. «security4 미선언 — 초안 준비됨»). Rollover copies never pass here.
 *  Returns the input to validate (the same object when untouched). */
export function draftContractAtDoor(input: ChecklistAddInput): { input: ChecklistAddInput; needs?: string } {
  if (input.contract !== undefined || typeof input.id !== 'string' || typeof input.title !== 'string') return { input };
  const intake = require('../kit/contract-intake/draft.js') as typeof import('../kit/contract-intake/draft.js');
  if (!intake.isCodeCell(input)) return { input };
  const { loadCellDoorPolicy } = require('../kit/cell-door/index.js') as typeof import('../kit/cell-door/index.js');
  const d = intake.draftCellContract(input, loadCellDoorPolicy(), input.security4);
  if (d.outcome !== 'drafted') return { input, needs: d.reason };
  const mark = intake.draftMark(d.scene, d.security4);
  return { input: { ...input, contract: d.contract, doneProof: input.doneProof ?? d.doneProof, source: input.source?.trim() ? `${input.source}\n${mark}` : mark } };
}

/** Validate a drafted row: only the contract refusal is annotated with needs-contract (the same error object · its type and findings
 *  stay) — every other input error reads as before. */
function validateDrafted(drafted: { input: ChecklistAddInput; needs?: string }): string[] | undefined {
  try { return validateAddInput(drafted.input); }
  catch (error) {
    const findings = (error as { findings?: ReadonlyArray<{ rule?: string }> } | null)?.findings;
    if (drafted.needs && error instanceof Error && findings?.some(f => f.rule === 'core-edge-proof')) error.message = `${error.message}\nneeds-contract: ${drafted.needs}`;
    throw error;
  }
}

// Roster recovery uses the same validation and item builder inside its fenced batch.
export function recoveredRosterItem(id: string, title: string, body: string, by: string, at: string): ChecklistItem {
  const input: ChecklistAddInput = { id, title, body, source: 'roster-reconcile', disposition: 'block',
    dispatchKind: 'decision', origin: { by: 'generator', generator: 'roster-reconcile', purpose: 'work' } };
  return buildAddedItem(input, validateAddInput(input), by, at);
}

/** COPIED-ROWS-DOOR (12-23: 80% of the day's new cells came in with a row that other cells already had). A hand fixes its row and adds the
 *  cell again, also when the row was drafted by a machine: three cells with one draft say nothing about any of them. A generator is never
 *  refused: its cell may be the only record of a failure, and the graph asks for its rows before work. */
function refuseCopiedRows(input: ChecklistAddInput, board: readonly ChecklistItem[], copies?: CopiedRow[]): void {
  if (input.origin?.by !== 'hand' || !input.contract) return;
  // The claim counts here too: `contractRowsState` leaves it out because a rewrite of rows cannot change it.
  const rows = (copies ?? copiedRows([...board.filter(c => c.id !== input.id), input])).filter(r => r.cells.includes(input.id));
  if (rows.length) throw new CliUserError(rows.map(r => copiedRowLine({ ...r, cells: [input.id, ...r.cells.filter(c => c !== input.id)] })).join('\n'));
}

/** Every way in which this door turns a machine's cell away is counted under its writer: many writers swallow the error or note it where nobody looks (12-31). */
export function addItem(v: string, raw: ChecklistAddInput, options: { allowDuplicateId?: boolean } = {}): Checklist {
  const input = machineCard(raw);
  return countRefusal(v, input, () => addOne(v, input, options));
}

function addOne(v: string, raw: ChecklistAddInput, options: { allowDuplicateId?: boolean }): Checklist {
  const drafted = draftContractAtDoor(raw);
  let input = drafted.input, joined: string | undefined;
  const refs = validateDrafted(drafted);
  const board = mutate(v, (data, otherItems) => {
    if (data.items.some((item) => item.id === input.id)) throw new CliUserError(`이미 있는 칸: ${input.id}`, 'set <id> 로 고친다');
    const collisions = otherItems(input.id);
    if (collisions.length) {
      const displayedId = JSON.stringify(input.id).slice(1, -1);
      console.error(`⚠ 중복 id: ${displayedId} — ${collisions.map((item) => `${item.version} · 담당 ${JSON.stringify(item.owner ?? '-').slice(1, -1)} · ${item.title.replace(/\s+/g, ' ').slice(0, 40)}`).join(' / ')}`);
      if (!options.allowDuplicateId) throw new CliUserError(`다른 판에 이미 있는 칸: ${displayedId}`, '--allow-duplicate-id 로 허용');
    }
    assertPredecessorsExist(input.predecessors, data, otherItems);
    if (input.origin?.by === 'hand' && input.contract?.fault_without_edge) throw new CliUserError(`${input.id}: a new cell names its edge`, 'Only `release checklist rows` may take the edge away, for a cell made from a recorded failure');
    if (input.contract) {
      const { contract, cuts } = dropUnprovenRed(input.id, input.contract, data.items);
      if (cuts.length) { console.error(`ℹ ${redBeforeNote(input.id, cuts)}`); input = { ...input, contract }; }
    }
    if (contractRowsState(input, []).state !== 'drafted') refuseCopiedRows(input, data.items);
    const by = process.env.ELANOUS_TRACK || 'cli';
    const at = new Date().toISOString();
    joined = input.origin?.by === 'generator' && input.contract ? firstOfCopied(data.items, input, copiedRows([...data.items, input])) : undefined;
    if (joined) { writeSeenAgain(data, joined, input, by, at); return true; }
    const item = buildAddedItem(input, refs, by, at);
    data.items.push(item);
    change(data, item.id, 'add', null, item, by, at);
    return true;
  });
  if (joined) throw new CliUserError(joinedLine(input.id, joined));
  return board;
}

/** A machine's cell with the rows of another open cell is no second cell: it is one row in the history of the first, with what was seen (DIRECTOR 12-31). It is
 *  never written into the evidence: the numbers there are read as the cell's own pull requests, and a failure often names another one. When no such cell is
 *  open, it is the only record of its failure and stands for itself; so does every cell about money, secrets, permissions, deletion or customers. The stock
 *  sentences of our writers (`stockEdge`) are shared by many and join nothing. */
export const SEEN_AGAIN_FIELD = 'seen-again';
function firstOfCopied(board: readonly Pick<ChecklistItem, 'id' | 'status'>[], input: ChecklistAddInput, copies: readonly CopiedRow[]): string | undefined {
  if (input.origin?.by !== 'generator' || input.dispatchKind === 'decision' || !input.contract || sensitiveCell(input)) return undefined;
  const { stockEdge } = require('./amend-rows.js') as typeof import('./amend-rows.js');
  const shared = copies.filter(row => row.cells.includes(input.id) && !stockEdge(row.text));
  return board.find(item => item.id !== input.id && (item.status === 'yellow' || item.status === 'red') && shared.some(row => row.cells.includes(item.id)))?.id;
}
function writeSeenAgain(data: Checklist, first: string, input: ChecklistAddInput, by: string, at: string): void {
  if (!data.history.some(row => row.id === first && row.field === SEEN_AGAIN_FIELD && row.to === input.id))
    change(data, first, SEEN_AGAIN_FIELD, null, input.id, by, at, `${input.origin?.by === 'generator' ? input.origin.generator : ''}: ${[input.title, input.body].filter(Boolean).join(' - ').replace(/\s+/gu, ' ').slice(0, 400)}`); // not-policy: length of one line
}
const joinedLine = (id: string, first: string): string => `${id}: the same rows stand at the open cell ${first}; it stands in its history as «seen again»`;

/** Keep the next board's verdict and ownership. Only unresolved work inherits urgency. */
export function mergeRolloverEvidence(target: ChecklistItem, source: ChecklistItem) {
  const refs = [...new Set([...(target.refs ?? []), ...(source.refs ?? [])])];
  const lines = new Set(target.evidence?.split('\n'));
  const extra = (source.evidence?.split('\n') ?? []).filter(line => {
    if (lines.has(line)) return false;
    lines.add(line);
    return true;
  });
  const evidence = extra.length ? [...(target.evidence === undefined ? [] : [target.evidence]), ...extra].join('\n') : target.evidence;
  const priority = target.status !== 'done' && target.status !== 'green' && source.priority
    && (!target.priority || source.priority < target.priority) ? source.priority : target.priority;
  return { extra, merged: { evidence, refs: refs.length ? refs : undefined, priority } };
}

/** Copy yellow work in one fenced transaction. Never alter either the source verdict or an existing target. */
export function rolloverYellowAtCut(from: string, to: string): string[] {
  const copied: string[] = [];
  store.mutate(to, store.releasedVersion(), devVersion(), (target, _otherItems, readVersion) => {
    const source = readVersion(from);
    const marker = `[rollover:${from}]`;
    const open = source.items.filter(item => item.status === 'yellow');
    const writers = writerOf(source.history);
    for (const item of open) {
      const existing = target.items.find(row => row.id === item.id);
      if (existing && !existing.source?.startsWith(`${marker}\n`))
        throw new CliUserError(`이월 충돌: ${item.id} · ${to}`);
    }
    const by = process.env.ELANOUS_TRACK || 'cli';
    const at = new Date().toISOString();
    for (const item of open) {
      if (target.items.some(row => row.id === item.id)) continue;
      const input: ChecklistAddInput = {
        id: item.id, title: item.title, owner: item.owner, priority: item.priority,
        kind: item.kind, dispatchKind: item.dispatchKind, predecessors: item.predecessors,
        deadlineVersion: item.deadlineVersion, ceoMinutes: item.ceoMinutes, ceoDate: item.ceoDate,
        accelerator: item.accelerator, reserve: item.reserve, refs: item.refs, doneCriterion: item.doneCriterion, doneProof: item.doneProof, contract: item.contract, ...(item.dataPointer ? { dataPointer: item.dataPointer } : {}),
        source: `${marker}\n${item.source ?? ''}`, ...(item.disposition === 'block' ? { disposition: item.disposition } : {}),
        body: [item.body, item.evidence ? `이전 판 ${from} 근거 (참고):\n${item.evidence}` : undefined].filter(Boolean).join('\n\n') || undefined,
      };
      const added = buildAddedItem(input, validateAddInput(input, false), by, at);
      target.items.push(added);
      change(target, added.id, 'add', null, added, by, at);
      const writer = writers.get(item.id);
      // Always append a boundary, even for no writer: older target history may belong to a former assignment.
      target.history.push({ at: writer?.at ?? at, by: writer?.by ?? by, id: added.id, field: 'writer', from: null,
        to: writer ? { seat: writer.seat } : null, released: target.released, dev: target.dev, reason: `carry writer from ${from}` });
      copied.push(added.id);
    }
    return copied.length > 0;
  });
  return copied;
}

/** One rejected row of a bulk add: its 1-based position in the input, its id (if any) and every reason. */
export interface ChecklistBulkAddError { row: number; id: string | null; errors: string[] }
export interface ChecklistBulkAddResult { version: string; dryRun: boolean; added: ChecklistItem[]; /** machine rows that stand in the history of an open cell instead */ joined: { id: string; into: string }[]; errors: ChecklistBulkAddError[]; copied: CopiedRow[]; checklist?: Checklist }

/**
 * CHECKLIST-BULK-ADD — validate every row first (row-local checks, then ledger checks: same-version duplicate,
 * other-version collision, predecessors that exist in the ledger or earlier/later in the same batch), then add them all
 * in ONE ledger transaction. Any bad row → nothing is written and every bad row is reported. `dryRun` writes nothing.
 */
export function addItems(v: string, raws: readonly ChecklistAddInput[], options: { allowDuplicateId?: boolean; dryRun?: boolean } = {}): ChecklistBulkAddResult {
  const inputs = raws.map(machineCard);
  if (options.dryRun) return addMany(v, inputs, options);
  let result: ChecklistBulkAddResult;
  try { result = addMany(v, inputs, options); }
  catch (error) { for (const input of inputs) noteRefusal(v, input, error); throw error; }
  // One bad row keeps the whole list off the board, so the good rows beside it are turned away as well.
  const bad = result.errors[0];
  if (bad) inputs.forEach((input, i) => noteRefusal(v, input, result.errors.find(e => e.row === i + 1)?.errors.join('\n') ?? `the list was refused for row ${bad.row}: ${bad.errors[0]}`));
  return result;
}

function addMany(v: string, inputs: readonly ChecklistAddInput[], options: { allowDuplicateId?: boolean; dryRun?: boolean }): ChecklistBulkAddResult {
  if (!inputs.length) throw new CliUserError('추가할 칸이 없다');
  const errors = new Map<number, ChecklistBulkAddError>();
  const fail = (index: number, message: string) => {
    const id = typeof inputs[index]!.id === 'string' ? inputs[index]!.id : null;
    const entry = errors.get(index) ?? { row: index + 1, id, errors: [] };
    entry.errors.push(message);
    errors.set(index, entry);
  };
  // GOAL-CONTRACT-AT-REGISTRATION: each row drafts once at the door — the drafted row is the one validated AND stored; a draft that
  // throws is that row's error (never swallowed)
  const drafts = inputs.map((input, index) => {
    try { return draftContractAtDoor(input); } catch (error) { fail(index, error instanceof Error ? error.message : String(error)); return null; }
  });
  inputs = drafts.map((d, index) => d?.input ?? inputs[index]!);
  const refs = inputs.map((_input, index) => {
    const d = drafts[index];
    if (!d) return undefined;
    try { if (d.input.contract) contractRowDevice(requireChecklistContract(d.input.contract)); return validateDrafted(d); } catch (error) { fail(index, error instanceof Error ? error.message : String(error)); return undefined; }
  });
  const copied = copiedRows(inputs);
  const firstRow = new Map<string, number>();
  inputs.forEach((input, index) => {
    if (typeof input.id !== 'string') return;
    const first = firstRow.get(input.id);
    if (first === undefined) firstRow.set(input.id, index);
    else fail(index, `같은 파일에 이미 있는 id: ${input.id} (행 ${first + 1})`);
  });
  const by = process.env.ELANOUS_TRACK || 'cli';
  const at = new Date().toISOString();
  const added: ChecklistItem[] = [], joined: [ChecklistAddInput, string][] = [];
  const batchIds = new Set(inputs.map((input) => input.id));
  let invalid = false;
  const checklist = mutate(v, (data, otherItems) => {
    inputs.forEach((input, index) => {
      if (typeof input.id !== 'string' || !input.id.trim()) return;
      if (data.items.some((item) => item.id === input.id)) fail(index, `이미 있는 칸: ${input.id} — set <id> 로 고친다`);
      const collisions = otherItems(input.id);
      if (collisions.length && !options.allowDuplicateId) fail(index, `다른 판에 이미 있는 칸: ${input.id} (${collisions.map((item) => item.version).join(', ')}) — --allow-duplicate-id 로 허용`);
      for (const predecessor of Array.isArray(input.predecessors) ? input.predecessors : []) {
        if (batchIds.has(predecessor) || data.items.some((item) => item.id === predecessor) || otherItems(predecessor).length) continue;
        fail(index, `없는 선행 칸: ${predecessor}`);
      }
    });
    // The same rule as for one cell: 12-30, six cells of one file kept «The change is taken out again» because only the single door asked for the recorded red.
    inputs = inputs.map((input, index) => {
      if (!input.contract || errors.has(index)) return input;
      const { contract, cuts } = dropUnprovenRed(input.id, input.contract, [...data.items, ...inputs.slice(0, index).map(earlier => ({ id: earlier.id, status: 'yellow', contract: earlier.contract }))]);
      if (!cuts.length) return input;
      console.error(`ℹ ${redBeforeNote(input.id, cuts)}`);
      return { ...input, contract };
    });
    const copies = copiedRows([...data.items, ...inputs]);
    inputs.forEach((input, index) => {
      try { refuseCopiedRows(input, data.items, copies); } catch (error) { fail(index, (error as Error).message); }
    });
    if (errors.size) { invalid = true; return false; }
    const board: Pick<ChecklistItem, 'id' | 'status'>[] = [...data.items], into = new Map<string, string>();
    for (const input of inputs) {
      const first = firstOfCopied(board, input, copies);
      if (!first) { board.push({ id: input.id, status: 'yellow' }); continue; }
      into.set(input.id, first); joined.push([input, first]);
    }
    inputs.forEach((raw, index) => {
      if (into.has(raw.id)) return;
      // What waits for a joined cell waits for the one that carries it on.
      const input = raw.predecessors?.some(id => into.has(id)) ? { ...raw, predecessors: [...new Set(raw.predecessors.map(id => into.get(id) ?? id))].filter(id => id !== raw.id) } : raw;
      const item = buildAddedItem(input, refs[index], by, at);
      added.push(item);
      if (options.dryRun) return;
      data.items.push(item);
      change(data, item.id, 'add', null, item, by, at);
    });
    if (!options.dryRun) for (const [input, first] of joined) writeSeenAgain(data, first, input, by, at);
    return !options.dryRun;
  });
  const rows = [...errors.values()].sort((a, b) => a.row - b.row);
  if (invalid) return { version: v, dryRun: Boolean(options.dryRun), added: [], joined: [], errors: rows, copied };
  for (const [input, first] of joined) { if (!options.dryRun) recordRefusal(v, input, joinedLine(input.id, first)); console.error(`ℹ ${options.dryRun ? `it would not be added: the same rows stand at the open cell ${first} · ${input.id}` : joinedLine(input.id, first)}`); }
  debug.log('release-loop.checklist', options.dryRun ? 'bulk-add-dry-run' : 'bulk-add', { version: v, count: added.length, by, copied });
  return { version: v, dryRun: Boolean(options.dryRun), added, joined: joined.map(([input, into]) => ({ id: input.id, into })), errors: [], copied, ...(options.dryRun ? {} : { checklist }) };
}

/** Parse a bulk-add file: JSONL (one object per line) or a Markdown table whose header names the row fields. */
export function parseChecklistBulkFile(text: string, format?: 'jsonl' | 'md'): ChecklistAddInput[] {
  const lines = text.split(/\r?\n/);
  const firstLine = lines.find((line) => line.trim())?.trim() ?? '';
  const detected = format ?? (firstLine.startsWith('{') ? 'jsonl' : lines.some((line) => line.trim().startsWith('|')) ? 'md' : undefined);
  if (!detected) throw new CliUserError('파일 형식을 알 수 없다', 'JSONL(한 줄에 객체 하나) 또는 | id | title | … | 마크다운 표');
  return detected === 'jsonl' ? parseBulkJsonl(lines) : parseBulkMarkdown(lines);
}

const BULK_FIELDS = ['id', 'title', 'priority', 'owner', 'body', 'done', 'source', 'refs', 'deadline-version', 'accelerator', 'predecessors', 'kind', 'proof-universe', 'proof-command', 'contract'] as const;
type BulkField = typeof BULK_FIELDS[number];
const BULK_FIELD_ALIASES: Record<string, BulkField> = { proofuniverse: 'proof-universe', proof_universe: 'proof-universe', proofcommand: 'proof-command', proof_command: 'proof-command', deadlineversion: 'deadline-version', deadline_version: 'deadline-version', ref: 'refs', predecessor: 'predecessors', donecriterion: 'done' };

function bulkField(name: string, where: string): BulkField {
  const key = name.trim().toLowerCase();
  const field = (BULK_FIELDS as readonly string[]).includes(key) ? key as BulkField : BULK_FIELD_ALIASES[key];
  if (!field) throw new CliUserError(`${where}: 모르는 필드 «${name}»`, BULK_FIELDS.join(' · '));
  return field;
}

function bulkRow(values: Partial<Record<BulkField, unknown>>, where: string): ChecklistAddInput {
  const text = (field: BulkField): string | undefined => {
    const value = values[field];
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string') throw new CliUserError(`${where}: ${field} 는 문자열이어야 한다`);
    return value;
  };
  const list = (field: BulkField): string[] | undefined => {
    const value = values[field];
    if (value === undefined || value === null || value === '') return undefined;
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string') return value.split(',').map((part) => part.trim()).filter(Boolean);
    throw new CliUserError(`${where}: ${field} 는 목록이어야 한다`);
  };
  const accelerator = values.accelerator;
  let accel: boolean | undefined;
  if (accelerator === true || (typeof accelerator === 'string' && /^(true|yes|y|1|o|✓|✔)$/i.test(accelerator.trim()))) accel = true;
  else if (accelerator === undefined || accelerator === null || accelerator === false || (typeof accelerator === 'string' && /^(|false|no|n|0|-|x)$/i.test(accelerator.trim()))) accel = undefined;
  else throw new CliUserError(`${where}: accelerator 는 true/false 다`);
  const contract = values.contract === undefined ? undefined : requireChecklistContract(values.contract);
  const kind = text('kind');
  const dispatchKind = kind && !['screen', 'postpub'].includes(kind) ? kind as ChecklistDispatchKind : undefined;
  return {
    id: values.id as string, title: values.title as string,
    ...(contract ? { contract } : {}),
    ...(text('priority') !== undefined ? { priority: text('priority') as ChecklistItem['priority'] } : {}),
    ...(text('owner') !== undefined ? { owner: text('owner') } : {}),
    ...(values.body !== undefined && values.body !== null && values.body !== '' ? { body: values.body as string } : {}),
    ...(values.done !== undefined && values.done !== null && values.done !== '' ? { doneCriterion: values.done as string } : {}),
    ...(values.source !== undefined && values.source !== null && values.source !== '' ? { source: values.source as string } : {}),
    ...(list('refs') !== undefined ? { refs: list('refs') } : {}),
    ...(list('predecessors') !== undefined ? { predecessors: list('predecessors') } : {}),
    ...(text('deadline-version') !== undefined ? { deadlineVersion: text('deadline-version') } : {}),
    ...(accel ? { accelerator: true } : {}),
    ...(kind !== undefined && !dispatchKind ? { kind: kind as ChecklistKind } : {}),
    ...(dispatchKind ? { dispatchKind } : {}),
    ...(text('proof-universe') !== undefined ? { doneProof: { universe: text('proof-universe')!, command: text('proof-command') ?? '' } } : {}),
  };
}

/** Parse every row; a malformed row does not stop the others — all row errors are reported together. */
function collectRows<T>(entries: readonly T[], parse: (entry: T) => ChecklistAddInput): ChecklistAddInput[] {
  const rows: ChecklistAddInput[] = [];
  const problems: string[] = [];
  for (const entry of entries) {
    try { rows.push(parse(entry)); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
  }
  if (problems.length) throw new CliUserError(`파일 행 ${problems.length}개를 읽지 못했다 — 아무것도 쓰지 않았다\n${problems.map((problem) => `  ⛔ ${problem}`).join('\n')}`);
  return rows;
}

function parseBulkJsonl(lines: string[]): ChecklistAddInput[] {
  return collectRows(lines.map((line, index) => ({ line, index })).filter(({ line }) => line.trim()), ({ line, index }) => {
    const where = `${index + 1}번째 줄`;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { throw new CliUserError(`${where}: JSON 이 아니다`); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CliUserError(`${where}: 객체가 아니다`);
    const values: Partial<Record<BulkField, unknown>> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) values[bulkField(key, where)] = value;
    return bulkRow(values, where);
  });
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n'));
}

function parseBulkMarkdown(lines: string[]): ChecklistAddInput[] {
  const tableLines = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.trim().startsWith('|'));
  if (tableLines.length < 2) throw new CliUserError('마크다운 표가 없다', '| id | title | … | 머리줄 · | --- | 구분줄 · 행');
  const header = splitMarkdownRow(tableLines[0]!.line).map((name) => bulkField(name, '머리줄'));
  if (!header.includes('id') || !header.includes('title')) throw new CliUserError('머리줄에 id 와 title 이 필요하다');
  const separator = splitMarkdownRow(tableLines[1]!.line);
  if (!separator.every((cell) => /^:?-{3,}:?$/.test(cell))) throw new CliUserError('머리줄 다음 줄은 | --- | 구분줄이어야 한다');
  return collectRows(tableLines.slice(2), ({ line, index }) => {
    const where = `${index + 1}번째 줄`;
    const cells = splitMarkdownRow(line);
    if (cells.length !== header.length) throw new CliUserError(`${where}: 칸 수 ${cells.length} ≠ 머리줄 ${header.length}`);
    const values: Partial<Record<BulkField, unknown>> = {};
    header.forEach((field, column) => { values[field] = cells[column]; });
    return bulkRow(values, where);
  });
}

export function setItem(v: string, id: string, patch: { status?: ChecklistStatus; evidence?: string; provenance?: Provenance; knownIssue?: string | null; body?: string | null; doneCriterion?: string | null; doneProof?: DoneProof | null; contract?: GoalContract | null; origin?: CellOrigin; dataPointer?: CellDataPointer | null; source?: string | null; refs?: string[]; owner?: string; disposition?: ChecklistDisposition; kind?: ChecklistKind; dispatchKind?: ChecklistDispatchKind; nature?: Readonly<Record<string, boolean>> | null; priority?: ChecklistItem['priority']; predecessors?: string[]; deadlineVersion?: string; ceoMinutes?: number; ceoDate?: string; accelerator?: boolean | null; reserve?: boolean | null; reason?: string }, by: string): Checklist {
  const out = setItemGuarded(v, id, patch, by);
  recordCellFacts(v, [id], patch, by);
  return out;
}

/** 효과 없는 MUST 는 게이트가 판단할 근거가 없다 — 거부한다. */
function validateMust(must: ChecklistMust): ChecklistMust {
  if (!must.effect.trim()) throw new CliUserError('MUST 효과가 비었다', "release checklist must <id> --effect '<게이트에 미치는 효과>'");
  return must;
}

/** 이 칸의 MUST 를 세운다. 저장은 `must` 이벤트(from = 이전 전체 값, to = 새 전체 값)로만 하고, 다른 칸 행은 건드리지 않는다. */
export function setMust(v: string, id: string, input: { version: string; reason: string; effect: string }, by: string): Checklist {
  if (!by.trim()) throw new CliUserError('MUST 기록 주체가 비었다');
  const at = new Date().toISOString();
  const must = validateMust({ version: input.version, reason: input.reason, setBy: by, setAt: at, effect: input.effect });
  return mutate(v, (data) => {
    const item = data.items.find((entry) => entry.id === id);
    if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    const previous = latestMust(data.history, id);
    if (previous && JSON.stringify(previous) === JSON.stringify(must)) return false;
    item.updatedAt = at;
    item.updatedBy = by;
    change(data, id, 'must', previous, must, by, at);
    return true;
  });
}

/** Remove only the exact machine-authored line; preserve all other evidence bytes and blank lines. */
export function withoutDispatchSkipLine(evidence: string, line: string | null): string {
  if (!line) return evidence;
  if (evidence === line) return '';
  if (evidence.endsWith(`\n${line}`)) return evidence.slice(0, -line.length - 1);
  if (evidence.startsWith(`${line}\n`)) return evidence.slice(line.length + 1);
  return evidence.replace(`\n${line}\n`, '\n');
}

/** Record one dispatcher refusal on the same title snapshot, without overwriting a person's evidence. */
export function noteDispatchSkip(v: string, id: string, reason: string, expectedTitle: string, by: string): Checklist {
  if (!by.trim()) throw new CliUserError('건너뜀 기록 주체가 비었다');
  const detail = reason.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
  if (!detail) throw new CliUserError('건너뜀 사유가 비었다');
  return mutate(v, (data) => {
    const item = data.items.find((entry) => entry.id === id);
    if (!item) throw new CliUserError(`없는 칸: ${id}`);
    if (item.title !== expectedTitle) throw new CliUserError(`칸 제목이 바뀌어 건너뜀 근거를 기록하지 않았다: ${id}`);
    const marker = createHash('sha256').update(`${v}\0${id}\0${expectedTitle}`).digest('hex').slice(0, 16);
    const line = `디스패처 건너뜀 [${marker}]: ${detail}`;
    const prior = item.evidence ?? '';
    const previous = data.history.filter((entry) => entry.id === id && entry.field === 'dispatch-skip').at(-1)?.to;
    const oldLine = typeof previous === 'string' ? previous : null;
    if (oldLine === line && prior.split(/\r?\n/).includes(line)) return false;
    const priorLines = prior.split('\n');
    const oldIndex = oldLine ? priorLines.findIndex((entry) => entry.replace(/\r$/, '') === oldLine) : -1;
    const next = oldIndex >= 0
      ? priorLines.map((entry, index) => index === oldIndex ? entry.replace(oldLine!, line) : entry).join('\n')
      : prior ? `${prior}\n${line}` : line;
    if (next === prior) return false;
    const at = new Date().toISOString();
    item.evidence = next;
    item.updatedAt = at;
    item.updatedBy = by;
    change(data, id, 'evidence', prior, next, by, at);
    change(data, id, 'dispatch-skip', oldLine, line, by, at);
    return true;
  });
}

/** Apply a measured verdict only while the release cell is still the snapshot that was judged. */
export function setItemIfSnapshot(v: string, id: string, patch: Parameters<typeof setItem>[2], by: string, expected: Pick<ChecklistItem, 'title' | 'status' | 'evidence'> & Partial<Pick<ChecklistItem, 'doneCriterion' | 'contract' | 'doneProof' | 'body'>>, attribution?: GreenAttribution, check?: BoardCheck): Checklist {
  const before = patch.status === 'green' ? expected : null;
  const out = setItemGuarded(v, id, patch, by, expected, true, check);
  // A measured green is a green fact too (the judge-butler signs through here) — attribution names the decider and the doer.
  if (before) recordCellFacts(v, [id], patch, by, attribution, out);
  return out;
}

/** FU-FLOOD: one line onto a cell's evidence — snapshot-guarded, idempotent on the exact line (false = not written). The snapshot
 *  is the stored value as-is: a new FU cell has NO evidence (not '') — the judge-butler's old «?? ''» snapshot made every first
 *  line a «판정 중 칸 변경» refusal, so the parent's sign was refused every tick (SUPERVISORS-EXECUTE-NOT-PROPOSE · 11-28
 *  YAML-FEDERATION-BUNDLE · ELN-PROMPT-MUST-CARRY «판정 FU 근거 줄 쓰기 실패»). */
export function appendEvidenceLine(v: string, id: string, line: string, by: string): boolean {
  const i = listChecklist(v).items.find(x => x.id === id);
  if (!i) return false;
  if ((i.evidence ?? '').split('\n').includes(line)) return true;
  try { setItemIfSnapshot(v, id, { evidence: i.evidence ? `${i.evidence}\n${line}` : line }, by, { title: i.title, status: i.status, evidence: i.evidence }); return true; } catch { return false; }
}

/** One planned change of `eln release checklist red-before`: `contract` = the mark of the contract that was read, `rows` = what the plan saw. */
export interface RedBeforePlanRow { readonly cell: string; readonly contract: string; readonly rows: readonly { readonly row: string; readonly before: string; readonly after: string | null }[] }
export interface RedBeforeResult { readonly changed: string[]; readonly rows: number; readonly skipped: { readonly cell: string; readonly why: string }[] }
const RED_BEFORE = 'red-before:';
/**
 * RED-BEFORE-IS-NO-CONDITION: one portion of the plan in one short write. It can only take out the exact sentences that `withoutRedBefore` knows,
 * from an open cell whose contract is still the one that was read. The old contract stays in the history; `undo` puts back exactly it.
 */
export function takeOutRedBefore(v: string, plan: readonly RedBeforePlanRow[], by: string, options: { reason: string; dryRun?: boolean; undo?: boolean }): RedBeforeResult {
  const out: RedBeforeResult & { rows: number } = { changed: [], rows: 0, skipped: [] };
  if (!options.undo && !options.dryRun && !options.reason.trim()) throw new CliUserError('red-before needs a reason', '--reason "<who decided it>"');
  const apply = (data: Checklist): boolean => {
    const items = new Map(data.items.map(item => [item.id, item])), last = new Map<string, ChecklistHistory>();
    if (options.undo) for (const row of data.history) if (row.field === 'contract') last.set(row.id, row);
    for (const want of plan) {
      const skip = (why: string) => { out.skipped.push({ cell: want.cell, why }); };
      const item = items.get(want.cell), from = item?.contract;
      if (!item || !from) { skip('no such cell with a contract'); continue; }
      if (item.status !== 'yellow') { skip(`the cell is ${item.status}`); continue; }
      let to: GoalContract, count = 0;
      if (options.undo) {
        const row = last.get(item.id);
        if (!row?.reason?.startsWith(RED_BEFORE) || !isDeepStrictEqual(row.to, from)) { skip('its last contract change was not this one'); continue; }
        to = row.from as GoalContract;
      } else {
        if (contractMark(from) !== want.contract) { skip('the contract changed after it was read'); continue; }
        const { contract, cuts } = withoutRedBefore(from);
        if (!cuts.length || !isDeepStrictEqual(cuts, want.rows)) { skip('the plan names other rows or words than the rule takes out'); continue; }
        try { to = requireChecklistContract(contract); } catch (error) { skip(error instanceof Error ? error.message : String(error)); continue; }
        count = cuts.length;
      }
      out.changed.push(item.id); out.rows += count;
      if (options.dryRun) continue;
      const at = new Date().toISOString(), reason = options.undo ? `undo of ${RED_BEFORE}` : `${RED_BEFORE} ${options.reason.trim()}`;
      // The done criterion that was made from the contract follows it; one that somebody wrote stays.
      const was = from.core.length ? contractCompletion(from).doneCriterion : undefined, is = contractCompletion(to).doneCriterion;
      if (item.doneCriterion && item.doneCriterion === was && is !== was) { change(data, item.id, 'doneCriterion', was, is, by, at, reason); item.doneCriterion = is; }
      item.contract = to; item.updatedAt = at; item.updatedBy = by;
      change(data, item.id, 'contract', from, to, by, at, reason);
      const rev = contractRevision(data.history, item.id);
      change(data, item.id, CONTRACT_REV_FIELD, rev - 1, rev, by, at, `계약 개정 rev ${rev} · ${contractDiffLine(from, to)} · by ${by} · 사유: ${reason}`);
    }
    return !options.dryRun && out.changed.length > 0;
  };
  if (options.dryRun) apply(listChecklist(v)); else mutate(v, apply);
  return out;
}

/** A rule about the whole board, asked inside the write: no cell can be saved between the check and the write. It throws to refuse. */
type BoardCheck = (items: readonly ChecklistItem[]) => void;
function setItemGuarded(v: string, id: string, patch: Parameters<typeof setItem>[2], by: string, expected?: Pick<ChecklistItem, 'title' | 'status' | 'evidence'> & Partial<Pick<ChecklistItem, 'doneCriterion' | 'contract' | 'doneProof' | 'body'>>, signature = false, check?: BoardCheck): Checklist {
  return setItemsGuarded(v, [id], patch, by, expected, signature, check);
}

export function setItems(v: string, ids: string[], patch: Parameters<typeof setItem>[2], by: string): Checklist {
  const out = setItemsGuarded(v, ids, patch, by);
  // `checklist set` (the CLI door) goes through here, not setItem — without this the ledger never saw a green.
  recordCellFacts(v, ids, patch, by);
  return out;
}

/** fed-state (SIGNAL-STATE-NOT-MAIL) — fail-open: green / owner change become typed cell facts. */
/** FED-FACT-ATTRIBUTION — who decided a green, who did the work (default: the cell owner), who supervises the decider. */
export interface GreenAttribution { decidedBy?: string; doneBy?: string; supervisedBy?: string }
function recordCellFacts(v: string, ids: readonly string[], patch: { status?: ChecklistStatus; owner?: string }, by: string, attribution?: GreenAttribution, after?: Checklist): void {
  for (const id of ids) {
    if (patch.status === 'green') {
      const owner = (() => { try { return (after ?? listChecklist(v)).items.find(i => i.id === id)?.owner; } catch { return undefined; } })();
      const doneBy = attribution?.doneBy ?? (owner ? owner.split('/')[0] : undefined);
      recordFact({ type: 'cell', cell: id, state: 'green', seat: by, ref: v, source: 'checklist', decidedBy: attribution?.decidedBy ?? by,
        ...(doneBy ? { doneBy } : {}), ...(attribution?.supervisedBy ? { supervisedBy: attribution.supervisedBy } : {}) });
    }
    else if (patch.owner !== undefined) recordFact({ type: 'cell', cell: id, state: patch.owner && patch.owner !== '-' ? 'claim' : 'release', seat: by, ref: v, source: 'checklist' });
  }
}

/** Only the inbox merge observer may complete its generated repair. Keep general contract writes judge-only. */
export function completeRecoveryRepair(version: string, failureId: string, pr: number, contract: GoalContract): void {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw Error('Invalid recovery PR');
  const id = 'FU-RECOVERY-' + failureId;
  const item = listChecklist(version).items.find(i => i.id === id);
  // The core is the repair's promise. Its edge and event rows may have been rewritten for the cell since (CONTRACT-ROWS-OF-ITS-OWN).
  if (!item || !isDeepStrictEqual(item.contract?.core, contract.core)) throw Error('Missing recovery contract for ' + id);
  const receipt = 'PR merged #' + pr;
  if (item.status === 'done' || item.status === 'green') {
    if (!item.evidence?.split('\n').includes(receipt)) throw Error('Recovery cell ' + id + ' is ' + item.status + ' without receipt ' + receipt + '; reconcile evidence and retry');
    return;
  }
  const evidence = item.evidence?.split('\n').includes(receipt) ? item.evidence
    : item.evidence ? item.evidence + '\n' + receipt : receipt;
  setItemsGuarded(version, [id], { status: 'done', evidence }, 'RECOVERY', item, 'recovery-land');
}

/** Only `closeGoneFaults` calls this, after it checked the two runs: the cell is done, never green. */
export function completeGoneFault(version: string, item: ChecklistItem, evidence: string): void {
  setItemsGuarded(version, [item.id], { status: 'done', evidence, reason: 'The recorded failure is gone from main without a repair of its own' }, 'RECOVERY', item, 'fault-gone');
}

/** Only `closeTargetCells` calls this, after the judge's own look at the target: the cell is done, never green. */
export function completeTargetCell(version: string, item: ChecklistItem, evidence: string): void {
  setItemsGuarded(version, [item.id], { status: 'done', evidence, reason: 'The scene of the cell it was made for is green on main and read without a critical gap' }, 'RECOVERY', item, 'fault-gone');
}

/** The new evidence of one cell, and the cell as it was read: a cell somebody changed meanwhile is not written. */
export interface CellAnswer { readonly item: ChecklistItem; readonly evidence: string }

/** Why an answer is not on the board. `unwritten` = nothing is wrong with the cell: the board was busy or the time was over, so the next round writes it. */
export interface CellRefusal { readonly why: string; readonly unwritten?: true }

const ONE_WRITE = 50; // not-policy: cells of one board write, so that another writer of the board gets its turn in between

/** Many answers of a test desk in one write. Every write reads and stores the whole board (12-29: 3 to 32 s with 10,542 cells), so a round that wrote
 *  cell by cell ended after 10 of them. A cell that changed takes only itself out, under the same lock, and the others are written in that same write.
 *  A write that does not come through (busy or unreadable board) is not tried again, and no write starts when `hasTime` says no.
 *  Returns the refusals by cell. `gone` ends the cells, without it they only get their line. */
export function writeCellAnswers(version: string, answers: readonly CellAnswer[], by: string, gone: boolean, hasTime: () => boolean = () => true): Map<string, CellRefusal> {
  const refused = new Map<string, CellRefusal>();
  const patch = gone ? { status: 'done' as const, reason: 'The recorded failure is gone from main without a repair of its own' } : {};
  let stop = '';
  for (let i = 0; i < answers.length; i += ONE_WRITE) {
    const rows = answers.slice(i, i + ONE_WRITE);
    if (!stop && !hasTime()) stop = 'the time of this round is over';
    if (!stop) try {
      const own = new Map(rows.map(r => [r.item.id, r])), changed = new Map<string, string>();
      setItemsGuarded(version, [...own.keys()], patch, by, undefined, gone ? 'fault-gone' : false, undefined, { answers: own, refused: changed });
      for (const [id, why] of changed) refused.set(id, { why });
    } catch (error) {
      stop = `the board was not written: ${error instanceof Error ? error.message : String(error)}`;
      debug.log('release-loop.checklist', 'answers-unwritten', { version, by, cells: answers.length - i, why: stop });
    }
    if (stop) for (const r of rows) refused.set(r.item.id, { why: stop, unwritten: true });
  }
  return refused;
}

/** Only `foldMailCells` calls this: cells made of one letter, or of a record that only says «this waits», end as done, never green, and only while the cell each goes
 *  into is still open. Many in one write (12-31: 246 such cells were 246 writes of the whole board), as in `writeCellAnswers`. Returns why a cell did not end. */
export function completeFoldedMails(version: string, folds: readonly (CellAnswer & { readonly into?: string; /** a later board that holds `into` */ readonly on?: string })[], by: string): Map<string, string> {
  if (!isOpFaceSeat((by ?? '').trim())) throw new CliUserError(`Only OP folds mail cells, not «${by || 'cli'}»`);
  const refused = new Map<string, string>();
  for (let i = 0; i < folds.length; i += ONE_WRITE) {
    const own = new Map(folds.slice(i, i + ONE_WRITE).map(f => [f.item.id, f]));
    const mayWrite = (id: string, items: readonly ChecklistItem[], readVersion: (version: string) => Checklist): void => {
      const { into, on } = own.get(id) ?? {}, goal = into ? (on && on !== version ? readVersion(on).items : items).find(item => item.id === into) : undefined;
      if (into && (!goal || goal.status === 'green' || goal.status === 'done')) throw new CliUserError(`${into} is ${goal?.status ?? 'not on this board'}: nothing is folded into it`);
    };
    setItemsGuarded(version, [...own.keys()], { status: 'done', reason: 'folded: its evidence says where its work stands' }, by, undefined, 'mail-folded', undefined, { answers: own, refused, mayWrite });
  }
  return refused;
}

function setItemsGuarded(v: string, ids: string[], originalPatch: Parameters<typeof setItem>[2], by: string, expected?: Pick<ChecklistItem, 'title' | 'status' | 'evidence'> & Partial<Pick<ChecklistItem, 'doneCriterion' | 'contract' | 'doneProof' | 'body'>>, signature: boolean | 'recovery-land' | 'fault-gone' | 'mail-folded' = false, check?: BoardCheck, own?: { readonly answers: ReadonlyMap<string, CellAnswer>; readonly refused: Map<string, string>; readonly mayWrite?: (id: string, items: readonly ChecklistItem[], readVersion: (version: string) => Checklist) => void }): Checklist {
  // CHECKLIST-PROOF-AMEND: a proof or contract amendment names who and why on its history rows.
  const amendReason = originalPatch.reason?.trim() || undefined;
  if (!ids.length || new Set(ids).size !== ids.length) throw new CliUserError('칸 id 는 하나 이상, 중복 없이 지정한다');
  ids.forEach(assertNoOuterWhitespaceCellId);
  const replays = new Map<string, { snapshot: ChecklistItem; evidence: string; receipt: string }>();
  if ((originalPatch.status === 'green' || originalPatch.status === 'done') && ids.some(id => id.startsWith('AUTOPSY-HAND-'))) {
    const seat = (by ?? '').trim();
    if (originalPatch.status !== 'green' || isOpFaceSeat(seat) || seat === 'OPC' || seat.startsWith('JUD') || seat.startsWith('REVIEW') || seat === 'harness' || seat === 'tasks-green-sweep') {
      const items = listChecklist(v).items;
      for (const id of ids.filter(id => id.startsWith('AUTOPSY-HAND-'))) {
        const snapshot = items.find(item => item.id === id);
        if (!snapshot) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
        const evidence = originalPatch.evidence ?? snapshot.evidence ?? '';
        let receipt: string;
        try { receipt = replayUpstreamCheck(evidence); }
        catch (error) { throw new CliUserError(error instanceof Error ? error.message : '재생 영수 검증 실패'); }
        replays.set(id, { snapshot, evidence, receipt });
      }
    }
  }
  return mutate(v, (data, otherItems, readVersion) => {
    let changed = false;
    check?.(data.items);
    for (const id of ids) try {
      own?.mayWrite?.(id, data.items, readVersion);
      let patch = originalPatch;
      const answer = own?.answers.get(id), wanted = answer?.item ?? expected;
      if (answer) patch = { ...patch, evidence: answer.evidence };
      const item = data.items.find((i) => i.id === id);
      if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
      if (wanted && ((Object.hasOwn(wanted, 'body') && item.body !== wanted.body) || item.title !== wanted.title || item.status !== wanted.status || item.evidence !== wanted.evidence || (Object.hasOwn(wanted, 'doneCriterion') && item.doneCriterion !== wanted.doneCriterion) ||
        (Object.hasOwn(wanted, 'contract') && !isDeepStrictEqual(item.contract, wanted.contract)) ||
        (Object.hasOwn(wanted, 'doneProof') && !isDeepStrictEqual(item.doneProof, wanted.doneProof))))
        throw new CliUserError(`판정 중 칸 변경: ${id}`, '현재 칸으로 다시 측정한다');
      // CHECKLIST-PROOF-AMEND: replacing the proof command of a signed cell is not a green write — the cell reopens to yellow
      // below. A contract write on a signed cell still needs the judge (a contract change can itself be a green claim).
      // CHECKLIST-CONTRACT-AMEND (12-18): a contract amendment WITH a reason is the amend door too — it does not sign, it reopens the
      // cell to yellow below (the old signature judged the old contract). Without a reason (retarget · bulk writers) it stays the judge's door.
      // r1 must1 · r1b must2 (목자25) — ONE condition, independent of every other field in the write: on a signed (green/done) cell a
      // write that CHANGES the contract (replace or clear) needs a non-empty reason. status (yellow/red) · doneProof · owner · body
      // riding along do not open it (amendReason is trimmed — a blank reason is none). LAND-REPAIR-* keeps its standing exemption.
      const signedCell = item.status === 'green' || item.status === 'done';
      const changesContract = patch.contract !== undefined && !isDeepStrictEqual(patch.contract ?? undefined, item.contract);
      if (signedCell && changesContract && !amendReason && !id.startsWith('LAND-REPAIR-'))
        throw new CliUserError('Contract cell green = judge-butler signature; a signed cell\'s contract changes only with --reason (amend door · reopens to yellow) or through the judge door');
      const amendsSignedProof = patch.status === undefined && (item.status === 'green' || item.status === 'done') &&
        (patch.contract ? !!amendReason : patch.doneProof !== undefined);
      if (((patch.status === 'green' || patch.status === 'done') || (patch.status === undefined && patch.contract && (item.status === 'green' || item.status === 'done') && !amendsSignedProof)) && (item.contract || patch.contract) && !id.startsWith('LAND-REPAIR-') &&
          signature !== 'recovery-land' && signature !== 'fault-gone' && signature !== 'mail-folded' &&
          !(signature === true && patch.status === 'green' && patch.contract === undefined && by === 'JUDGE-BUTLER' && expected && Object.hasOwn(expected, 'contract') && Object.hasOwn(expected, 'doneProof') && Object.hasOwn(expected, 'doneCriterion')))
        throw new CliUserError('Contract cell green = judge-butler signature; use the judge door');
      if (patch.status !== undefined && !['green', 'yellow', 'red', 'done'].includes(patch.status)) throw new CliUserError(`잘못된 상태: ${patch.status}`);
      if (patch.disposition !== undefined && !['move', 'known-issue', 'block'].includes(patch.disposition)) throw new CliUserError(`잘못된 처분: ${patch.disposition}`);
      // #134310 ②(JUD-2 보안 HOLD) — green 전환의 가드는 CLI 가 아니라 원장 공통 전환 문에 둔다: 다른 명령 경로
      // (ops-ledger ChecklistSet 등)·직접 호출도 같은 검사를 받는다. 허용 집합은 종전 정책의 합집합 — 판정자
      // JUD*·REVIEW*(CLI 가드 #133987) ⊕ OP·OPC(release-cli 판정국 [GREEN-REQ]) ⊕ 코드 고정 자동화 신원
      // 'harness'(merged-pr-checklist 병합 자동 green)·'tasks-green-sweep'(green-sweep 판정 스윕) — 이 둘은
      // 호출부 코드가 정하는 값이지 호출자 입력(ELANOUS_TRACK·'cli' 등)이 아니며, 자동화 행위자의 인증 신원
      // 통합은 CX-3 ELS-ORCH-PEER-IDENTITY 가 다룬다(FU). 서명자 출처 인증(#134310 ①)은 CLI 경로의 몫이고,
      // 직접 파일 쓰기는 이번 범위 밖 FU(파일 권한 · OP #134310).
      if (patch.status === 'green') {
        const seat = (by ?? '').trim();
        const codeFixedAutomation = seat === 'harness' || seat === 'tasks-green-sweep';
        if (!(isOpFaceSeat(seat) || seat === 'OPC' || seat.startsWith('JUD') || seat.startsWith('REVIEW') || codeFixedAutomation))
          throw new CliUserError(
            `checklist green flip is judge-only — store write by "${seat || 'cli'}" refused (judges: JUD-* / REVIEW-*; owner: OP/OPC)`,
            'JUD-* · REVIEW-* · OP/OPC — 판정자만 green 전환 가능',
          );
      }
      if (id.startsWith('AUTOPSY-HAND-')) {
        if (patch.status === 'green' || patch.status === 'done') {
          const replay = replays.get(id);
          if (!replay || item.status !== replay.snapshot.status || item.title !== replay.snapshot.title || item.evidence !== replay.snapshot.evidence || item.source !== replay.snapshot.source || item.body !== replay.snapshot.body)
            throw new CliUserError(`재생 중 칸 변경: ${id}`, '현재 칸으로 다시 재생한다');
          patch = { ...patch, evidence: `${replay.evidence}\n${replay.receipt}` };
        } else if ((item.status === 'green' || item.status === 'done') && patch.status === undefined && patch.evidence !== undefined) {
          const replayLines = (evidence: string) => evidence.split('\n').filter(line => /^upstream-replay(?:-receipt|-failure)?: /u.test(line));
          const previous = replayLines(item.evidence ?? '');
          if (previous.some(line => line.startsWith('upstream-replay-receipt: ')) && JSON.stringify(previous) !== JSON.stringify(replayLines(patch.evidence)))
            throw new CliUserError('완료된 상류 칸의 재생 영수를 제거할 수 없다');
        }
      }
      if (patch.kind !== undefined && !CHECKLIST_KINDS.includes(patch.kind)) throw new CliUserError(`잘못된 종류: ${patch.kind}`, 'screen|postpub');
      if (patch.dispatchKind !== undefined && !CHECKLIST_DISPATCH_KINDS.includes(patch.dispatchKind)) throw new CliUserError(`잘못된 발사 종류: ${patch.dispatchKind}`, 'code|ops|measure|decision|umbrella');
      if (patch.priority !== undefined && !['P0', 'P1', 'P2'].includes(patch.priority)) throw new CliUserError(`잘못된 우선순위: ${patch.priority}`);
      if (patch.predecessors !== undefined && (!Array.isArray(patch.predecessors) || patch.predecessors.some((p) => typeof p !== 'string' || !p.trim() || p === id))) throw new CliUserError('잘못된 선행 칸');
      assertPredecessorsExist(patch.predecessors, data, otherItems);
      if (patch.deadlineVersion !== undefined) store.validateVersion(patch.deadlineVersion);
      if (patch.accelerator !== undefined && patch.accelerator !== true && patch.accelerator !== null) throw new CliUserError('가속 등급은 true(부여) 또는 null(해제)이다');
      if (patch.reserve !== undefined && patch.reserve !== true && patch.reserve !== null) throw new CliUserError('예비 표시는 true(부여) 또는 null(해제)이다');
      if (patch.provenance !== undefined && !validateProvenance(patch.provenance)) throw new CliUserError('잘못된 근거 출처 꼬리표');
      const evidenceWasProvided = patch.evidence !== undefined;
      if (patch.provenance !== undefined && patch.evidence === undefined) patch = { ...patch, evidence: item.evidence ?? '' };
      if (patch.evidence !== undefined) {
        const provenanceLines = (evidence: string | undefined) => evidence?.split(/\r?\n/).filter(line => line.startsWith('provenance: ')) ?? [];
        const currentLines = provenanceLines(item.evidence);
        const incomingLines = evidenceWasProvided ? provenanceLines(patch.evidence) : [];
        if (incomingLines.length > 1) throw new CliUserError('근거에 출처 꼬리표가 중복됐다');
        const currentLine = currentLines.length === 1 ? currentLines[0] : undefined;
        const incomingLine = incomingLines[0];
        const currentProvenance = currentLine ? parseProvenanceEvidenceLine(currentLine) : null;
        if (incomingLine && !parseProvenanceEvidenceLine(incomingLine))
          throw new CliUserError('잘못된 근거 출처 꼬리표');
        if (incomingLine && !patch.provenance && (!currentProvenance || incomingLine !== currentLine))
          throw new CliUserError('잘못된 근거 출처 꼬리표');
        if (currentProvenance && incomingLine && incomingLine !== currentLine) throw new CliUserError('기존 근거 출처 꼬리표와 새 꼬리표가 충돌한다');
        if (patch.provenance) {
          const provenanceLine = provenanceEvidenceLine(patch.provenance);
          if (currentProvenance && currentLine !== provenanceLine) throw new CliUserError('기존 근거 출처 꼬리표와 새 꼬리표가 충돌한다');
          if (incomingLine && incomingLine !== provenanceLine) throw new CliUserError('근거 출처 꼬리표와 새 꼬리표가 충돌한다');
          const humanEvidence = (patch.evidence ?? '').split(/\r?\n/).filter(line => !line.startsWith('provenance: ')).join('\n');
          patch = { ...patch, evidence: humanEvidence ? `${humanEvidence}\n${provenanceLine}` : provenanceLine };
        } else if (currentProvenance && !incomingLine) {
          patch = { ...patch, evidence: patch.evidence ? `${patch.evidence}\n${currentLine}` : currentLine };
        }
      }
      validateCeoLoad(patch);
      // --ref 는 «더하기»다 — 기존 참조 뒤에 붙이고 중복을 지운다.
      if (patch.refs !== undefined) patch = { ...patch, refs: normalizeRefs([...(item.refs ?? []), ...patch.refs]) };
      if (patch.owner !== undefined) {
        if (!patch.owner.trim()) {
          throw new CliUserError(
            '빈 문자열 --owner 로는 칸 담당을 해제할 수 없다',
            '담당 해제: eln release checklist unassign <id> --reason <사유> (또는 감사 기록 해제: eln seat veto <id> --reason <사유>)',
          );
        }
        parseOwner(patch.owner);
        if (item.owner && patch.owner !== item.owner) {
          throw new CliUserError(`지금 주인: ${item.owner} — --force 로만 바꾼다`, 'release checklist claim <id> --by <자리> --force');
        }
      }
      validateDoneProof(patch.doneProof);
      // GOAL-CONTRACT-AT-REGISTRATION: `contract: null` = the undo of a drafted contract (contract-intake --undo) — clears it
      if (patch.contract !== undefined && patch.contract !== null) {
        const contract = contractAsWritten(patch.contract, id);
        const completion = contractCompletion(contract);
        // CHECKLIST-CONTRACT-AMEND: a done-when that was only the old contract's projection follows the amended contract
        // (a hand-written criterion or proof stays as written).
        const projected = item.contract?.core?.length ? contractCompletion(item.contract) : undefined;
        const followCriterion = !item.doneCriterion || item.doneCriterion === projected?.doneCriterion;
        const followProof = !item.doneProof || isDeepStrictEqual(item.doneProof, projected?.doneProof);
        patch = {
          ...patch,
          ...(patch.doneCriterion === undefined && followCriterion ? { doneCriterion: completion.doneCriterion } : {}),
          ...(patch.doneProof === undefined && followProof ? { doneProof: completion.doneProof } : {}),
          contract,
        };
      }
      validateCellNature(patch.nature);
      if (patch.dataPointer !== undefined && patch.dataPointer !== null) validateCellDataPointer(patch.dataPointer);
      // PRINCIPLES-LINT cell door on a done-when change: the cell as it will be (owner only when this write sets it).
      // Non-done-when metadata sets (`kind`, `owner`, `dispatchKind`) still run live-wait-done and owner-valid, while
      // done-proof-required @cell-set applies only when changing `doneCriterion`, `doneProof` or `contract`.
      if (patch.contract !== undefined || patch.doneCriterion !== undefined || patch.doneProof !== undefined || patch.kind !== undefined || patch.dispatchKind !== undefined || patch.owner !== undefined) {
        const proof = patch.doneProof === null ? undefined : patch.doneProof ?? item.doneProof;
        const checksDoneProof = patch.contract !== undefined || patch.doneCriterion !== undefined || patch.doneProof !== undefined;
        cellDoor({ id, title: item.title, body: patch.body ?? item.body, existingCard: patch.dispatchKind === undefined || patch.dispatchKind === item.dispatchKind, contract: patch.contract === null ? undefined : patch.contract ?? item.contract, ...(patch.owner !== undefined ? { owner: patch.owner } : {}), kind: patch.kind ?? item.kind, dispatchKind: patch.dispatchKind ?? item.dispatchKind, ...(proof ? { doneProof: proof } : {}), ...(checksDoneProof && patch.origin ? { origin: patch.origin } : {}) }, 'set');
      }
      const fields = (['evidence', 'knownIssue', 'body', 'doneCriterion', 'doneProof', 'contract', 'dataPointer', 'source', 'owner', 'status', 'disposition', 'kind', 'dispatchKind', 'nature', 'priority', 'predecessors', 'deadlineVersion', 'ceoMinutes', 'ceoDate', 'accelerator', 'reserve', 'refs'] as const).filter((field) => patch[field] !== undefined && JSON.stringify(patch[field]) !== JSON.stringify(item[field] ?? null));
      // CHECKLIST-PROOF-AMEND E1: amending the proof or the contract of a signed (green) cell reopens it — the old signature
      // judged the old proof, so the cell is yellow until the judge signs again. An explicit status in the same patch wins.
      const amendsProof = fields.includes('doneProof') || fields.includes('contract');
      if (amendsProof && (item.status === 'green' || item.status === 'done') && patch.status === undefined && !fields.includes('status')) fields.push('status');
      if (fields.length === 0) {
        if (originalPatch.reason !== undefined) throw new CliUserError(`${id}: --reason cannot be recorded because nothing would change`);
        continue;
      }
      if (fields.includes('owner') && patch.owner) {
        guardHandPush(data, { id, status: patch.status ?? item.status, dispatchKind: patch.dispatchKind ?? item.dispatchKind },
          patch.owner, readVersion, { version: v, cell: id, via: 'assign', field: 'owner', actor: by, reason: 'checklist set owner', from: item.owner ?? null, to: patch.owner });
      }
      changed = true;
      const at = new Date().toISOString();
      const priorContract = item.contract;
      for (const field of fields) {
        const from = item[field];
        const reopened = field === 'status' && patch.status === undefined;
        const to = reopened ? 'yellow' : field === 'dataPointer' && patch.dataPointer !== null && patch.dataPointer !== undefined ? normalizeCellDataPointer(patch.dataPointer) : patch[field]!;
        if ((field === 'accelerator' || field === 'reserve' || field === 'knownIssue' || field === 'body' || field === 'doneCriterion' || field === 'doneProof' || field === 'contract' || field === 'dataPointer' || field === 'source' || field === 'nature') && to === null) delete (item as unknown as Record<string, unknown>)[field];
        else (item as unknown as Record<string, unknown>)[field] = to;
        item.updatedAt = at;
        item.updatedBy = by;
        change(data, id, field, from, to, by, at, amendReason ?? (amendsProof ? `amended by ${by}` : undefined));
      }
      if (fields.includes('contract') && priorContract && patch.contract) {
        const rev = contractRevision(data.history, id);
        const reopened = fields.includes('status') && patch.status === undefined;
        change(data, id, CONTRACT_REV_FIELD, rev - 1, rev, by, at,
          `계약 개정 rev ${rev} · ${contractDiffLine(priorContract, patch.contract)}${reopened ? ' · 서명 무효 → yellow' : ''} · by ${by} · 사유: ${amendReason ?? `amended by ${by}`}`);
      }
    } catch (error) {
      // Every check of a cell stands before its first change, so a refused cell is as it was. Alone or in a hand's batch it still refuses the whole write.
      if (!own || !(error instanceof CliUserError)) throw error;
      own.refused.set(id, error.message);
    }
    return changed;
  });
}

export interface UnassignItemResult {
  readonly outcome: 'unassigned' | 'already-unassigned';
  readonly id: string;
  readonly version: string;
  readonly previousOwner: string | null;
  readonly owner: null;
  readonly checklist: Checklist;
}

/**
 * CELL-OWNER-RELEASE-VERB — explicit audited verb to clear a cell's owner (replacing empty `--owner ""`).
 * Idempotent when the cell already has no owner; throws and preserves the existing owner if the ledger write fails.
 */
export function unassignItem(v: string, id: string, options: { actor?: string; reason?: string; decisionOrder?: { id: number; revision: number; seat: string; unanswered: () => boolean }; expectedWriterlessOwner?: string; expectedYellow?: { owner: string; updatedAt: string } } = {}): UnassignItemResult {
  assertNoOuterWhitespaceCellId(id);
  const actor = (options.actor ?? process.env.ELANOUS_TRACK ?? '').trim() || 'cli';
  const reason = options.reason?.trim() || 'explicit unassign';
  const state: { outcome: 'unassigned' | 'already-unassigned'; previousOwner: string | null } = { outcome: 'already-unassigned', previousOwner: null };
  const checklist = mutate(v, (data) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    if (!item.owner) {
      state.outcome = 'already-unassigned';
      state.previousOwner = null;
      return false;
    }
    if (options.expectedWriterlessOwner !== undefined && (item.owner !== options.expectedWriterlessOwner || writerOf(data.history, id).has(id))) {
      throw new CliUserError(`Cell ${id} changed before release`, 'Refresh the checklist before retrying.');
    }
    const expected = options.expectedYellow;
    if (expected && (item.status !== 'yellow' || item.owner !== expected.owner || item.updatedAt !== expected.updatedAt)) {
      throw new CliUserError(`Cell ${id} changed before release`, 'Refresh the checklist before retrying.');
    }
    state.previousOwner = item.owner;
    const at = new Date().toISOString();
    const order = options.decisionOrder;
    if (order) {
      const writer = writerOf(data.history, id).get(id);
      if (item.status !== 'yellow' || !ownerMatches(item.owner, order.seat) || (writer && writer.seat !== order.seat)
        || ownershipRevision(data.history, id) !== order.revision || !order.unanswered()) return false;
      change(data, id, `decision-wake:${order.id}`, null, 'released', actor, at);
      const evidence = [item.evidence, `waiting-order:msg#${order.id}`].filter(Boolean).join('\n');
      change(data, id, 'evidence', item.evidence, evidence, actor, at, reason);
      item.evidence = evidence;
    }
    delete item.owner;
    item.updatedAt = at;
    item.updatedBy = actor;
    data.history.push({ at, by: actor, id, field: 'claim', from: state.previousOwner, to: null, reason, released: data.released, dev: data.dev });
    state.outcome = 'unassigned';
    return true;
  });
  if (state.outcome === 'unassigned') {
    debug.log('release-loop.checklist', 'unassign', { version: v, id, from: state.previousOwner, actor, reason });
    recordFact({ type: 'cell', cell: id, state: 'release', seat: actor, ref: v, source: 'checklist' });
  }
  return { outcome: state.outcome, id, version: v, previousOwner: state.previousOwner, owner: null, checklist };
}

export function claimItem(v: string, id: string, by: string, options: { force?: boolean; actor?: string; reason?: string } = {}): Checklist & { readonly lease?: ClaimLease } {
  const requested = parseOwner(by);
  const actor = process.env.ELANOUS_TRACK ?? options.actor ?? '';
  let actorSeat: string | undefined;
  try { actorSeat = parseOwner(actor).seat; } catch { actorSeat = undefined; }
  if (options.force && process.env.ELANOUS_TRACK !== 'OP') throw new CliUserError('--force 는 OP 서명으로만 사용할 수 있다');
  // ASSIGN-ONE-DOOR — a forced claim without a reason is refused at DSP's door (a refused row in the assign stage ledger).
  if (options.force && checkAssignDoor({ version: v, cell: id, via: 'claim', field: 'owner', actor: actor || 'cli', reason: options.reason ?? '', from: null, to: by, force: true }))
    throw new CliUserError('--force 에는 --reason 이 필요하다');
  let outcome: 'claimed' | 'same' | 'refused' = 'refused';
  let from: string | null = null;
  let priority: string | undefined;
  let found = false;
  let moved: AssignRequest[] = [];
  try {
    const result = mutate(v, (data, _otherItems, readVersion) => {
      const item = data.items.find((i) => i.id === id);
      if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
      found = true;
      priority = item.priority;
      from = item.owner ?? null;
      // CELL-CLAIM-BLOCKS-FLEET-PICK C1 (12-15: OP's claims of cells it already owned printed «✅ 주인 OP» and wrote nothing, so the
      // fleet's claim reader saw no claim and capsules built the same cells — #46603 · #46585): a claim of the owner it already has
      // is still a claim — one `claim` row (the claim ledger the fleet reads · claimsFromHistory) ⊕ the lease row below.
      if (from === by) {
        outcome = 'same';
        data.history.push({ at: new Date().toISOString(), by, id, field: 'claim', from, to: by, released: data.released, dev: data.dev });
        return true;
      }
      // OP-signed force with a reason can repair legacy owner text; keep it verbatim in history.
      const currentOwner = from && !options.force ? parseOwner(from) : undefined;
      if (process.env.ELANOUS_TRACK !== 'OP' && (!currentOwner || currentOwner.seat !== actorSeat)) {
        throw new CliUserError(`칸 주인 또는 OP만 claim 할 수 있다 (caller: ${actor || 'unknown'})`);
      }
      if (currentOwner && process.env.ELANOUS_TRACK !== 'OP' && currentOwner.seat !== actorSeat) {
        throw new CliUserError(`지금 주인: ${from} — 칸 주인 또는 OP만 claim 할 수 있다`);
      }
      const at = new Date().toISOString();
      item.owner = by;
      item.updatedAt = at;
      item.updatedBy = options.force ? actor : by;
      data.history.push({ at, by: options.force ? actor : by, id, field: 'claim', from, to: options.force ? { owner: by, force: true, actor, reason: options.reason!.trim() } : by,
        released: data.released, dev: data.dev, ...(options.force ? { force: true as const, reason: options.reason!.trim() } : {}) });
      const vacated = vacateMovedWriter(data, by, id, options.force ? actor : by);
      if (from?.split('/')[0] !== requested.seat) {
        guardHandPush(data, item, by, readVersion, { version: v, cell: id, via: 'claim', field: 'owner',
          actor: actor || by, reason: options.reason?.trim() || 'release checklist claim', from, to: by, ...(options.force ? { force: true } : {}) });
      }
      moved = vacated;
      outcome = 'claimed';
      return true;
    });
    // C1: every claim also holds the cell in the writer-lease ledger (the door DSP's offer and the fleet's busy check read).
    // #46614 r1 core 1: a lease row that could not be written is the caller's error (not a quiet success) — the claim row already
    // stands, so the same claim again is the retry (idempotent: one more claim row ⊕ the lease) · another seat's live lease is not an
    // error: it is kept and named on the result.
    const lease = recordClaimLease(v, id, requested.seat);
    if (lease.outcome === 'failed') {
      throw new CliUserError(`${id}: claim recorded, but its lease row was not written (${lease.error})`, 'run the same claim again — it records the lease (and one more claim row)');
    }
    return { ...result, lease };
  } catch (error) {
    if (error instanceof HandPushWipError) found = false;
    throw error;
  } finally {
    debug.log('release-loop.checklist', 'claim', { version: v, id, from, to: by, force: options.force === true, outcome });
    if (found) atDoor({ version: v, cell: id, via: 'claim', field: 'owner', actor: (options.force ? actor : by) || 'cli', reason: options.reason?.trim() || 'release checklist claim',
      from, to: by, ...(options.force ? { force: true } : {}), ...(priority ? { priority } : {}) }, outcome);
    for (const m of moved) atDoor(m, 'swapped');
  }
}

/** The claim's lease outcome: written (`leased`) · another seat's live lease kept (`held` · holder named) · not written (`failed`). */
export type ClaimLease = { readonly outcome: 'leased' } | { readonly outcome: 'held'; readonly holder: string } | { readonly outcome: 'failed'; readonly error: string };

/** CELL-CLAIM-BLOCKS-FLEET-PICK C1 — the claim's lease row in the instance's writer-lease ledger (seat = the claimant · receipt =
 *  «checklist claim»): a second seat inside the silence window keeps its lease (`held` · named on the result and the debug log) · an
 *  unwritable ledger is `failed` with its error (claimItem turns it into the caller's error). Never throws. */
export function recordClaimLease(v: string, id: string, seat: string, nowMs = Date.now()): ClaimLease {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { acquireLease, cellWriterLeasePath, fileLeaseStore, writerLeaseSilenceMin } = require('../nexus/cell-writer-lease.js') as typeof import('../nexus/cell-writer-lease.js');
    const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const r = acquireLease(fileLeaseStore(cellWriterLeasePath(effectiveInstanceRoot())), { version: v, cell: id, seat, worktree: process.cwd(), head: 'unknown', nowMs,
      receipt: 'checklist claim' }, writerLeaseSilenceMin());
    if (!r.ok) { debug.log('release-loop.checklist', 'claim-lease-held', { version: v, id, seat, holder: r.holder.seat }); return { outcome: 'held', holder: r.holder.seat }; }
    return { outcome: 'leased' };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);
    debug.log('release-loop.checklist', 'claim-lease-failed', { version: v, id, seat, error: message });
    return { outcome: 'failed', error: message };
  }
}

/**
 * OP-HANDLES-L2b — `eln seat assign`: the coordinator sets a cell's owner to a hand seat in one step. The caller (the
 * seat-assign command) has already checked the actor is a coordinator and that no other live writer holds the cell's
 * paths. A changed owner is recorded like an OP-forced claim (actor ⊕ reason) so history shows who moved it and why.
 */
export function assignItem(v: string, id: string, seat: string, options: { actor: string; reason: string; force?: boolean }): { checklist: Checklist; from: string | null; outcome: 'assigned' | 'same' } {
  parseOwner(seat);
  const actor = options.actor.trim();
  // ASSIGN-ONE-DOOR — a forced assignment states why (DSP door · assign.yaml force.require_reason) · an unforced one may default.
  if (options.force && checkAssignDoor({ version: v, cell: id, via: 'assign', field: 'owner', actor, reason: options.reason, from: null, to: seat, force: true }))
    throw new CliUserError(`강제 배정에는 사유가 필요하다: ${id} → ${seat}`, 'seat assign --force --why "<사유>"');
  const reason = options.reason.trim() || 'seat assign';
  let from: string | null = null;
  let outcome: 'assigned' | 'same' = 'same';
  let priority: string | undefined;
  let moved: AssignRequest[] = [];
  const checklist = mutate(v, (data, _otherItems, readVersion) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    priority = item.priority;
    from = item.owner ?? null;
    if (from === seat) return false;
    const at = new Date().toISOString();
    item.owner = seat;
    item.updatedAt = at;
    item.updatedBy = actor;
    const forced = from !== null;
    data.history.push({ at, by: actor, id, field: 'claim', from, to: forced ? { owner: seat, force: true, actor, reason } : seat,
      released: data.released, dev: data.dev, ...(forced ? { force: true as const, reason } : {}) });
    const vacated = vacateMovedWriter(data, seat, id, actor);
    guardHandPush(data, item, seat, readVersion, { version: v, cell: id, via: 'assign', field: 'owner', actor, reason, from, to: seat, ...(options.force ? { force: true } : {}) });
    moved = vacated;
    outcome = 'assigned';
    return true;
  });
  debug.log('release-loop.checklist', 'assign', { version: v, id, from, to: seat, actor, outcome });
  atDoor({ version: v, cell: id, via: 'assign', field: 'owner', actor, reason, from, to: seat, ...(options.force ? { force: true } : {}), ...(priority ? { priority } : {}) }, outcome);
  for (const m of moved) atDoor(m, 'swapped');
  return { checklist, from, outcome };
}

/**
 * PULL (대표 11-25 17:1x) — compare-and-set on a cell's owner inside the ledger's write transaction (BEGIN IMMEDIATE): the
 * owner changes to `to` (null = back to the board) only while it still equals `expectedOwner` and the cell is yellow. Two
 * seats racing for one cell: the first commit wins, the second sees a changed owner and gets `lost`. History keeps a
 * `claim` row (actor ⊕ reason) like a forced claim.
 */
export function swapOwnerIf(v: string, id: string, input: { expectedOwner: string | null; to: string | null; actor: string; reason: string; wipGuard?: AtomicWipGuard; selfWriter?: boolean; answeredOrder?: { id: number; revision: number }; parkedAt?: string; parkedRevision?: number; parkedClaim?: { by: string; on: string; reason?: string }; captureParkedRevision?: boolean }):
  { outcome: 'swapped' | 'lost' | 'missing'; owner: string | null; wipConflict?: string; parkedRevision?: number; ambiguousPark?: true } {
  if (input.to !== null) parseOwner(input.to);
  let outcome: 'swapped' | 'lost' | 'missing' = 'missing';
  let owner: string | null = null;
  let priority: string | undefined;
  let wipConflict: string | undefined;
  let parkedRevision: number | undefined;
  let ambiguousPark = false;
  mutate(v, (data, _otherItems, readVersion) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) return false;
    priority = item.priority;
    owner = item.owner ?? null;
    if (owner !== input.expectedOwner || item.status !== 'yellow') { outcome = 'lost'; return false; }
    // Pool releases can only clear the ownership that was parked with the block.
    if (input.parkedAt !== undefined || input.parkedRevision !== undefined) {
      const parkedMs = Date.parse(input.parkedAt ?? '');
      const legacy = input.parkedRevision === undefined;
      const reassigned = legacy
        ? data.history.some((entry) => changesOwnership(entry, id) && Date.parse(entry.at) > parkedMs)
        : input.parkedRevision !== ownershipRevision(data.history, id);
      if (input.to !== null || reassigned || writerOf(data.history, id).has(id)) {
        outcome = 'lost';
        return false;
      }
      if (legacy) {
        const tied = data.history.filter((entry) => changesOwnership(entry, id) && Date.parse(entry.at) === parkedMs);
        if (!Number.isFinite(parkedMs) || tied.length) {
          const claim = input.parkedClaim;
          const reason = claim?.reason === undefined ? undefined : `work block · blocked-on:${claim.on} · ${claim.reason}`;
          const parked = reason === undefined ? [] : tied.filter((entry) => entry.by === claim?.by && entry.reason === reason
            && (entry.field === 'claim' || entry.field === 'writer'));
          if (parked.length !== 1 || tied.at(-1) !== parked[0]) {
            // A unique parking entry can order a legacy tie. Otherwise retain the block for explicit resolution.
            ambiguousPark = parked.length !== 1;
            outcome = 'lost';
            return false;
          }
        }
      }
    }
    if (input.to !== null && input.wipGuard) {
      const conflict = findActiveWipConflict(input.to, v, id, data, readVersion, input.wipGuard);
      if (conflict) { outcome = 'lost'; wipConflict = conflict; return false; }
    }
    const at = new Date().toISOString();
    if (input.answeredOrder) {
      const { id: order, revision } = input.answeredOrder;
      const marker = `waiting-order:msg#${order}`;
      const lines = item.evidence?.split('\n') ?? [];
      if (owner || ownershipRevision(data.history, id) !== revision || !lines.includes(marker) || writerOf(data.history, id).has(id)) {
        outcome = 'lost'; return false;
      }
      const pending = decisionWake(data, id, order);
      if (input.to || pending === 'released') {
        change(data, id, `decision-wake:${order}`, pending, input.to ? 'reclaimed' : 'reoffered', input.actor, at);
      }
      const evidence = lines.map(line => line === marker ? `answered-order:msg#${order}` : line).join('\n');
      change(data, id, 'evidence', item.evidence, evidence, input.actor, at, input.reason);
      item.evidence = evidence;
      if (input.to === null) {
        change(data, id, 'priority', item.priority, 'P0', input.actor, at, input.reason);
        item.priority = 'P0';
      }
    }
    if (input.to === null) delete item.owner; else item.owner = input.to;
    item.updatedAt = at;
    item.updatedBy = input.actor;
    const forced = owner !== null;
    data.history.push({ at, by: input.actor, id, field: 'claim', from: owner, to: forced ? { owner: input.to, force: true, actor: input.actor, reason: input.reason } : input.to,
      released: data.released, dev: data.dev, ...(forced ? { force: true as const, reason: input.reason } : {}) });
    if (input.selfWriter && input.to !== null) {
      data.history.push({ at, by: input.actor, id, field: 'writer', from: null, to: { seat: input.to },
        released: data.released, dev: data.dev, reason: input.reason });
    }
    if (input.captureParkedRevision) parkedRevision = ownershipRevision(data.history, id);
    outcome = 'swapped';
    owner = input.to;
    return true;
  });
  debug.log('release-loop.checklist', 'swap-owner', { version: v, id, expected: input.expectedOwner, to: input.to, actor: input.actor, outcome, ...(wipConflict ? { wipConflict } : {}) });
  atDoor({ version: v, cell: id, via: 'swap', field: 'owner', actor: input.actor, reason: input.reason, from: input.expectedOwner, to: input.to, ...(priority ? { priority } : {}) }, outcome);
  return { outcome, owner, ...(wipConflict ? { wipConflict } : {}), ...(parkedRevision !== undefined ? { parkedRevision } : {}), ...(ambiguousPark ? { ambiguousPark: true } : {}) };
}

// Keep the wake in the same ledger transaction as its claim. A late acknowledgement
// must never consume a newer wake for the same order.
export function decisionWake(board: Checklist, cell: string, order: number) {
  const field = `decision-wake:${order}`;
  for (let i = board.history.length - 1; i >= 0; i--) {
    const row = board.history[i]!;
    if (row.id === cell && row.field === field) return row.to;
  }
  return null;
}

export function acknowledgeDecisionWake(version: string, cell: string, order: number, seat: string, action: string) {
  return mutate(version, data => {
    if (decisionWake(data, cell, order) !== action) return false;
    change(data, cell, `decision-wake:${order}`, action, null, seat, new Date().toISOString());
    return true;
  });
}

export function clearStaleDecisionWait(version: string, cell: string, order: number, releasedRevision: number, seat: string) {
  return mutate(version, data => {
    const item = data.items.find(i => i.id === cell);
    const marker = `waiting-order:msg#${order}`;
    const lines = item?.evidence?.split('\n') ?? [];
    if (!item || !lines.includes(marker) || ownershipRevision(data.history, cell) <= releasedRevision) return false;
    const evidence = lines.filter(line => line !== marker).join('\n');
    const at = new Date().toISOString();
    change(data, cell, 'evidence', item.evidence, evidence, seat, at, 'Superseded decision wait');
    item.evidence = evidence;
    if (decisionWake(data, cell, order) === 'released') change(data, cell, `decision-wake:${order}`, 'released', null, seat, at);
    return true;
  });
}

export function removeItem(v: string, id: string, by: string): Checklist {
  return mutate(v, (data) => {
    const index = data.items.findIndex((i) => i.id === id);
    if (index < 0) throw new CliUserError(`없는 칸: ${id}`, 'list 로 칸 목록을 본다');
    const at = new Date().toISOString();
    const [item] = data.items.splice(index, 1);
    change(data, id, 'remove', item, null, by, at);
    return true;
  });
}

export function summarize(v: string): ChecklistSummary {
  return summarizeChecklist(listChecklist(v));
}

export interface ChecklistSummary { green: number; yellow: number; red: number; done: number; blocked: string[]; byOwner: Record<string, number>; bySeat: Record<string, number> }

export function summarizeChecklist(data: Checklist): ChecklistSummary {
  const summary = { green: 0, yellow: 0, red: 0, done: 0, blocked: [] as string[], byOwner: Object.create(null) as Record<string, number>, bySeat: Object.create(null) as Record<string, number> };
  for (const item of data.items) {
    summary[item.status]++;
    if (item.status === 'red') summary.blocked.push(item.id);
    const owner = item.owner ?? 'unassigned';
    summary.byOwner[owner] = (summary.byOwner[owner] ?? 0) + 1;
    if (item.owner !== undefined) {
      try {
        const { seat } = parseOwner(item.owner);
        summary.bySeat[seat] = (summary.bySeat[seat] ?? 0) + 1;
      } catch { /* Preserve legacy owner in byOwner without assigning it to a seat. */ }
    }
  }
  return summary;
}

export interface ChecklistGate {
  ok: boolean;
  red: string[];
  undecided: string[];
  blocked: string[];
  moved: string[];
  knownIssues: Array<{ id: string; title: string; evidence: string; knownIssue?: string }>;
  /** Post-publication cells excluded from the pre-publication judgement. */
  postpub?: string[];
  /** Screen cells whose `짝:` line is missing or has an untracked ⏳ — a warning; it never changes `ok`. */
  parity?: Array<{ id: string; why: string }>;
}

const PARITY_LINE = /짝:\s*PWA\s*(.+?)\s*·\s*데스크톱\s*(.+?)\s*·\s*폴드\s*(.+?)\s*·\s*아이폰\s*(.+?)\s*·\s*아이패드\s*(.+?)\s*$/m;
const PARITY_SURFACES = ['PWA', '데스크톱', '폴드', '아이폰', '아이패드'] as const;

/** Why a screen cell's evidence fails the five-surface rule, or null when it passes. */
export function parityGap(evidence: string | undefined): string | null {
  if (!evidence || !/짝:/.test(evidence)) return '근거에 짝: 줄이 없다';
  const match = PARITY_LINE.exec(evidence);
  if (!match) return '짝: 줄에 다섯 열(PWA · 데스크톱 · 폴드 · 아이폰 · 아이패드)이 다 없다';
  const untracked = PARITY_SURFACES.filter((_, i) => match[i + 1]!.includes('⏳') && !/\(칸 /.test(match[i + 1]!));
  return untracked.length ? `⏳ 에 (칸 …) 번호가 없다: ${untracked.join(', ')}` : null;
}

export function checklistGate(v: string): ChecklistGate {
  const result: ChecklistGate = { ok: true, red: [], undecided: [], blocked: [], moved: [], knownIssues: [], postpub: [], parity: [] };
  for (const item of listChecklist(v).items) {
    if (item.kind === 'postpub') { result.postpub!.push(item.id); continue; }
    if (item.kind === 'screen') {
      const why = parityGap(item.evidence);
      if (why) result.parity!.push({ id: item.id, why });
    }
    if (item.status === 'red') result.red.push(item.id);
    if (item.status !== 'yellow') continue;
    if (item.disposition === 'block') result.blocked.push(item.id);
    else if (item.disposition === 'move') result.moved.push(item.id);
    else if (item.disposition === 'known-issue') result.knownIssues.push({ id: item.id, title: item.title, evidence: item.evidence ?? '', ...(item.knownIssue?.trim() ? { knownIssue: item.knownIssue.trim() } : {}) });
    else result.undecided.push(item.id);
  }
  result.ok = result.red.length === 0 && result.undecided.length === 0 && result.blocked.length === 0;
  if (result.postpub!.length) debug.log('release-loop.checklist', 'gate-postpub-excluded', { version: v, ids: result.postpub });
  return result;
}

/** GATE-ENTRY-ALIGN: the cut-time judgement shared by `release run`'s entry check and the checklist-gate node —
 *  past the landing deadline a non-P0 yellow without a disposition is carried (moved); P0 yellow blocks unless OP recorded known-issue. */
export function cutChecklistGate(v: string, landBy: string | null | undefined, now: Date = new Date()): ChecklistGate & { autoMoved: string[] } {
  const { items, history } = listChecklist(v);
  const overdue = landBy !== null && landBy !== undefined && now.getTime() > Date.parse(landBy);
  const autoMoved = overdue ? items.filter((item) => item.kind !== 'postpub' && item.status === 'yellow' && item.priority !== 'P0' && item.disposition === undefined).map((item) => item.id) : [];
  const p0 = items.filter((item) => {
    if (item.kind === 'postpub' || item.status !== 'yellow' || item.priority !== 'P0') return false;
    if (item.disposition === 'known-issue') {
      const decision = [...history].reverse().find((entry) => entry.id === item.id && entry.field === 'disposition' && entry.to === 'known-issue');
      if (decision && isOpFaceSeat(decision.by)) {
        debug.log('release-loop.checklist', 'p0-known-issue-allowed', { version: v, id: item.id, by: decision.by, at: decision.at });
        return false;
      }
    }
    return true;
  }).map((item) => item.id);
  const gate = checklistGate(v);
  gate.undecided = gate.undecided.filter((id) => !autoMoved.includes(id) && !p0.includes(id));
  gate.moved = gate.moved.filter((id) => !p0.includes(id)).concat(autoMoved);
  gate.knownIssues = gate.knownIssues.filter((item) => !p0.includes(item.id));
  gate.blocked.push(...p0.filter((id) => !gate.blocked.includes(id)));
  gate.ok = gate.red.length === 0 && gate.undecided.length === 0 && gate.blocked.length === 0;
  return { ...gate, autoMoved };
}

export function seedFromRoadmap(v: string, markdown: string): Checklist {
  return mutate(v, (data, otherItems) => {
    let added = false;
    for (const line of markdown.split('\n')) {
      const match = /^\|\s*(K\d+[a-z]?[′']?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|/.exec(line);
      if (!match || data.items.some((i) => i.id === match[1])) continue;
      const id = match[1]!;
      const title = match[2]!;
      if (otherItems(id).length) throw new CliUserError(`다른 판에 이미 있는 칸: ${id}`);
      const input: ChecklistAddInput = { id, title, origin: { by: 'generator', generator: 'checklist-seed', purpose: 'work' } };
      const refs = validateAddInput(input);
      const icon = match[3]!.trim();
      const status: ChecklistStatus = icon.startsWith('🟢') ? 'green' : icon.startsWith('🔴') ? 'red' : icon.startsWith('✅') ? 'done' : 'yellow';
      const at = new Date().toISOString();
      const by = process.env.ELANOUS_TRACK || 'cli';
      const item = { ...buildAddedItem(input, refs, by, at), status };
      data.items.push(item);
      change(data, id, 'add', null, item, by, at);
      added = true;
    }
    return added;
  });
}

/** OP-STALL-P0-HOURLY: an open P0 cell whose PR head and branch did not move for this long is a stall OP must see. */
export const P0_STALL_MS = 60 * 60_000;
/** What an observer saw for one cell: the PR head sha, its branch, and when either last changed. */
export interface P0HeadObservation { head: string; branch?: string; lastChangedAt: string }
export interface P0StallMark { head: string; branch: string | null; lastChangedAt: string }
/** Cells already alerted, keyed by cell id — one alert per (head, branch, lastChangedAt) stall. */
export type P0StallAlertState = Record<string, P0StallMark>;
export interface P0StallAlert { id: string; owner: string | null; head12: string; branch: string | null; lastChangedAt: string; stalledMinutes: number }
export interface P0StallTick { alerts: P0StallAlert[]; cleared: string[]; alerted: P0StallAlertState }

function sameP0StallMark(a: P0StallMark, b: P0StallMark): boolean {
  return a.head === b.head && a.branch === b.branch && a.lastChangedAt === b.lastChangedAt;
}

/** Pure: which open P0 cells newly stalled (≥ {@link P0_STALL_MS} without a head/branch change) and which alerts cleared.
 *  An unobserved cell keeps its alert (a missed read is not a recovery); an invalid time never alerts (fail closed). */
export function p0StallAlerts(input: {
  items: readonly ChecklistItem[];
  heads: Readonly<Record<string, P0HeadObservation>>;
  alerted?: P0StallAlertState;
  now: Date;
}): P0StallTick {
  const previous = input.alerted ?? {};
  const alerted: P0StallAlertState = {};
  const alerts: P0StallAlert[] = [];
  const cleared: string[] = [];
  for (const item of input.items) {
    if (item.priority !== 'P0' || item.status === 'green' || item.status === 'done') continue;
    const old = previous[item.id];
    const observed = input.heads[item.id];
    const changedMs = observed ? Date.parse(observed.lastChangedAt) : Number.NaN;
    if (!observed || !observed.head.trim() || !Number.isFinite(changedMs)) { if (old) alerted[item.id] = old; continue; }
    const mark: P0StallMark = { head: observed.head, branch: observed.branch ?? null, lastChangedAt: new Date(changedMs).toISOString() };
    if (old && sameP0StallMark(old, mark)) { alerted[item.id] = old; continue; }
    if (old) cleared.push(item.id);
    const stalledMs = input.now.getTime() - changedMs;
    if (stalledMs < P0_STALL_MS) continue;
    alerted[item.id] = mark;
    alerts.push({ id: item.id, owner: item.owner ?? null, head12: mark.head.slice(0, 12), branch: mark.branch,
      lastChangedAt: mark.lastChangedAt, stalledMinutes: Math.floor(stalledMs / 60_000) });
  }
  for (const id of Object.keys(previous)) if (!(id in alerted) && !cleared.includes(id)) cleared.push(id);
  return { alerts, cleared, alerted };
}

export function p0StallMailBody(alert: P0StallAlert, to = 'OP'): string {
  return `정체 P0 · 칸 ${alert.id} · 주인 ${alert.owner ?? '없음'} · head ${alert.head12}${alert.branch ? ` · 가지 ${alert.branch}` : ''}`
    + ` · 마지막 변화 ${alert.lastChangedAt} · ${alert.stalledMinutes}분 무변화 → ${to} 재배정 판단`;
}

/** One logical mail per stall: a lost or concurrent state write cannot post the same stall twice. */
function p0StallProvenanceKey(alert: P0StallAlert, to = 'OP'): string {
  const identity = createHash('sha256').update([alert.id, alert.head12, alert.branch ?? '', alert.lastChangedAt].join('\0')).digest('hex').slice(0, 24);
  return `coord:p0-stall-${identity}:${to}`;
}

export function p0StallStatePath(version: string): string {
  return join(releaseLedgerRoot(), 'release', version, 'p0-stall-alerts.json');
}

function readP0StallState(path: string): P0StallAlertState {
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const state: P0StallAlertState = {};
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      const mark = value as Partial<P0StallMark> | null;
      if (mark && typeof mark.head === 'string' && typeof mark.lastChangedAt === 'string' && (mark.branch === null || typeof mark.branch === 'string'))
        state[id] = { head: mark.head, branch: mark.branch, lastChangedAt: mark.lastChangedAt };
    }
    return state;
  } catch (error) {
    // Unreadable state re-derives alerts; the mail provenance key keeps them from posting twice.
    debug.log('release-loop.p0-stall', 'state-read-failed', { path, error: String(error).slice(0, 300) }, { level: 'warn' });
    return {};
  }
}

function writeP0StallState(path: string, state: P0StallAlertState): void {
  assertNotTestWritingOps(path, 'write the P0 stall alert state');
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Post one «정체 P0» mail per newly stalled P0 cell — to the reassignment owner (COS-LOOP-V4 PR-3 · op-inbound-budget.yaml RLA
 *  exceptions = hand-assign → decision-routing owner DSP · unreadable table → OP as before) — then persist the alert state. */
export function postP0StallAlerts(input: {
  version: string;
  items: readonly ChecklistItem[];
  heads: Readonly<Record<string, P0HeadObservation>>;
  now?: Date;
}, deps: { statePath?: string; store?: Pick<MsgStore, 'appendWithProvenance'> } = {}): P0StallTick {
  const path = deps.statePath ?? p0StallStatePath(input.version);
  const tick = p0StallAlerts({ items: input.items, heads: input.heads, alerted: readP0StallState(path), now: input.now ?? new Date() });
  if (tick.alerts.length) {
    const owned = deps.store ? null : openMsgStore();
    const store = deps.store ?? owned!;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { exceptionOwner } = require('../kit/mail-door/op-inbound-budget.js') as typeof import('../kit/mail-door/op-inbound-budget.js');
      const route = exceptionOwner('RLA', 'OP');
      for (const alert of tick.alerts)
        store.appendWithProvenance({ from: 'RLA', to: route.to, kind: 'alert', intent: 'alert', body: p0StallMailBody(alert, route.to),
          ...(route.kind ? { refs: [`decision-kind:${route.kind}`, `cell:${alert.id}`] } : {}) }, p0StallProvenanceKey(alert, route.to));
    } finally { owned?.close(); }
  }
  if (tick.alerts.length || tick.cleared.length) writeP0StallState(path, tick.alerted);
  return tick;
}
