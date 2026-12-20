import { hqWriteFrozen } from '../hq/write-freeze.js';
import { defaultMsgStorePath } from './msg-path.js';
import { msgWakeSeam, stewardMailSeam } from './msg-store-seams.js';
import type { MessageEnvelope, MessageOrigin, TaskResultArtifact, TaskResultEnvelope } from './msg-envelope.js';
import { recordFact as recordFedFact } from '../fed-state/ledger.js';
import { RENAMED_LOOP_AGENTS, V2_AGENT_SEATS } from '../loop-agent/seats.js';
import { installDormantGuardianOutbox, enqueueDormantGuardian } from './dormant-guardian-outbox.js';
import { Database } from 'bun:sqlite';
import { recordProxyLesson } from './op-proxy-lesson.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug, redactSecretText } from '../debug/log.js';
import { validateProvenance, type Provenance } from '../provenance/provenance.js';
import { currentReceiptState, hasReceiptTable, latestReceiptIdOn, receiptsCheckNeedsStart, TERMINAL_RECEIPT_STATES, legacyIntent, listReceiptsOn, MSG_RECEIPTS_SCHEMA, recordReceiptOn, type Receipt, type ReceiptInput, type ReceiptQuery, type ReceiptRecordOutcome, type ReceiptSource, type ReceiptState } from './msg-receipts.js';
import { resolveAutoThread } from './msg-thread-auto.js';
import {
  effectiveMsgVerb,
  evaluateAskEscalations,
  isMsgVerb,
  legacyIntentFromVerb,
  MSG_PUBLIC_SUBCOMMANDS,
  MSG_VERBS,
  shouldWakeForVerb,
  verbFromKindIntent,
  type AskEscalation,
  type EscalationCandidate,
  type MsgVerb,
} from './msg-verbs.js';
export {
  effectiveMsgVerb,
  evaluateAskEscalations,
  isMsgVerb,
  legacyIntentFromVerb,
  MSG_PUBLIC_SUBCOMMANDS,
  MSG_VERBS,
  shouldWakeForVerb,
  verbFromKindIntent,
  type AskEscalation,
  type EscalationCandidate,
  type MsgVerb,
};
import { recordReceiptClock } from '../hq/msg-receipt-clock-sink.js';
import { appendLedgerEvent } from './ledger-events.js';
import { ensureLedgerWal, immediateWithLockRetry, openLedgerReadOnly } from './ledger-lock.js';
import { ALL_SEAT_BELL, ringSeatBell } from './seat-bell.js';
import { isLive, mayRetract } from './directive-expiry.js';
import { buildBatonCopyEnvelope, readActiveBatonFile } from './baton-copy.js';
import { appendedBody } from './outbound-coalesce.js';
import { readMailRoutePolicy } from '../kit/mail-route/policy.js';
import { readHandRoutes } from '../kit/mail-route/hand-routes.js';
import { defaultNeedsAck } from '../kit/mail-route/notice.js';
import { ackRequiredSql, consumedByDeliverySql } from '../kit/mail-importance/consume.js';
import { mailDoorOf, normalizeMailDoor } from '../kit/mail-door/index.js';
import { addressVerdict, DeadAddressError, FORWARDED_FROM_REF, readMailAddressBook, type MailAddressBook } from '../kit/mail-door/addresses.js';
import type { CosDoorPolicy } from '../kit/mail-door/cos-door.js';
import { READER_DIGEST_REF, readerDigestBody, readerVerdict, readReaderRegistry, REPLY_OWNER_REF, type ReaderRegistry, type ReaderVerdict } from '../kit/mail-door/readers.js';
import { readAutoReplyPolicy, type AutoReplyPolicy } from '../kit/mail-door/auto-reply.js';
import {
  defaultIncidentModePolicyPath,
  loadIncidentModePolicy,
  readActiveIncident,
  shouldBatchInfoMailDuringIncident,
  type IncidentModePolicy,
} from '../ops/incident-mode.js';

/** COS 문 for a sim / test store: the table ⊕ the steward's tick age (null = unknown → fail-open). */
export interface CosDoorOption {
  readonly policy: CosDoorPolicy; stewardAgeMs(nowMs: number): number | null;
  /** COS-LOOP-V4 PR-3 guard table (op-inbound-budget.yaml) for an injected door (sims) · the live door reads the shipped one. */
  readonly budget?: import('../kit/mail-door/op-inbound-budget.js').OpInboundBudget | null;
}
import { OP_DIGEST_RECIPIENT, OP_DIGEST_SENDER, OP_DIGEST_TOP, needsDecision, opDigestFolds, renderOpDigest, landGraphException, type ParkedItem } from './op-machine-digest.js';

/** Explicit cause identifiers are opaque and must be unambiguous; never infer one from mail text. */
function explicitCauseKey(message: MessageEnvelope): string | null {
  const keys = (message.refs ?? []).filter(ref => /^(?:causeRef|dedupKey):/i.test(ref));
  if (keys.length !== 1) return null;
  const match = /^(causeRef|dedupKey):([^\s:][^\s]*)$/i.exec(keys[0]!);
  return match ? `${match[1]!.toLowerCase() === 'causeref' ? 'causeRef' : 'dedupKey'}:${match[2]}` : null;
}

export function messageCauseKey(message: MessageEnvelope): string | null {
  return /^(?:status|receipt)$/i.test(message.kind ?? '') ? explicitCauseKey(message) : null;
}

/** Explicitly protected messages must never be folded, even into another protected message. */
export function causeFoldProtected(message: MessageEnvelope): boolean {
  return message.origin?.kind === 'human' || deriveMessageFromKind(message.from) === 'human'
    || Boolean(message.crownDirective?.trim()) || (message.priority ?? 0) >= 1
    || message.intent === 'alert' || /^(?:alert|urgent|security|decision|request|question)$/i.test(message.kind ?? '')
    || /(?:🚨|\b(?:urgent|security)\b|긴급|보안)/i.test(message.body)
    || (message.refs ?? []).some(ref => /^(?:security|urgent)(?::|$)/i.test(ref));
}
import { elsJournalPath, loadJournal } from '../els/journal.js';
import type { SpaceJournal } from '../els/space.js';
/** Resolve only an unambiguous seat-to-space binding. Never infer a coordinator from a seat name. */
export function mailCoordinatorOf(journal: SpaceJournal, seat: string): string | undefined {
  const active = journal.panes.filter(pane => pane.state !== 'exited' && pane.exitedAt === undefined && pane.ptyId !== '');
  const paneSeat = (pane: typeof active[number]): string | undefined =>
    (pane.seatIdentity ?? /(?:^|\/)seats\/([^/]+)/.exec(pane.cwd)?.[1])?.toUpperCase();
  const workspaceId = (pane: typeof active[number]): string | undefined =>
    journal.tabs.find(tab => tab.id === pane.tabId)?.workspaceId;
  const spaces = new Set(active.filter(pane => paneSeat(pane) === seat)
    .map(workspaceId).filter((id): id is string => !!id));
  if (spaces.size > 1) throw new Error(`ambiguous workspace for ${seat}`);
  const workspace = journal.workspaces.find(ws => spaces.has(ws.id));
  const coordinator = workspace?.coordinatorSeat ? canonicalSeatId(workspace.coordinatorSeat) : undefined;
  // A persisted assignment is not enough: restored/exited panes cannot receive a doorbell.
  return coordinator && active.some(pane => workspaceId(pane) === workspace?.id && paneSeat(pane) === coordinator)
    ? coordinator : undefined;
}

// The envelope shapes live in the leaf msg-envelope.ts so helpers msg-store imports (baton-copy) can name them without a cycle (CHAIN-CUT-7).
export type { MessageEnvelope, MessageOrigin, TaskResultArtifact, TaskResultEnvelope } from './msg-envelope.js';

export interface Message extends MessageEnvelope {
  id: number;
  createdAt: string;
  /** SCHEMA-V2 row version (2 from mf2 on; rows predating it read as 1). */
  schemaVersion?: number;
  /** Populated by every read path when the kind is known. Absent when the sender matches no
   *  known kind and the caller did not supply origin (unknown is not asserted as system). */
  origin?: MessageOrigin;
  /** ELN-MSG-POST-IDEMPOTENT: this post matched a stored one (same sender · recipient · body within the dedupe window);
   *  no row was written and this is the stored message. Only ever set on a `post` result. */
  deduped?: true;
  /** SEAT-MAIL #16 — on a deduped `post` result: how many times this mail has now been sent (the first row's counter,
   *  this suppressed send included), when the last repeat arrived, and why it was suppressed. */
  repeatCount?: number;
  lastRepeatAt?: string;
  repeatReason?: string;
  /** HAND-RAISE-DOMAIN-ROUTING — on a deduped `post` result: the same ✋ ask (sender · `hand-ask:<root>:<cell>`) was
   *  posted as this row inside the hand dedupe window; the sender is answered by reference to it, no new row. */
  handAskRepeat?: true;
  /** SEAT-MAIL #24 — on a sender-entrance `post` result (dedupe on): the original message ID this reply auto-acked
   *  for the replying seat. One per-message ack row; the cursor never moves. Absent when the original is not
   *  addressed to the replying seat (ALL · group · another seat) and on every opted-out entrance (`--no-dedupe`,
   *  programmatic producers). */
  autoAcked?: number;
  /** SIGNAL-DIET-OP-DIGEST — this machine mail to OP was parked for the 30-min digest (the parked item id). When the
   *  park itself flushed the digest, the returned row IS the digest mail. */
  digested?: number;
}

export type ConsumedDoorPost = { from: string; to: string } & (
  | { consumed: 'receipt' | 'reply-loop'; originalId: number }
  | { consumed: 'wake' }
);
export type MessagePostResult = Message | ConsumedDoorPost;

type PostOptions = { dedupe?: boolean; attemptToken?: string };
/** Select the consumption-aware return type. Door policy applies in every call mode. */
type OutcomeMode = { outcome: true };
type PostIdentity = { scope: 'provenance' | 'request' | 'attempt'; key: string; payloadSha?: string };

/** ELS-ORCH-TASK-ENVELOPE §2 — a `collect` result: the chain's replies, per-sender receipt states, and the counts. */
export interface CollectResult {
  /** Reply rows carrying the correlationId (the `reply_to` thread is `listThread`'s, not this). */
  replies: Message[];
  /** The sender's furthest receipt on the replied-to message, per reply sender. */
  receipts: Record<string, ReceiptState>;
  done: number;
  failed: number;
  pending: number;
  /** A `timeoutMs` expiry returns the partial result instead of throwing. */
  timedOut: boolean;
}

/** ELN-MSG-POST-IDEMPOTENT — default dedupe window. Justification: the 11-18 JUD retry loop re-sent one report 13 times
 *  over 5 min 16 s (#87715…#87739). SEAT-MAIL #16 (OP decision 11-19): 30 min — a mail with no explicit origin-key that
 *  repeats with the same sender · normalized body · evidence sha · structural metadata inside 30 min is a repeat, not a
 *  new report (a standing report that carries a new evidence sha or a changed body still goes through). INBOX-9: a code
 *  constant — the former env override is retired (the environment is ignored); only the store option (0 = off) overrides it. Only sender entrances opt in (`msg post` — `--no-dedupe` skips it — and the MsgPost
 *  tool); programmatic producers keep exact append. */
export const MSG_DEDUPE_WINDOW_MS = 30 * 60_000; // 출처: 내부 문서 `QUEUE-OVERLAPS` — INBOX-9 · was ELANOUS_MSG_DEDUPE_WINDOW_MS env

function resolveDedupeWindowMs(option: number | undefined): number {
  return option !== undefined && Number.isFinite(option) && option >= 0 ? option : MSG_DEDUPE_WINDOW_MS;
}

/** SEAT-MAIL #16 — the repeat comparison's body: trimmed, every space/tab run folded to one space (line breaks and
 *  other separators stay — a body that differs in them is a different mail). */
export function normalizeRepeatBody(body: string): string {
  return body.replace(/[ \t]+/g, ' ').trim();
}

/** SEAT-MAIL #16 — the evidence sha of a send: the first sha-shaped (7-40 hex) token inside its refs, lower-cased;
 *  '' when there is none (a missing sha compares as empty). */
export function repeatEvidenceSha(refs: readonly string[] | undefined): string {
  for (const ref of refs ?? []) {
    const match = /(?<![0-9a-zA-Z])[0-9a-fA-F]{7,40}(?![0-9a-zA-Z])/.exec(ref);
    if (match) return match[0].toLowerCase();
  }
  return '';
}

/** The idempotency key's body part — hex sha256 of the exact UTF-8 body. */
export function messageBodySha256(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** Busy wait for every connection this module opens (writers and read-only readers alike). */
export const MSG_BUSY_TIMEOUT_MS = 5_000;

export interface UnreadRecipient {
  recipient: string;
  count: number;
}

export const SEAT_ALIASES: Readonly<Record<string, string>> = {
  S: 'OP', OP: 'OP', COO: 'OP',
  T: 'MK', MK: 'MK', CMO: 'MK',
  O: 'TC', TC: 'TC', CTO: 'TC',
  F: 'UX', UX: 'UX', CXO: 'UX',
};

/** HAND-NAME-GENERAL — the registry's old-name → seat map (seat-registry.json `aliases`). Test seam: {@link setSeatAliasReader}. */
let seatAliasReader: (() => ReadonlyMap<string, string>) | null = null;
const liveSeatAliases = (): ReadonlyMap<string, string> => {
  try {
    const { resolveSeatStateRoot } = msgWakeSeam();
    const reg = require('../loops/seat-registry.js') as typeof import('../loops/seat-registry.js');
    return reg.registryAliasMap(reg.seatRegistryPath(resolveSeatStateRoot()));
  } catch { return new Map(); }
};
/** Replace the registry alias reader (tests · sims); null = the live registry. */
export function setSeatAliasReader(reader: (() => ReadonlyMap<string, string>) | null): void { seatAliasReader = reader; }

/** Normalize historic role names and renamed seats (registry aliases) to the current seats; leave other valid seats usable. */
export function canonicalSeatId(value: string): string {
  if (typeof value !== 'string') throw new TypeError('seat must be a string');
  const seat = value.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) throw new Error('invalid seat ID');
  if (Object.hasOwn(SEAT_ALIASES, seat)) return SEAT_ALIASES[seat]!;
  let renamed: string | undefined;
  try { renamed = (seatAliasReader ?? liveSeatAliases)().get(seat); } catch { renamed = undefined; }
  return renamed ?? seat;
}

/**
 * SEAT-INBOX-PROTOCOL §1b back-compat across the known range only. A sender naming a registered
 * seat (alias or canonical) is that seat's agent body; a HUMAN-family sender is a person; TA/TOOL
 * senders are tool authors. Anything else is unknown — never asserted as agent or system.
 */
export function deriveMessageFromKind(sender: string): 'human' | 'agent' | 'tool' | null {
  const seat = sender.trim().toUpperCase();
  if (Object.hasOwn(SEAT_ALIASES, seat)) return 'agent';
  if (seat === 'HUMAN' || seat.startsWith('HUMAN-') || seat === 'PERSON' || seat === 'USER') return 'human';
  if (seat === 'TA' || seat.startsWith('TA-') || seat === 'TOOL' || seat.startsWith('TOOL-')) return 'tool';
  return null;
}

/** Structural origin for a sender-derived row. Unknown names stay unknown (no invented kind). */
function derivedOrigin(sender: string): MessageOrigin | undefined {
  const kind = deriveMessageFromKind(sender);
  if (kind === null) return undefined;
  return { kind, seat: sender };
}

/** Normalize the public message address syntax while keeping seat IDs backward compatible. */
/** Loop agents (LOOP-AGENT v2) that read their own mail: `loop:<id>` → seat id. */
export const LOOP_AGENT_SEATS: Readonly<Record<string, string>> = { 'judge-butler': 'JUDGE-BUTLER', guardian: 'GUARDIAN' };

export function canonicalMessageAddress(value: string): string {
  if (typeof value !== 'string') throw new TypeError('message address must be a string');
  const address = value.trim();
  if (/^@coordinator$/i.test(address)) return '@coordinator';
  if (/^seat:/i.test(address)) return canonicalSeatId(address.slice(address.indexOf(':') + 1));
  // LOOP-AGENT v2 address (ELS-CHANNEL design · until the channel lands): `loop:judge-butler` → its mail seat `JUDGE-BUTLER`.
  // Only loop agents with a voice are addressable; any other `loop:` name stays invalid.
  const loopAgent = /^loop:([a-z][a-z0-9-]{0,62})$/i.exec(address);
  if (loopAgent && Object.hasOwn(LOOP_AGENT_SEATS, loopAgent[1]!.toLowerCase())) return LOOP_AGENT_SEATS[loopAgent[1]!.toLowerCase()]!;
  // SUPERVISOR-REVIVE-1127: the v2 supervisors on the generic shell (src/loop-agent/seats.ts).
  if (loopAgent && Object.hasOwn(V2_AGENT_SEATS, loopAgent[1]!.toLowerCase())) return V2_AGENT_SEATS[loopAgent[1]!.toLowerCase()]!;
  // DSP-RENAME: a renamed agent's old id (`loop:hand-steward` in old scripts) → the new agent's address
  const renamed = loopAgent && Object.hasOwn(RENAMED_LOOP_AGENTS, loopAgent[1]!.toLowerCase()) ? RENAMED_LOOP_AGENTS[loopAgent[1]!.toLowerCase()]! : null;
  if (renamed && Object.hasOwn(V2_AGENT_SEATS, renamed)) return V2_AGENT_SEATS[renamed]!;
  if (/^group:/i.test(address)) {
    const name = address.slice(address.indexOf(':') + 1).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw new Error('invalid group name');
    return name === 'all' ? 'ALL' : `group:${name}`;
  }
  const session = /^session:([A-Za-z0-9_.-]{1,128})$/i.exec(address);
  if (session) return `session:${session[1]}`;
  const pane = /^pane:([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+)$/i.exec(address)
    ?? /^([A-Za-z0-9_.-]+:p[0-9]+)$/i.exec(address);
  if (pane) return `pane:${pane[1]}`;
  const seatPane = /^([A-Za-z][A-Za-z0-9_-]{0,63})\/([A-Za-z0-9_.-]+)$/.exec(address);
  if (seatPane) return `${canonicalSeatId(seatPane[1]! )}/${seatPane[2]}`;
  return canonicalSeatId(address);
}

function canonicalGroupAddress(value: string): string {
  const address = canonicalMessageAddress(/^group:/i.test(value.trim()) ? value : `group:${value}`);
  if (!address.startsWith('group:')) throw new Error('group address must be group:<name>');
  return address;
}

/** Check untrusted input before opening the DB or executing a write. */
/** ELS-ORCH-TASK-ENVELOPE §1 — validate the result envelope (absent reads as absent; any other off-spec shape throws). */
function validateTaskResult(input: unknown): TaskResultEnvelope | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('result must be an object');
  const record = input as Record<string, unknown>;
  if (record.state !== 'done' && record.state !== 'failed') throw new Error('result.state must be done or failed');
  if (record.artifacts !== undefined && record.artifacts !== null) {
    if (!Array.isArray(record.artifacts)) throw new Error('result.artifacts must be an array');
    for (const item of record.artifacts) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('result.artifacts entries must be objects');
      const artifact = item as Record<string, unknown>;
      if (typeof artifact.path !== 'string' || !artifact.path.trim()) throw new Error('result.artifacts entries need a nonempty path');
      if (typeof artifact.sha !== 'string' || !artifact.sha.trim()) throw new Error('result.artifacts entries need a nonempty sha');
    }
  }
  if (record.summary !== undefined && record.summary !== null && typeof record.summary !== 'string') throw new Error('result.summary must be a string');
  return {
    state: record.state,
    ...(Array.isArray(record.artifacts) ? { artifacts: record.artifacts as TaskResultArtifact[] } : {}),
    ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
  };
}

export function validateMessageEnvelope(input: unknown): MessageEnvelope {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('message must be an object');
  const record = input as Record<string, unknown>;
  const fromAddress = canonicalMessageAddress(record.from as string);
  // MSG-FILTERS-RELAX: a sub-seat (`MK/graphics`), pane or session address may send — the reply goes back to that same
  // address. Only ALL and group:* stay refused: they name many readers, not one sender.
  if (fromAddress.startsWith('group:') || fromAddress === '@coordinator') throw new Error('sender must be a seat');
  const from = fromAddress;
  const to = canonicalMessageAddress(record.to as string);
  if (from === 'ALL') throw new Error('ALL cannot send messages');
  if (from.startsWith('group:')) throw new Error('sender must be a seat');
  if (typeof record.body !== 'string' || !record.body.trim()) throw new Error('message body must be nonempty');
  // MSG-FILTERS-RELAX: any kind tag is accepted and stored (trimmed, lowercased); an empty tag is the same as none.
  const kind = record.kind === undefined || record.kind === null ? undefined : String(record.kind).trim().toLowerCase() || undefined;
  const replyTo = record.replyTo;
  if (replyTo !== undefined && (typeof replyTo !== 'number' || !Number.isSafeInteger(replyTo) || replyTo < 1)) {
    throw new Error('replyTo must be a positive integer message ID');
  }
  if (record.expiresAt !== undefined && (typeof record.expiresAt !== 'string' || !Number.isFinite(Date.parse(record.expiresAt)))) throw new Error('expiresAt must be an ISO timestamp');
  if (record.priority !== undefined && (typeof record.priority !== 'number' || !Number.isFinite(record.priority))) throw new Error('priority must be a finite number');
  if (record.supersedes !== undefined && (typeof record.supersedes !== 'number' || !Number.isSafeInteger(record.supersedes) || record.supersedes < 1)) throw new Error('supersedes must be a positive message ID');
  if (record.provenance !== undefined && !validateProvenance(record.provenance)) throw new Error('invalid message provenance');
  // MSG-FILTERS-RELAX: an unknown intent is not a refusal — the ledger column only holds the four canonical intents
  // (schema CHECK), so it is stored as `info` and the caller's word is kept as an `intent:<word>` ref.
  const rawIntent = record.intent === undefined || record.intent === null ? undefined : String(record.intent).trim().toLowerCase() || undefined;
  const intent = rawIntent === undefined || ['request', 'decision', 'info', 'alert'].includes(rawIntent) ? rawIntent : 'info';
  const rawVerb = record.verb === undefined || record.verb === null ? undefined : String(record.verb).trim().toLowerCase() || undefined;
  if (rawVerb !== undefined && !isMsgVerb(rawVerb)) {
    throw new Error(`verb must be one of ${MSG_VERBS.join(', ')}`);
  }
  const verb = rawVerb as MsgVerb | undefined;
  // MSG-FILTERS-RELAX: a single ref or non-string refs are kept as strings; an empty list is the same as none.
  const refs = [
    ...(record.refs === undefined || record.refs === null ? []
      : (Array.isArray(record.refs) ? record.refs : [record.refs]).map(item => String(item)).filter(item => item.trim() !== '')),
    ...(rawIntent !== undefined && rawIntent !== intent ? [`intent:${rawIntent}`] : []),
  ];
  if (record.deadlineAt !== undefined && (typeof record.deadlineAt !== 'string' || !Number.isFinite(Date.parse(record.deadlineAt)))) throw new Error('deadlineAt must be an ISO timestamp');
  if (record.needsAck !== undefined && typeof record.needsAck !== 'boolean') throw new Error('needsAck must be a boolean');
  // MSG-FILTERS-RELAX: no length cap on the completion condition; an empty one is the same as none.
  const doneWhen = typeof record.doneWhen === 'string' && record.doneWhen.trim() ? record.doneWhen.trim() : undefined;
  const crownDirective = record.crownDirective === undefined || record.crownDirective === null ? undefined : String(record.crownDirective).trim() || undefined;
  if (record.origin !== undefined && (typeof record.origin !== 'object' || record.origin === null || Array.isArray(record.origin)
      || !['human', 'agent', 'system', 'tool'].includes((record.origin as { kind?: unknown }).kind as string))) throw new Error('origin.kind must be human, agent, system, or tool');
  // ELS-ORCH-TASK-ENVELOPE §1 — correlation id: one nonempty whitespace-free token; blank is the same as absent.
  const correlationId = record.correlationId === undefined || record.correlationId === null ? undefined : String(record.correlationId).trim() || undefined;
  if (correlationId !== undefined && /\s/.test(correlationId)) throw new Error('correlationId must not contain whitespace');
  const result = validateTaskResult(record.result);
  // CROWN-GOAL-APPLY — one goal line; blank is the same as absent.
  const goal = typeof record.goal === 'string' && record.goal.trim() ? record.goal.replace(/\s+/g, ' ').trim() : undefined;
  const door = normalizeMailDoor(record.door);
  if (record.goal !== undefined && record.goal !== null && typeof record.goal !== 'string') throw new Error('goal must be a string');
  // MSG-FILTERS-RELAX: an unknown field is ignored (and logged), never a refused message.
  const unknownFields = Object.keys(record).filter(key => !['from', 'to', 'body', 'kind', 'replyTo', 'expiresAt', 'priority', 'supersedes', 'provenance', 'intent', 'verb', 'refs', 'deadlineAt', 'doneWhen', 'needsAck', 'crownDirective', 'correlationId', 'result', 'origin', 'goal', 'door'].includes(key));
  if (unknownFields.length > 0) {
    try { debug.log('msg', 'msg.envelope.unknown-fields-ignored', { fields: unknownFields }, { level: 'warn' }); } catch { /* observability is fail-open */ }
  }
  return {
    from, to, body: record.body,
    ...(kind === undefined ? {} : { kind }),
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(record.expiresAt === undefined ? {} : { expiresAt: normalizeExpiry(record.expiresAt as string) }),
    ...(record.priority === undefined ? {} : { priority: record.priority as number }),
    ...(record.supersedes === undefined ? {} : { supersedes: record.supersedes as number }),
    ...(record.provenance === undefined ? {} : { provenance: Object.freeze({ ...(record.provenance as Provenance) }) }),
    ...(intent === undefined ? {} : { intent: intent as MessageEnvelope['intent'] }),
    ...(verb === undefined ? {} : { verb }),
    ...(refs.length === 0 ? {} : { refs }),
    ...(record.deadlineAt === undefined ? {} : { deadlineAt: record.deadlineAt as string }),
    ...(doneWhen === undefined ? {} : { doneWhen }),
    ...(record.needsAck === undefined ? {} : { needsAck: record.needsAck as boolean }),
    ...(crownDirective === undefined ? {} : { crownDirective }),
    ...(correlationId === undefined ? {} : { correlationId }),
    ...(result === undefined ? {} : { result: Object.freeze({ ...result }) }),
    ...(goal === undefined ? {} : { goal }),
    ...(door === undefined ? {} : { door }),
    ...(record.origin === undefined ? {} : { origin: normalizeMessageOrigin(record.origin as Record<string, unknown>, from) }),
  };
}

function normalizeMessageOrigin(value: Record<string, unknown>, sender: string): MessageOrigin {
  const kind = value.kind as MessageOrigin['kind'];
  // MSG-FILTERS-RELAX: seat mail between one operator's seats is not a security boundary — a sender that differs from
  // the real caller is stored, and origin.seat records that caller instead of refusing the message.
  const seat = typeof value.seat === 'string' && value.seat.trim() ? value.seat.trim() : sender;
  // An omitted seat carries the sender, so a reread does not differ.
  // false is a real value (the public type allows it) and must survive a reread, not be dropped.
  return { kind, seat,
    ...(typeof value.delegatedByCrown === 'boolean' ? { delegatedByCrown: value.delegatedByCrown } : {}) };
}

function normalizeExpiry(value: string): string {
  const normalized = new Date(value).toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(normalized)) throw new Error('expiresAt must be within years 0000 through 9999');
  return normalized;
}

function validCursor(cursor: number): number {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('cursor must be a nonnegative safe integer');
  return cursor;
}

function hasGroupMembershipTable(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'msg_group_memberships'")
    .get() as { count: number }).count > 0;
}
function hasMessageAckTable(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'msg_message_acks'").get() as { count: number }).count > 0;
}
function hasEnvelopeMetadata(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'expires_at'").get() as { count: number }).count > 0;
}
function envelopeMetaSql(db: Database, qualified: boolean): string {
  return hasEnvelopeMetadata(db)
    ? (qualified ? 'm.expires_at, m.priority, m.supersedes' : 'expires_at, priority, supersedes')
    : 'NULL AS expires_at, NULL AS priority, NULL AS supersedes';
}

/** The unread set's WHERE (cursor · expiry · ack · direct/ALL/group) and its bound parameters — one definition for every unread read. */
function unreadWhereOn(db: Database, to: string, after?: number): { where: string; params: Array<string | number> } {
  const hasAcks = hasMessageAckTable(db);
  const hasMetadata = hasEnvelopeMetadata(db);
  const hasGroups = hasGroupMembershipTable(db);
  const ackClause = hasAcks ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id=m.id AND a.recipient=?)' : '';
  const expiryClause = hasMetadata ? "AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday('now'))" : '';
  const groupClause = hasGroups ? ` OR EXISTS (
        SELECT 1 FROM msg_group_memberships gm WHERE gm.address = m.recipient AND gm.seat = ?
          AND m.id > gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id <= gm.left_after_id)
      )` : '';
  return {
    where: `m.id > ${after === undefined ? 'COALESCE((SELECT last_id FROM msg_cursors WHERE recipient = ?), 0)' : '?'}
      ${expiryClause} ${ackClause}
      AND (m.recipient = ? OR (m.recipient = 'ALL' AND m.sender <> ?)${groupClause})`,
    params: [after ?? to, ...(hasAcks ? [to] : []), to, to, ...(hasGroups ? [to] : [])],
  };
}

/**
 * MSG-LEDGER-RETENTION-INDEX ② — 미읽음 팔(direct · ALL 방송 · group:*): UNION SELECT 로 나눈다.
 * 각 팔은 (recipient, id, sender, expires_at) 커버 색인을 타고 들어가 OR 절 전수 행 훑기가 없다.
 * UNION 은 id 가 팔마다 배타적이라(수신자가 단일값) 중복 제거 비용 없이 legacy OR 술어와 동치다.
 */
export function unreadArmsOn(db: Database, to: string, after?: number): { sql: string; params: Array<string | number> } {
  const recipient = canonicalMessageAddress(to);
  if (recipient === 'ALL') throw new Error('ALL is a broadcast topic, not a recipient');
  const hasAcks = hasMessageAckTable(db);
  const hasMetadata = hasEnvelopeMetadata(db);
  const hasGroups = hasGroupMembershipTable(db);
  const expiry = hasMetadata ? "AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday('now'))" : '';
  const ack = hasAcks ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = ?)' : '';
  const bound = after === undefined ? 'COALESCE((SELECT last_id FROM msg_cursors WHERE recipient = ?), 0)' : '?';
  const boundParams: Array<string | number> = after === undefined ? [recipient] : [after];
  const arms = [
    `SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      WHERE m.id > ${bound} AND m.recipient = ? ${expiry} ${ack}`,
    `SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      WHERE m.recipient = 'ALL' AND m.sender <> ? AND m.id > ${bound} ${expiry} ${ack}`,
  ];
  const params: Array<string | number> = [
    ...boundParams, recipient, ...(hasAcks ? [recipient] : []),
    recipient, ...boundParams, ...(hasAcks ? [recipient] : []),
  ];
  if (hasGroups) {
    arms.push(`SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      JOIN msg_group_memberships gm ON gm.address = m.recipient AND gm.seat = ?
      WHERE m.id > gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id <= gm.left_after_id)
        AND m.id > ${bound} ${expiry} ${ack}`);
    params.push(recipient, ...boundParams, ...(hasAcks ? [recipient] : []));
  }
  return { sql: arms.join(' UNION '), params };
}

/**
 * Who the unread set came from, when that is one agent seat (ELN-SEAT-SAY · MSG-SOURCE-HIERARCHY): every unread row has
 * the same sender and its structural kind is `agent` (B1-A `from_kind`, or the §1b sender-shape rule for a v1 row).
 * Mixed senders, a non-agent sender, or no unread → null (the waker then says «system», never a guess).
 */
export interface UnreadSource {
  seat: string; intent?: string; latestId: number;
  /** The latest message's A217 due. */
  deadlineAt?: string;
  /** The unread messages themselves, oldest first — what that seat actually wrote (MSG-SOURCE-HIERARCHY: shown under its head). */
  messages: ReadonlyArray<{ id: number; body: string }>;
}

function unreadSourceOn(db: Database, to: string): UnreadSource | null {
  const { where, params } = unreadWhereOn(db, to);
  const fromKind = columnPresent(db, 'from_kind') ? 'm.from_kind' : 'NULL';
  const intent = columnPresent(db, 'intent') ? 'm.intent' : 'NULL';
  const deadline = columnPresent(db, 'deadline_at') ? 'm.deadline_at' : 'NULL';
  // MSG-RECEIPTS-FOLLOWUP ③ (#84659 A③): decide on sender · kind first — bodies are read only for a batch that IS one agent seat.
  const rows = db.query(`SELECT m.id AS id, m.sender AS sender, m.kind AS kind, ${fromKind} AS from_kind, ${intent} AS intent, ${deadline} AS deadline_at
    FROM msg_messages m WHERE ${where} ORDER BY m.id DESC LIMIT 1001`)
    .all(...params) as Array<{ id: number; sender: string; kind: string | null; from_kind: string | null; intent: string | null; deadline_at: string | null }>;
  const latest = rows[0];
  if (latest === undefined || rows.length > 1000) return null;
  const kindOf = (row: typeof latest) => row.from_kind ?? derivedOrigin(row.sender)?.kind ?? null;
  if (rows.some(row => row.sender !== latest.sender || kindOf(row) !== 'agent')) return null;
  const ids = rows.map(row => row.id);
  const bodies = new Map((db.query(`SELECT id, body FROM msg_messages WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ id: number; body: string }>)
    .map(row => [row.id, row.body] as const));
  return { seat: latest.sender, intent: latest.intent ?? legacyIntent(latest.kind), latestId: latest.id,
    ...(latest.deadline_at ? { deadlineAt: latest.deadline_at } : {}),
    messages: rows.map(row => ({ id: row.id, body: bodies.get(row.id) ?? '' })).reverse() };
}

/** Unread count ⊕ newest unread ID for one recipient (same predicate as `unreadCountOn`). */
function unreadSummaryOn(db: Database, to: string): { count: number; maxId: number | null } {
  // MSG-LEDGER-RETENTION-INDEX ② — 요약/badge 경로도 같은 UNION 팔 술어로 센다(커버 색인만 탄다).
  const arms = unreadArmsOn(db, to);
  const row = db.query(`SELECT COUNT(*) AS count, MAX(id) AS max_id FROM (${arms.sql})`)
    .get(...arms.params) as { count: number; max_id: number | null };
  return { count: row.count, maxId: row.max_id ?? null };
}

function unreadCountOn(db: Database, to: string): number {
  // MSG-LEDGER-RETENTION-INDEX ② — UNION 팔로 센다(각 팔은 (recipient, id) 커버 색인만 탄다).
  const arms = unreadArmsOn(db, to);
  return (db.query(`SELECT COUNT(*) AS count FROM (${arms.sql})`).get(...arms.params) as { count: number }).count;
}

interface MessageRow {
  id: number;
  sender: string;
  recipient: string;
  body: string;
  kind: string | null;
  reply_to: number | null;
  created_at: string;
  expires_at?: string | null;
  priority?: number | null;
  supersedes?: number | null;
  provenance_json?: string | null;
  from_kind?: 'human' | 'agent' | 'system' | 'tool' | null;
  intent?: 'request' | 'decision' | 'info' | 'alert' | null;
  verb?: MsgVerb | null;
  refs_json?: string | null;
  deadline_at?: string | null;
  done_when?: string | null;
  needs_ack?: number | null;
  crown_directive?: string | null;
  schema_version?: number | null;
  body_ref_json?: string | null;
  origin_seat?: string | null;
  origin_delegated?: number | null;
  correlation_id?: string | null;
  result_json?: string | null;
  goal_text?: string | null;
  door?: string | null;
}

function fromRow(row: MessageRow): Message {
  // v1 rows (NULL intent/needs_ack) normalize per SEAT-INBOX-PROTOCOL §5: needsAck NULL→false,
  // intent NULL→the §1b legacy-kind table (`legacyIntent`: the four values keep themselves · question/ask→request ·
  // supervisor→alert · the rest→info).
  const intent = row.intent ?? legacyIntent(row.kind);
  const origin = messageOriginFromRow(row);
  return { id: row.id, from: row.sender, to: row.recipient, body: row.body,
    ...(row.kind === null ? {} : { kind: row.kind }),
    ...(row.reply_to == null ? {} : { replyTo: row.reply_to }),
    ...(row.expires_at == null ? {} : { expiresAt: row.expires_at }),
    ...(row.priority == null ? {} : { priority: row.priority }),
    ...(row.supersedes == null ? {} : { supersedes: row.supersedes }),
    intent,
    ...(row.verb == null ? {} : { verb: row.verb }),
    ...(parseStoredRefs(row.refs_json) ? { refs: parseStoredRefs(row.refs_json)! } : {}),
    ...(row.deadline_at == null ? {} : { deadlineAt: row.deadline_at }),
    ...(row.done_when == null ? {} : { doneWhen: row.done_when }),
    needsAck: row.needs_ack === 1,
    ...(row.correlation_id == null ? {} : { correlationId: row.correlation_id }),
    ...(parseStoredResult(row.result_json) ? { result: parseStoredResult(row.result_json)! } : {}),
    ...(row.crown_directive == null ? {} : { crownDirective: row.crown_directive }),
    ...(row.goal_text == null ? {} : { goal: row.goal_text }),
    ...(row.door == null ? {} : { door: row.door }),
    ...(parseStoredProvenance(row.provenance_json) ? { provenance: parseStoredProvenance(row.provenance_json)! } : {}),
    ...(origin ? { origin } : {}),
    schemaVersion: row.schema_version ?? 1,
    createdAt: row.created_at };
}

/**
 * Stored from_kind wins across the §1b four-value range; a NULL/absent value (v1 ledgers before
 * the column existed) falls back to deriving agent|system from the sender. A stored crown_directive
 * marks §1 crown delegation on any kind; human/agent/tool origins carry the sender as their seat.
 */
function messageOriginFromRow(row: MessageRow): MessageOrigin | undefined {
  const stored = row.from_kind;
  const known = stored === 'human' || stored === 'agent' || stored === 'system' || stored === 'tool';
  if (!known && stored != null) return undefined;
  const derived = known ? null : deriveMessageFromKind(row.sender);
  if (!known && derived === null) return undefined;
  const kind = (known ? stored : derived) as MessageOrigin['kind'];
  // undefined = the column is absent (pre-origin ledger). null = the writer omitted the seat.
  // Both keep the sender: a system row's seat is the sender too, and a migration NULL is not
  // "the writer omitted the seat".
  const seat = row.origin_seat == null ? row.sender : row.origin_seat;
  const delegated = row.origin_delegated === 1 || (row.origin_delegated == null && !!row.crown_directive);
  const delegatedFalse = row.origin_delegated === 0;
  return { kind,
    ...(seat ? { seat } : {}),
    ...(delegated ? { delegatedByCrown: true } : {}),
    ...(delegatedFalse ? { delegatedByCrown: false } : {}) };
}

function parseStoredRefs(json: string | null | undefined): string[] | undefined {
  if (!json) return undefined;
  try {
    const value: unknown = JSON.parse(json);
    if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value as string[];
  } catch { /* corrupt refs metadata is unknown */ }
  return undefined;
}

/** ELS-ORCH-TASK-ENVELOPE §1 — a stored result envelope (result_json); corrupt or off-spec shapes read as absent. */
function parseStoredResult(json: string | null | undefined): TaskResultEnvelope | undefined {
  if (!json) return undefined;
  try { return validateTaskResult(JSON.parse(json)); } catch { /* corrupt result metadata is unknown */ }
  return undefined;
}

function parseStoredProvenance(json: string | null | undefined): Provenance | undefined {
  if (json) {
    try { const value: unknown = JSON.parse(json); if (validateProvenance(value)) return value; } catch { /* corrupt or legacy metadata is unknown */ }
  }
  return undefined;
}

/** SQLite owns both append order and per-recipient acknowledgement progress. */
/** MAIL-CAPS-IMPORTANCE — the same ✋ escalated twice inside this window folds into its first row (no count cap any more). */
export const HAND_ESCALATION_MAIL_WINDOW_MS = 10 * 60_000;

export class MsgStore {
  readonly db: Database;
  private readonly dbPath: string;
  private readonly clock: () => Date;
  private readonly readOnlyStore: boolean;
  private readonly dedupeWindowMs: number;
  /** posted-receipt events held until the outermost write transaction commits (dropped on rollback). */
  private pendingPostedEvents: Array<() => void> = [];
  private postedEventDepth = 0;
  /** MSG-LEDGER-ARCHIVE-THREAD-READ-FU ③ — 읽기 폴백 보관 원장(옵션 · 지연 오픈 · 읽기 전용). */
  private readonly archivePathOption: string | null = null;
  /** MAIL-DEAD-ADDRESS-GUARD — the address book the write path reads: 'live' = addresses.yaml ⊕ override (the canonical
   *  ledger) · null = off (a scratch / test store opened at its own path, unless it passes a book). */
  private readonly addressBookOption: MailAddressBook | 'live' | null = null;
  /** COS 문 (kit/mail-door/cos-door) — 'live' = graphs/policies/cos-door.yaml ⊕ the steward's tick age under this ledger's state
   *  root (the canonical ledger) · an object = a sim / test door · null = off. */
  private readonly cosDoorOption: CosDoorOption | 'live' | null = null;
  /** MAIL-READER-REGISTRY-ONE — the reader registry the write path reads: 'live' = graphs/policies/mail-readers.yaml ⊕ liaison-map ⊕
   *  hand-routes dormant.routes (the canonical ledger) · an object = a sim / test registry · null = off. */
  private readonly readersOption: ReaderRegistry | 'live' | null = null;
  /** The live probe for a seat row (probe: true) — a pane / session the wake resolver reaches. Injected in sims. */
  private readonly readerProbeOption: ((address: string) => boolean) | null = null;
  /** MAIL-AUTO-REPLY-INVARIANT — an injected policy (sims · tests); absent = graphs/policies/mail-auto-reply.yaml. */
  private readonly autoReplyOption: AutoReplyPolicy | null = null;
  private readonly batonDirOption: string | 'live' | null = null;
  private readonly incidentStateRootOption: string | 'live' | null = null;
  private readonly incidentPolicyOption: IncidentModePolicy | null = null;
  private archiveDb: Database | null = null;

  /** ELS-SERVER-EVENT-HUB-NO-DB-POLL — one best-effort sidecar line beside a COMMITTED ledger write; ':memory:' is exempt. */
  private emitLedgerEvent(kind: 'post' | 'ack' | 'receipt' | 'group'): void {
    if (this.dbPath === ':memory:') { this.pendingBells.clear(); return; }
    appendLedgerEvent(this.dbPath, kind);   // never throws — the ledger write is the fact, this line is a courtesy
    this.flushBells();
  }

  /**
   * SEAT-MESSAGE-BUS stage 1 — seats whose unread set this process changed, rung at the next committed-write point
   * (the same points that emit the sidecar line). A rolled-back write may leave a spare ring behind: harmless, a ring
   * only makes the listener re-read the ledger.
   */
  private readonly pendingBells = new Map<string, number>();

  private queueBell(address: string, msgId: number): void {
    try {
      if (address === 'ALL') this.pendingBells.set(ALL_SEAT_BELL, Math.max(this.pendingBells.get(ALL_SEAT_BELL) ?? 0, msgId));
      else if (address.startsWith('group:')) {
        if (!this.hasGroupMemberships) return;
        const members = this.db.query('SELECT DISTINCT seat FROM msg_group_memberships WHERE address = ? AND left_after_id IS NULL')
          .all(address) as Array<{ seat: string }>;
        for (const { seat } of members) this.pendingBells.set(seat, Math.max(this.pendingBells.get(seat) ?? 0, msgId));
      } else this.pendingBells.set(address, Math.max(this.pendingBells.get(address) ?? 0, msgId));
    } catch { /* the bell is a courtesy — never break the ledger write */ }
  }

  private flushBells(): void {
    if (this.pendingBells.size === 0) return;
    const bells = [...this.pendingBells];
    this.pendingBells.clear();
    for (const [seat, msgId] of bells) ringSeatBell(this.dbPath, seat, msgId);   // never throws
  }

  /**
   * SEAT-INBOX B1-C (#38194 REVIEW-1 ①②): run one message write as a single immediate transaction so the message
   * INSERT and its posted receipt commit or roll back together (a failed post never leaves a stored message behind,
   * so a retry cannot store it twice), and emit `msg.receipt.posted` only after that commit.
   *
   * TRANSACTION-REVIEW #38917 ①: a caller may catch a nested write's failure, so the failure must not leak that
   * attempt's partial writes (message + receipts) into the caller's still-open transaction — a nested write runs
   * under a savepoint that rolls back on error, and the events this attempt queued are dropped with it.
   */
  private withPostedEvents<T>(write: () => T): T {
    this.postedEventDepth += 1;
    const savepoint = `msg_posted_events_${this.postedEventDepth}`;
    const nested = this.db.inTransaction;
    const queuedAtEntry = this.pendingPostedEvents.length;
    let result: T;
    if (nested) this.db.exec(`SAVEPOINT ${savepoint}`);
    // MSG-LEDGER-LOCK-CONTENTION — the outermost post retries a BEGIN that met a locked ledger (jittered · logged).
    try { result = nested ? write() : immediateWithLockRetry(this.db, 'msg.post', write); }
    catch (error) {
      if (nested) {
        try { this.db.exec(`ROLLBACK TO ${savepoint}`); } catch { /* the failing write already unwound this savepoint */ }
        try { this.db.exec(`RELEASE ${savepoint}`); } catch { /* savepoint already gone */ }
        this.pendingPostedEvents.length = queuedAtEntry;
      }
      this.postedEventDepth -= 1;
      if (this.postedEventDepth === 0) this.pendingPostedEvents = [];
      throw error;
    }
    if (nested) this.db.exec(`RELEASE ${savepoint}`);
    this.postedEventDepth -= 1;
    if (this.postedEventDepth === 0 && !this.db.inTransaction) {
      const events = this.pendingPostedEvents;
      this.pendingPostedEvents = [];
      for (const emit of events) emit();
    }
    return result;
  }

  // A read-only SSE connection may outlive another process's in-place migration.
  private get hasReplyTo(): boolean {
    return (this.db.query(`SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'reply_to'`)
      .get() as { count: number }).count > 0;
  }

  private get hasProvenance(): boolean {
    return (this.db.query(`SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'provenance_json'`)
      .get() as { count: number }).count > 0;
  }

  private get hasFromKind(): boolean {
    return (this.db.query(`SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'from_kind'`)
      .get() as { count: number }).count > 0;
  }

  private get hasGroupMemberships(): boolean {
    return (this.db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'msg_group_memberships'")
      .get() as { count: number }).count > 0;
  }

  private readWithSchema<T>(read: (hasReplyTo: boolean, hasGroupMemberships: boolean, hasProvenance: boolean, hasFromKind: boolean) => T): T {
    // The schema projection and rows must share one SQLite snapshot. Otherwise a writer can
    // migrate between them and a reader could advance past a reply with its link erased.
    // v2/origin columns are projected inside the same transaction by v2Select.
    return this.db.transaction(() => read(this.hasReplyTo, this.hasGroupMemberships, this.hasProvenance, this.hasFromKind)).deferred();
  }

  /** MAIL-ANTI-FLOOD — the ledger file (its folder holds the diverted side ledgers). */
  get storePath(): string { return this.dbPath; }

  constructor(path: string = defaultMsgStorePath(), options: { readOnly?: boolean; now?: () => Date; dedupeWindowMs?: number; busyTimeoutMs?: number; archivePath?: string; addressBook?: MailAddressBook | 'live' | null; cosDoor?: CosDoorOption | 'live' | null; batonDir?: string | 'live' | null; incidentStateRoot?: string | 'live' | null; incidentPolicy?: IncidentModePolicy; readers?: ReaderRegistry | 'live' | null; readerProbe?: (address: string) => boolean; autoReply?: AutoReplyPolicy } = {}) {
    this.clock = options.now ?? (() => new Date());
    this.addressBookOption = options.addressBook !== undefined ? options.addressBook : (path !== ':memory:' && path === defaultMsgStorePath() ? 'live' : null);
    this.cosDoorOption = options.cosDoor !== undefined ? options.cosDoor : (path !== ':memory:' && path === defaultMsgStorePath() ? 'live' : null);
    this.readersOption = options.readers !== undefined ? options.readers : (path !== ':memory:' && path === defaultMsgStorePath() ? 'live' : null);
    this.readerProbeOption = options.readerProbe ?? null;
    this.autoReplyOption = options.autoReply ?? null;
    this.batonDirOption = options.batonDir !== undefined ? options.batonDir : (path !== ':memory:' && path === defaultMsgStorePath() ? 'live' : null);
    this.incidentStateRootOption = options.incidentStateRoot !== undefined ? options.incidentStateRoot : (path !== ':memory:' && path === defaultMsgStorePath() ? 'live' : null);
    this.incidentPolicyOption = options.incidentPolicy ?? null;
    this.readOnlyStore = options.readOnly === true;
    this.dbPath = path;
    this.dedupeWindowMs = resolveDedupeWindowMs(options.dedupeWindowMs);
    this.archivePathOption = options.archivePath ?? null;
    if (options.readOnly && (path === ':memory:' || !existsSync(path))) throw new Error('message ledger unavailable for read-only SSE service');
    if (!options.readOnly && path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const busyTimeoutMs = Math.max(0, Math.floor(options.busyTimeoutMs ?? MSG_BUSY_TIMEOUT_MS));
    // MSG-LEDGER-LOCK-CONTENTION — WAL: readers never block the writer (and the reverse); see ./ledger-lock.ts.
    if (options.readOnly) this.db = openLedgerReadOnly(path, busyTimeoutMs);
    else {
      this.db = new Database(path);
      this.db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
      if (path !== ':memory:') ensureLedgerWal(this.db, busyTimeoutMs);
    }
    if (!options.readOnly) this.db.exec(`CREATE TABLE IF NOT EXISTS msg_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT,
      reply_to INTEGER,
      created_at TEXT NOT NULL,
      provenance_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_msg_messages_recipient_id ON msg_messages(recipient, id);
    CREATE INDEX IF NOT EXISTS idx_msg_messages_created_at_id ON msg_messages(created_at, id);
    CREATE TABLE IF NOT EXISTS msg_cursors (
      recipient TEXT PRIMARY KEY,
      last_id INTEGER NOT NULL DEFAULT 0 CHECK(last_id >= 0)
    );
    CREATE TABLE IF NOT EXISTS msg_message_acks (message_id INTEGER NOT NULL REFERENCES msg_messages(id), recipient TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('acked','done')), PRIMARY KEY(message_id, recipient));
    CREATE TABLE IF NOT EXISTS msg_request_posts (
      request_id TEXT PRIMARY KEY NOT NULL,
      payload TEXT NOT NULL,
      message_id INTEGER NOT NULL REFERENCES msg_messages(id)
    );
    CREATE TABLE IF NOT EXISTS msg_consumed_door_posts (
      scope TEXT NOT NULL,
      post_key TEXT NOT NULL,
      payload_sha TEXT,
      outcome_json TEXT NOT NULL,
      PRIMARY KEY (scope, post_key)
    );
    CREATE TABLE IF NOT EXISTS msg_provenance (
      provenance_key TEXT PRIMARY KEY,
      message_id INTEGER NOT NULL REFERENCES msg_messages(id)
    );
    CREATE TABLE IF NOT EXISTS msg_ta_delivery (
      request_id INTEGER PRIMARY KEY REFERENCES msg_messages(id),
      status TEXT NOT NULL CHECK(status IN ('pending', 'delivered'))
    );
      CREATE TABLE IF NOT EXISTS msg_ta_claim (
      request_id INTEGER PRIMARY KEY REFERENCES msg_messages(id),
      token TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS msg_groups (
      address TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS msg_group_memberships (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      address TEXT NOT NULL REFERENCES msg_groups(address),
      seat TEXT NOT NULL,
      joined_after_id INTEGER NOT NULL DEFAULT 0 CHECK(joined_after_id >= 0),
      left_after_id INTEGER CHECK(left_after_id IS NULL OR left_after_id >= joined_after_id)
    );
    CREATE INDEX IF NOT EXISTS idx_msg_group_memberships_seat_interval ON msg_group_memberships(seat, joined_after_id, left_after_id);`);
    // SEAT-INBOX B1-C — 영수증 표(덧붙이기만). 옛 바이너리는 이 표를 모르므로 읽기에 영향 0.
    if (!options.readOnly) this.db.exec(MSG_RECEIPTS_SCHEMA);
    // ELS-ORCH-TASK-ENVELOPE ④-1 — SQLite cannot ALTER a CHECK: an existing receipts table keeps its old
    // 8-state CHECK forever (CREATE TABLE IF NOT EXISTS never rewrites it), so a `started` receipt would
    // fail the constraint. Rebuild the table in one IMMEDIATE transaction to the 9-state schema instead.
    if (!options.readOnly && receiptsCheckNeedsStart(this.db)) this.db.transaction(() => {
      // RENAME keeps the old index attached to the renamed table → the new CREATE INDEX IF NOT EXISTS
      // would then skip. Drop it first so the fresh schema recreates it (idempotent on a rerun).
      this.db.exec('DROP INDEX IF EXISTS idx_msg_receipts_message');
      this.db.exec('ALTER TABLE msg_receipts RENAME TO msg_receipts_old');
      this.db.exec(MSG_RECEIPTS_SCHEMA);
      // Copy ids by hand: append order and every receipt row survive the rebuild exactly as they were.
      this.db.exec(`INSERT INTO msg_receipts(id, message_id, recipient, state, plan_item_id, queue_item_id, reason, evidence, at, source)
        SELECT id, message_id, recipient, state, plan_item_id, queue_item_id, reason, evidence, at, source FROM msg_receipts_old`);
      this.db.exec('DROP TABLE msg_receipts_old');
    }).immediate();
    if (!options.readOnly) this.db.exec(`CREATE TABLE IF NOT EXISTS msg_group_all_budget (
      sender TEXT NOT NULL,
      hour_start TEXT NOT NULL,
      broadcast_count INTEGER NOT NULL CHECK(broadcast_count BETWEEN 1 AND 2),
      summary_id INTEGER REFERENCES msg_messages(id),
      PRIMARY KEY(sender, hour_start)
    );`);
    // Serialize the schema check and ALTER across processes opening an old ledger at once. ELN-MSG-POST-IDEMPOTENT busy
    // review: every writable open used to take this IMMEDIATE (RESERVED) lock even when nothing was missing — one extra
    // writer per `msg post` / receipt write against ~30 polling seats. A current ledger now skips it after one read.
    if (!options.readOnly && this.needsMigration()) this.db.transaction(() => {
      const replyToColumn = (this.db.query(`SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'reply_to'`)
        .get() as { count: number }).count;
      if (replyToColumn === 0) this.db.exec('ALTER TABLE msg_messages ADD COLUMN reply_to INTEGER');
      const columns = new Set((this.db.query('PRAGMA table_info(msg_messages)').all() as { name: string }[]).map(row => row.name));
      if (!columns.has('expires_at')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN expires_at TEXT');
      if (!columns.has('priority')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN priority REAL');
      if (!columns.has('supersedes')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN supersedes INTEGER');
      if (!columns.has('provenance_json')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN provenance_json TEXT');
      if (!columns.has('from_kind')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN from_kind TEXT');
      if (!columns.has('crown_directive')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN crown_directive TEXT');
      if (!columns.has('intent')) this.db.exec("ALTER TABLE msg_messages ADD COLUMN intent TEXT CHECK(intent IN ('request','decision','info','alert'))");
      if (!columns.has('refs_json')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN refs_json TEXT');
      if (!columns.has('body_ref_json')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN body_ref_json TEXT');
      if (!columns.has('deadline_at')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN deadline_at TEXT');
      if (!columns.has('needs_ack')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN needs_ack INTEGER');
      if (!columns.has('schema_version')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN schema_version INTEGER');
      if (!columns.has('origin_seat')) {
        this.db.exec('ALTER TABLE msg_messages ADD COLUMN origin_seat TEXT');
        // Pre-origin rows have no stored seat. Filling sender for every kind, including system,
        // keeps a later read from treating the migration NULL as "the writer omitted the seat".
        this.db.exec('UPDATE msg_messages SET origin_seat = sender WHERE origin_seat IS NULL');
      }
      if (!columns.has('origin_delegated')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN origin_delegated INTEGER');
      // A217 — request completion condition (additive · old binaries ignore it).
      if (!columns.has('done_when')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN done_when TEXT');
      // ELN-MSG-POST-IDEMPOTENT — the body part of the sender idempotency key. Rows written before it stay NULL;
      // the dedupe lookup compares their body directly, so a retry that straddles the upgrade still collapses.
      if (!columns.has('body_sha256')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN body_sha256 TEXT');
      // MF3: the per-attempt token a sender writes with its INSERT, so recovery can identify its own commit.
      if (!columns.has('post_attempt')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN post_attempt TEXT');
      // SEAT-MAIL #16 — repeat counter on the first row (NULL = sent once) and when the last suppressed repeat arrived.
      if (!columns.has('repeat_count')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN repeat_count INTEGER');
      if (!columns.has('last_repeat_at')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN last_repeat_at TEXT');
      // ELS-ORCH-TASK-ENVELOPE §1 — correlation + result columns (additive; old binaries ignore them).
      if (!columns.has('correlation_id')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN correlation_id TEXT');
      if (!columns.has('result_json')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN result_json TEXT');
      // CROWN-GOAL-APPLY — the structured autopilot goal a mail sets (additive; old binaries ignore it).
      if (!columns.has('goal_text')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN goal_text TEXT');
      // MSG-THREE-VERBS (0.4.7 P1) — canonical speech-act verb (ask | propose | decide | fact); legacy rows stay NULL and read via kind × intent.
      if (!columns.has('verb')) this.db.exec("ALTER TABLE msg_messages ADD COLUMN verb TEXT CHECK(verb IN ('ask','propose','decide','fact'))");
      // OP-SILENCE-TURN-MAIL — the automatic door that posted the row (NULL = a turn · additive; old binaries ignore it).
      if (!columns.has('door')) this.db.exec('ALTER TABLE msg_messages ADD COLUMN door TEXT');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_msg_messages_reply_to ON msg_messages(reply_to, id)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_msg_messages_dedupe ON msg_messages(sender, recipient, created_at)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_msg_messages_post_attempt ON msg_messages(post_attempt)');
      // OP #127483/#127509 — mail-watch firstReplyAfter point lookup (reply thread rows only).
      // JUD-B #127659: NOT in the base schema above — a pre-reply_to legacy ledger would hit
      // "no such column" before this block adds the column; the column comes first here.
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_msg_messages_reply_sender_id ON msg_messages(reply_to, sender, id)');
      // MSG-LEDGER-RETENTION-INDEX ② — unread arm covering index: every arm (direct · ALL · group)
      // searches (recipient, id) and filters sender/expiry inside the index — no row pread off the b-tree.
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_msg_messages_unread_cover ON msg_messages(recipient, id, sender, expires_at, created_at)');
    }).immediate();
  }

  /** Columns and indexes the IMMEDIATE migration block above adds; when all exist, opening needs no write lock. */
  private needsMigration(): boolean {
    const columns = new Set((this.db.query('PRAGMA table_info(msg_messages)').all() as { name: string }[]).map(row => row.name));
    const wanted = ['reply_to', 'expires_at', 'priority', 'supersedes', 'provenance_json', 'from_kind', 'crown_directive', 'intent',
      'refs_json', 'body_ref_json', 'deadline_at', 'needs_ack', 'schema_version', 'origin_seat', 'origin_delegated', 'done_when', 'body_sha256',
      'post_attempt', 'repeat_count', 'last_repeat_at', 'correlation_id', 'result_json', 'goal_text', 'door', 'verb'];
    if (wanted.some(name => !columns.has(name))) return true;
    const indexes = new Set((this.db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'msg_messages'").all() as { name: string }[])
      .map(row => row.name));
    return !indexes.has('idx_msg_messages_reply_to') || !indexes.has('idx_msg_messages_dedupe') || !indexes.has('idx_msg_messages_post_attempt') || !indexes.has('idx_msg_messages_reply_sender_id') || !indexes.has('idx_msg_messages_unread_cover');
  }

  /**
   * ELN-MSG-POST-IDEMPOTENT ⊕ SEAT-MAIL #16 — the newest stored message posted at or after `sinceIso` that this send
   * repeats: same sender and recipient, same normalized body, same evidence sha (missing = ''), and the same structural
   * metadata (replyTo · intent · deadline · needsAck · kind · priority). Runs inside the caller's IMMEDIATE transaction
   * when called from `post`, so two concurrent identical posts serialize and the second finds the first.
   */
  findRecentPost(input: MessageEnvelope, sinceIso: string): Message | null {
    const from = canonicalMessageAddress(input.from);
    const to = canonicalMessageAddress(input.to);
    const ids = this.db.query('SELECT id FROM msg_messages WHERE sender = ? AND recipient = ? AND created_at >= ? ORDER BY id DESC')
      .all(from, to, sinceIso) as { id: number }[];
    const intent = input.intent ?? legacyIntent(input.kind);
    const want = {
      body: normalizeRepeatBody(input.body), evidence: repeatEvidenceSha(input.refs), replyTo: input.replyTo ?? null, intent,
      deadlineAt: input.deadlineAt ?? null, needsAck: input.needsAck ?? defaultNeedsAck(intent, input),
      kind: input.kind ?? null, priority: input.priority ?? null,
    };
    for (const { id } of ids) {
      const stored = this.getMessage(id);
      if (stored === null) continue;
      if (normalizeRepeatBody(stored.body) === want.body && repeatEvidenceSha(stored.refs) === want.evidence
        && (stored.replyTo ?? null) === want.replyTo && (stored.intent ?? legacyIntent(stored.kind)) === want.intent
        && (stored.deadlineAt ?? null) === want.deadlineAt && (stored.needsAck === true) === want.needsAck
        && (stored.kind ?? null) === want.kind && (stored.priority ?? null) === want.priority) return stored;
    }
    return null;
  }

  /**
   * HAND-RAISE-DOMAIN-ROUTING — the first row this ✋ repeats: same sender, same `hand-ask:<root>:<cell>` ref, posted inside
   * hand-routes.yaml `dedupe.windowMinutes`. Only the entrances stamp `hand-ask:` (on a first ✋ — never on a reply or escalation).
   * Runs inside the post transaction (two concurrent re-asks serialize and the second finds the first).
   */
  private findRepeatHandAsk(msg: MessageEnvelope): Message | null {
    const ask = (msg.refs ?? []).find((r) => r.startsWith('hand-ask:'));
    if (!ask) return null;
    let windowMs = 0;
    try { windowMs = readHandRoutes().dedupeWindowMs; } catch { windowMs = 0; }
    if (windowMs <= 0) return null;
    const pattern = `%${JSON.stringify(ask).replace(/[\\%_]/gu, (c) => `\\${c}`)}%`;
    const row = this.db.query(`SELECT id FROM msg_messages WHERE sender = ? AND created_at >= ? AND refs_json LIKE ? ESCAPE '\\' ORDER BY id ASC LIMIT 1`)
      .get(canonicalMessageAddress(msg.from), new Date(Date.now() - windowMs).toISOString(), pattern) as { id: number } | null;
    const first = row === null ? null : this.getMessage(row.id);
    if (first === null) return null;
    const repeated = this.recordRepeat(first, windowMs);
    const minutes = Math.round(windowMs / 60_000);
    try { debug.log('msg', 'msg.hand-ask.by-reference', { msgId: first.id, from: first.from, to: first.to, ask, repeatCount: repeated.repeatCount }); } catch { /* fail-open */ }
    return { ...repeated, handAskRepeat: true as const,
      repeatReason: `same ✋ ask as #${first.id} (×${repeated.repeatCount ?? 2} · ${ask.slice('hand-ask:'.length)} within ${minutes} min) — answered by reference, no new row` };
  }

  /** Durable event facts are separate from the folded mail projection. */
  listCauseEvents(causeKey: string): Array<{ id: number; causeKey: string; sender: string; recipient: string; body: string; kind: string | null; createdAt: string }> {
    const exists = this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='msg_cause_events'").get();
    if (!exists) return [];
    return this.db.query(`SELECT id, cause_key AS causeKey, sender, recipient, body, kind, created_at AS createdAt
      FROM msg_cause_events WHERE cause_key = ? ORDER BY id`).all(causeKey) as Array<{ id: number; causeKey: string; sender: string; recipient: string; body: string; kind: string | null; createdAt: string }>;
  }

  private recordCauseEvent(message: MessageEnvelope, causeKey: string, at: string): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS msg_cause_events (
      id INTEGER PRIMARY KEY, cause_key TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
      body TEXT NOT NULL, kind TEXT, created_at TEXT NOT NULL)`);
    this.db.query('INSERT INTO msg_cause_events (cause_key, sender, recipient, body, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(causeKey, message.from, message.to, message.body, message.kind ?? null, at);
  }

  private findRecentCausePost(message: MessageEnvelope, causeKey: string, since: string, now: string): Message | null {
    const rows = this.db.query('SELECT id FROM msg_messages WHERE sender = ? AND recipient = ? AND created_at >= ? AND created_at <= ? ORDER BY id DESC')
      .all(message.from, message.to, since, now) as { id: number }[];
    for (const row of rows) {
      const existing = this.getMessage(row.id);
      if (existing && !causeFoldProtected(existing) && messageCauseKey(existing) === causeKey) return existing;
    }
    return null;
  }

  // A sender that pins the refused head can reuse its receipt immediately. Without a head
  // the butler compares the full evidence key at intake. Never fold across senders or newer outcomes.
  private repeatSignOrder(message: MessageEnvelope, now: Date): Message | null {
    if (message.to !== 'JUDGE-BUTLER' || message.kind !== 'request' || !this.dedupeWindowMs) return null;
    const refs = message.refs ?? [];
    const cell = refs.find(ref => ref.startsWith('cell:'));
    const head = refs.find(ref => /^head:[a-f0-9]{40}$/iu.test(ref));
    if (!refs.includes('act:judge-sign') || !cell || !head) return null;
    const last = this.db.query(`SELECT m.id, m.sender, r.state, r.reason, r.evidence
      FROM msg_messages m LEFT JOIN msg_receipts r ON r.message_id = m.id AND r.recipient = m.recipient
      WHERE m.recipient = ? AND m.kind = 'request' AND m.created_at >= ?
        AND EXISTS (SELECT 1 FROM json_each(m.refs_json) WHERE value = 'act:judge-sign')
        AND EXISTS (SELECT 1 FROM json_each(m.refs_json) WHERE value = ?)
      ORDER BY m.id DESC, r.id DESC LIMIT 1`).get(message.to, new Date(now.getTime() - this.dedupeWindowMs).toISOString(), cell) as
      { id: number; sender: string; state: string; reason: string; evidence: string } | null;
    if (last?.sender !== message.from || last.state !== 'rejected' || last.evidence !== head) return null;
    const code = refs.find(ref => ref.startsWith('code:')) ?? last.reason?.split(' ')[0];
    if (!code?.startsWith('code:') || last.reason !== `${code} ${cell.slice(5)}`) return null;
    const original = this.getMessage(last.id);
    if (!original) return null;
    return { ...this.recordRepeat(original, this.dedupeWindowMs), repeatReason: last.reason };
  }

  /** SEAT-MAIL #16 — a suppressed repeat is not silent: bump the first row's counter and last time, return it with why. */
  private recordRepeat(existing: Message, windowMs: number): Message {
    const at = new Date().toISOString();
    const row = this.db.query(`UPDATE msg_messages SET repeat_count = COALESCE(repeat_count, 1) + 1, last_repeat_at = ?
      WHERE id = ? RETURNING repeat_count`).get(at, existing.id) as { repeat_count: number } | null;
    const repeatCount = row?.repeat_count ?? 2;
    const minutes = Math.round(windowMs / 60_000);
    const repeatReason = `repeat of #${existing.id} (×${repeatCount} · same sender/body/evidence sha/meta within ${minutes} min · no new row)`;
    return { ...existing, deduped: true as const, repeatCount, lastRepeatAt: at, repeatReason };
  }

  /**
   * HAND-FLOOD-CAP (11-25 22:5x · 140+ rows to OP in 30 min) → MAIL-CAPS-IMPORTANCE (대표 12-01 · graphs/policies/mail-importance.yaml):
   * a ✋ climb is immediate — never folded by a count (the old «3 rows / 10 min» merged the 4th DIFFERENT ✋ into an old row and the
   * climb never reached OP). Only the SAME ✋ (same `hand-escalated-from:` / `hand-told:` id) inside the window is a duplicate,
   * folded into its row (repeat_count +1 · nothing lost). The flood is closed upstream: one escalation per ✋ cause and hop.
   */
  private foldHandEscalation(msg: MessageEnvelope): Message | null {
    const refs = msg.refs ?? [];
    if (!refs.some((r) => r.startsWith('hand-escalation:') || r.startsWith('hand-told:'))) return null;
    const identity = refs.find((r) => r.startsWith('hand-escalated-from:')) ?? refs.find((r) => r.startsWith('hand-told:'));
    if (!identity) return null;
    const since = new Date(Date.now() - HAND_ESCALATION_MAIL_WINDOW_MS).toISOString();
    const row = this.db.query(`SELECT id FROM msg_messages WHERE recipient = ? AND created_at >= ? AND refs_json LIKE ? ORDER BY id DESC LIMIT 1`)
      .get(canonicalMessageAddress(msg.to), since, `%${JSON.stringify(identity)}%`) as { id: number } | null;
    if (!row) return null;
    const same = this.getMessage(row.id);
    if (!same) return null;
    try { debug.log('msg.hand-escalation-duplicate', 'folded', { recipient: msg.to, into: same.id, identity }); } catch { /* fail-open */ }
    return this.recordRepeat(same, HAND_ESCALATION_MAIL_WINDOW_MS);
  }

  /**
   * SIGNAL-DIET-OP-DIGEST — park a machine sender's non-🚨 mail to OP (see op-machine-digest.ts) and flush the digest
   * when due. Runs inside the caller's write transaction. Returns null when the mail goes to the inbox as usual.
   */
  private parkOpMachineMail(msg: MessageEnvelope, provenanceKey?: string): Message | null {
    if (!opDigestFolds({ ...msg, replyTo: msg.replyTo ?? null })) return null;
    this.ensureOpDigestTable();
    if (provenanceKey) {
      const prior = this.db.query('SELECT id FROM msg_op_digest_pending WHERE provenance_key = ?').get(provenanceKey) as { id: number } | null;
      if (prior) return { id: 0, ...msg, createdAt: this.clock().toISOString(), digested: prior.id };
    }
    this.flushOpDigestIfDue();
    const exception = landGraphException(msg);
    const firstException = exception !== null && !this.pendingOpDigest().some((item) => {
      const existing = landGraphException({ from: item.sender, body: item.body });
      return existing?.pr === exception.pr && existing.reason === exception.reason;
    });
    const at = this.clock().toISOString();
    const res = this.db.query(`INSERT INTO msg_op_digest_pending(recipient, sender, kind, intent, body, refs_json, provenance_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(msg.to, msg.from, msg.kind ?? null, msg.intent ?? null, msg.body, msg.refs ? JSON.stringify(msg.refs) : null, firstException ? null : provenanceKey ?? null, at);
    if (firstException) return null; // original is delivered; this retained copy is the board/count
    const parkedId = Number(res.lastInsertRowid);
    try { debug.log('msg.op-digest', 'parked', { from: msg.from, to: msg.to, kind: msg.kind ?? null, parkedId }); } catch { /* fail-open */ }
    const digest = this.flushOpDigestIfDue();
    return digest ? { ...digest, digested: parkedId } : { id: 0, ...msg, createdAt: at, digested: parkedId };
  }

  private opDigestTableReady = false;
  private ensureOpDigestTable(): void {
    if (this.opDigestTableReady) return;
    this.db.exec(`CREATE TABLE IF NOT EXISTS msg_op_digest_pending (
      id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, sender TEXT NOT NULL, kind TEXT, intent TEXT, body TEXT NOT NULL,
      refs_json TEXT, provenance_key TEXT, created_at TEXT NOT NULL, flushed_into INTEGER);
      CREATE INDEX IF NOT EXISTS idx_msg_op_digest_pending_open ON msg_op_digest_pending(recipient, flushed_into, id);`);
    this.opDigestTableReady = true;
  }

  /** Parked machine mail to OP not yet flushed (oldest first). */
  pendingOpDigest(): ParkedItem[] {
    const present = this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_op_digest_pending'").get();
    if (!present) return [];
    return (this.db.query('SELECT id, sender, kind, intent, body, refs_json, created_at FROM msg_op_digest_pending WHERE recipient = ? AND flushed_into IS NULL ORDER BY id')
      .all(OP_DIGEST_RECIPIENT) as Array<{ id: number; sender: string; kind: string | null; intent: string | null; body: string; refs_json: string | null; created_at: string }>)
      .map((r) => ({ id: r.id, sender: r.sender, kind: r.kind, intent: r.intent, body: r.body, refs: parseStoredRefs(r.refs_json) ?? [], createdAt: r.created_at }));
  }

  /**
   * Flush the OP machine digest when the oldest parked item is one mail-route policy window old (default 30 min) (or `force`): ONE mail from
   * {@link OP_DIGEST_SENDER}; parked rows point at it and their provenance keys map to it. Returns the digest or null.
   */
  flushOpDigestIfDue(opts: { force?: boolean } = {}): Message | null {
    if (this.readOnlyStore) return null;
    const run = (): Message | null => {
      const items = this.pendingOpDigest();
      if (!items.length) return null;
      const oldest = Date.parse(items[0]!.createdAt);
      if (!opts.force && this.clock().getTime() - oldest < readMailRoutePolicy().windowMs) return null;
      const top = items.filter(needsDecision).sort((a, b) => b.id - a.id).slice(0, OP_DIGEST_TOP);
      const refs = ['op-digest', ...new Set(top.flatMap((i) => i.refs).slice(0, 6))];
      const digest = this.insertMessage({ from: OP_DIGEST_SENDER, to: OP_DIGEST_RECIPIENT, kind: 'digest', intent: 'info', needsAck: false, body: renderOpDigest(items), refs });
      const ids = items.map((i) => i.id);
      this.db.query(`UPDATE msg_op_digest_pending SET flushed_into = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(digest.id, ...ids);
      this.db.query(`INSERT OR IGNORE INTO msg_provenance(provenance_key, message_id) SELECT provenance_key, ? FROM msg_op_digest_pending
        WHERE flushed_into = ? AND provenance_key IS NOT NULL`).run(digest.id, digest.id);
      try { debug.log('msg.op-digest', 'flushed', { into: digest.id, items: ids.length, decisions: top.length }); } catch { /* fail-open */ }
      return digest;
    };
    return this.db.inTransaction ? run() : this.withPostedEvents(run);
  }

  /**
   * MAIL-DEAD-ADDRESS-GUARD (CEO 11-29) — the address book at the one write path: a post to an address nobody answers is
   * refused for a seat's own post ({@link DeadAddressError} carries the guide) and moved to the row's reader for mail an
   * automatic door posts; an old address with an answering party is forwarded. Rows only (kit/mail-door/addresses.yaml).
   */
  private addressed(msg: MessageEnvelope, seatTurn: boolean): MessageEnvelope {
    return this.throughCosDoor(this.forwardedByReaders(this.addressedByBook(msg, seatTurn)));
  }

  /** MAIL-READER-REGISTRY-ONE — the registry in force (null = off · a broken source is an empty one, never a throw). */
  private readerRegistry(): ReaderRegistry | null {
    if (this.readersOption === null) return null;
    try { return this.readersOption === 'live' ? readReaderRegistry() : this.readersOption; } catch { return null; }
  }

  private readerProbe(): (address: string) => boolean {
    if (this.readerProbeOption) return this.readerProbeOption;
    return (address: string) => {
      try {
        // TC-ORG-REPARENT: a live pane ⊕ a ticking loop body (kit/mail-door/loop-liveness · deputy_when_silent rows)
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const ll = require('../kit/mail-door/loop-liveness.js') as typeof import('../kit/mail-door/loop-liveness.js');
        return ll.readerLiveProbe()(address);
      } catch { return false; }
    };
  }

  /** The reader verdict for one single-recipient post (pass when the registry is off or the post is ALL / group). */
  private readerVerdictFor(msg: MessageEnvelope): ReaderVerdict {
    const reg = this.readerRegistry();
    if (!reg) return { action: 'pass' };
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fc = require('../kit/first-class-lane/index.js') as typeof import('../kit/first-class-lane/index.js');
      let urgent = false;
      try { urgent = fc.isFirstClassMail({ kind: msg.kind ?? null, intent: msg.intent ?? null, priority: msg.priority ?? null, crownDirective: msg.crownDirective ?? null, origin: msg.origin ?? null, refs: msg.refs ?? [], deadlineAt: msg.deadlineAt ?? null }); } catch { urgent = false; }
      return readerVerdict(reg, { from: msg.from, to: msg.to, body: msg.body, door: mailDoorOf(msg.door) ?? null, priority: msg.priority ?? null,
        crownDirective: msg.crownDirective ?? null, refs: msg.refs ?? [], urgent }, this.readerProbe());
    } catch { return { action: 'pass' }; }
  }

  /**
   * MAIL-READER-REGISTRY-ONE — a post to an address no body reads. A turn's mail · ✋ · P0+ · crown is a real mail to the owner
   * (`forwarded-from:<address>`); machine mail is left for {@link holdForOwner} (the owner's held row ⊕ digest). Mail a reader-less
   * machine address sends carries `reply-owner:<owner>` (where an answer to it goes).
   */
  private forwardedByReaders(msg: MessageEnvelope): MessageEnvelope {
    const reg = this.readerRegistry();
    if (!reg) return msg;
    let out = msg;
    const v = this.readerVerdictFor(msg);
    if (v.action === 'forward') {
      try { debug.log('msg', 'msg.reader.forward', { from: msg.from, to: msg.to, into: v.to, why: v.why, source: v.row.source }); } catch { /* fail-open */ }
      const refs = [...(msg.refs ?? []).filter((r) => !r.startsWith(FORWARDED_FROM_REF)), `${FORWARDED_FROM_REF}${canonicalMessageAddress(msg.to)}`];
      out = msg;
      for (const candidate of [{ ...msg, to: v.to, refs, body: `[읽는 몸 없는 ${canonicalMessageAddress(msg.to)} → 주인 ${v.to}] ${msg.body}` }, { ...msg, to: v.to, refs }, { ...msg, to: v.to }]) {
        try { out = validateMessageEnvelope(candidate); break; } catch { /* next, less marked */ }
      }
    }
    const fromRow = reg.rows.get(canonicalMessageAddress(out.from));
    if (fromRow && !fromRow.probe && !(out.refs ?? []).some((r) => r.startsWith(REPLY_OWNER_REF))) {
      try { out = validateMessageEnvelope({ ...out, refs: [...(out.refs ?? []), `${REPLY_OWNER_REF}${fromRow.owner}`] }); } catch { /* the mark is best-effort */ }
    }
    return out;
  }

  /** Idempotent and uncached: a rolled-back outer transaction that created the table leaves no stale «ready» flag behind. */
  private ensureReaderHeldTable(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS msg_reader_held (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, recipient TEXT NOT NULL, sender TEXT NOT NULL, kind TEXT, intent TEXT,
      door TEXT, body TEXT NOT NULL, refs_json TEXT, reply_to INTEGER, provenance_key TEXT, created_at TEXT NOT NULL, digest_id INTEGER, envelope_json TEXT, payload_sha TEXT);
      CREATE INDEX IF NOT EXISTS idx_msg_reader_held_owner ON msg_reader_held(owner, id);
      CREATE INDEX IF NOT EXISTS idx_msg_reader_held_prov ON msg_reader_held(provenance_key);`);
    // additive migration for a ledger whose table predates the column (the store never breaks an older shape)
    for (const column of ['envelope_json', 'payload_sha']) {
      if ((this.db.query("SELECT COUNT(*) AS n FROM pragma_table_info('msg_reader_held') WHERE name = ?").get(column) as { n: number }).n === 0) {
        this.db.exec(`ALTER TABLE msg_reader_held ADD COLUMN ${column} TEXT`);
      }
    }
  }

  /** The whole envelope a held row keeps (deadline · doneWhen · correlationId · result · provenance … — restorable as written). */
  private static heldEnvelope(msg: MessageEnvelope): string {
    return JSON.stringify({ ...msg, body: redactSecretText(msg.body) });
  }

  /**
   * MAIL-READER-REGISTRY-ONE — machine mail to an address no body reads: the owner's held-ledger row (msg_reader_held · nothing
   * lost) ⊕ one owner digest line per (owner · address · window) — a repeat inside the window bumps that line's repeat_count.
   * Runs inside the caller's write transaction. Returns the id-0 «digested» shape (like the OP machine digest).
   */
  private holdForOwner(msg: MessageEnvelope, v: Extract<ReaderVerdict, { action: 'hold' }>, provenanceKey?: string, payloadSha?: string): Message {
    this.ensureReaderHeldTable();
    const at = this.clock().toISOString();
    if (provenanceKey) {
      const prior = this.db.query('SELECT id FROM msg_reader_held WHERE provenance_key = ?').get(provenanceKey) as { id: number } | null;
      if (prior) return { id: 0, ...msg, createdAt: at, digested: prior.id };
    }
    const door = mailDoorOf(msg.door) ?? null;
    const res = this.db.query(`INSERT INTO msg_reader_held(owner, recipient, sender, kind, intent, door, body, refs_json, reply_to, provenance_key, created_at, envelope_json, payload_sha)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(v.owner, canonicalMessageAddress(msg.to), msg.from, msg.kind ?? null, msg.intent ?? null, door,
      redactSecretText(msg.body), msg.refs ? JSON.stringify(msg.refs) : null, msg.replyTo ?? null, provenanceKey ?? null, at, MsgStore.heldEnvelope(msg), payloadSha ?? null);
    const heldId = Number(res.lastInsertRowid);
    let digestId: number | null = null;
    if (v.digest) {
      const windowMs = this.readerRegistry()?.digestWindowMs ?? readMailRoutePolicy().windowMs;
      const ref = `${READER_DIGEST_REF}${v.row.address}`;
      let envelope: MessageEnvelope = { from: v.row.address, to: v.owner, kind: 'digest', intent: 'info', needsAck: false,
        body: readerDigestBody(v.row, { from: msg.from, body: msg.body }), refs: [ref, `owner:${v.owner}`] };
      envelope = this.throughCosDoor(envelope);
      const since = new Date(this.clock().getTime() - windowMs).toISOString();
      // a digest the owner already read (acked) is closed — new held mail after it opens a new line (a fresh, observable hand-over)
      // read = acked OR at/below the owner's cursor (eln msg read moves the cursor, not per-message acks)
      const unread = `${hasMessageAckTable(this.db) ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient) ' : ''}AND m.id > COALESCE((SELECT last_id FROM msg_cursors WHERE recipient = m.recipient), 0)`;
      const open = this.db.query(`SELECT m.id FROM msg_messages m WHERE m.recipient = ? AND m.sender = ? AND m.kind = 'digest' AND m.created_at >= ? AND m.refs_json LIKE ? ${unread} ORDER BY m.id DESC LIMIT 1`)
        .get(canonicalMessageAddress(envelope.to), v.row.address, since, `%${JSON.stringify(ref)}%`) as { id: number } | null;
      const existing = open ? this.getMessage(open.id) : null;
      digestId = existing ? this.recordRepeat(existing, windowMs).id : this.insertMessage(envelope).id;
      this.db.query('UPDATE msg_reader_held SET digest_id = ? WHERE id = ?').run(digestId, heldId);
    }
    try { debug.log('msg', 'msg.reader.held', { from: msg.from, to: msg.to, owner: v.owner, heldId, digestId, source: v.row.source }); } catch { /* fail-open */ }
    return { id: 0, ...msg, createdAt: at, digested: heldId };
  }

  /** MAIL-READER-REGISTRY-ONE — the owner's held-ledger rows (newest first) — what the owner digest folds. */
  listReaderHeld(opts: { owner?: string; limit?: number } = {}): Array<{ id: number; owner: string; to: string; from: string; kind: string | null; door: string | null; body: string; createdAt: string; digestId: number | null; envelope: MessageEnvelope | null }> {
    const present = this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_reader_held'").get();
    if (!present) return [];
    const limit = Math.max(1, Math.min(1000, Math.floor(opts.limit ?? 50)));
    const rows = (opts.owner
      ? this.db.query('SELECT * FROM msg_reader_held WHERE owner = ? ORDER BY id DESC LIMIT ?').all(canonicalMessageAddress(opts.owner), limit)
      : this.db.query('SELECT * FROM msg_reader_held ORDER BY id DESC LIMIT ?').all(limit)) as Array<{ id: number; owner: string; recipient: string; sender: string; kind: string | null; door: string | null; body: string; created_at: string; digest_id: number | null; envelope_json?: string | null }>;
    return rows.map((r) => ({ id: r.id, owner: r.owner, to: r.recipient, from: r.sender, kind: r.kind, door: r.door, body: r.body, createdAt: r.created_at, digestId: r.digest_id,
      envelope: (() => { try { return r.envelope_json ? JSON.parse(r.envelope_json) as MessageEnvelope : null; } catch { return null; } })() }));
  }

  /**
   * COS 문 (대표 11-30 08:1x «메일 주도도 COS 로») — a post to the door seat (OP) whose arrival-router verdict is not wake-now goes
   * to the steward's box with `forwarded-from:<seat>` ⊕ `door-tier:routine`; wake-now mail and every failure pass as addressed.
   */
  private throughCosDoor(msg: MessageEnvelope): MessageEnvelope {
    if (this.cosDoorOption === null) return msg;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const door = require('../kit/mail-door/cos-door.js') as typeof import('../kit/mail-door/cos-door.js');
      const opt: CosDoorOption | null = this.cosDoorOption === 'live'
        ? (() => { const policy = door.readCosDoorPolicy(); const root = dirname(dirname(this.dbPath)); return policy ? { policy, stewardAgeMs: (nowMs: number) => door.stewardTickAgeMs(root, policy.stewardAgent, nowMs) } : null; })()
        : this.cosDoorOption;
      if (!opt || canonicalMessageAddress(msg.to) !== opt.policy.seat) return msg;
      // COS-LOOP-V4 PR-3 temporary guard (op-inbound-budget.yaml guard · expires): a budgeted sender already over its OP budget in
      // the window → the guard's seat (COS · door-tier:budget · forwarded-from) unless first-class. Live door = the shipped table · an injected door only with its own `budget`.
      {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const ob = require('../kit/mail-door/op-inbound-budget.js') as typeof import('../kit/mail-door/op-inbound-budget.js');
        const budget = this.cosDoorOption === 'live' ? ob.readOpInboundBudget() : (opt.budget ?? null);
        if (budget && budget.senders.has(canonicalMessageAddress(msg.from))) {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const fc = require('../kit/first-class-lane/index.js') as typeof import('../kit/first-class-lane/index.js');
          const nowMs = this.clock().getTime();
          let sent: number | null = null;
          try { sent = (this.db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = ? AND sender = ? AND created_at >= ?').get(budget.seat, canonicalMessageAddress(msg.from), new Date(nowMs - budget.windowMs).toISOString()) as { n: number }).n; } catch { sent = null; }
          const first = fc.isFirstClassMail({ kind: msg.kind ?? null, intent: msg.intent ?? null, priority: msg.priority ?? null, crownDirective: msg.crownDirective ?? null, origin: msg.origin ?? null, refs: msg.refs ?? [], deadlineAt: msg.deadlineAt ?? null });
          const g = ob.guardVerdict(budget, msg, sent, first, nowMs);
          if (g.action === 'reroute') {
            try { debug.log('msg', 'msg.op-budget', { from: msg.from, rerouted: g.to, why: g.why }); } catch { /* fail-open */ }
            const refs = [...(msg.refs ?? []).filter((r) => !r.startsWith(FORWARDED_FROM_REF)), `${FORWARDED_FROM_REF}${canonicalMessageAddress(msg.to)}`, ob.BUDGET_TIER_REF];
            try { return validateMessageEnvelope({ ...msg, to: g.to, refs }); } catch { return msg; }
          }
        }
      }
      const sm = stewardMailSeam();
      const route = sm.stewardRoute({ id: 0, from: msg.from, to: msg.to, body: msg.body, kind: msg.kind ?? null, intent: msg.intent ?? null, needsAck: msg.needsAck ?? null,
        priority: msg.priority ?? null, crownDirective: msg.crownDirective ?? null, originDelegated: msg.origin?.delegatedByCrown ?? null, fromKind: msg.origin?.kind ?? null,
        refs: msg.refs ?? [], replyTo: msg.replyTo ?? null, doneWhen: msg.doneWhen ?? null, deadlineAt: msg.deadlineAt ?? null }, sm.readStewardMailPolicy());
      const v = door.cosDoorVerdict(opt.policy, msg, route ? { verdict: route.verdict, reason: route.reason } : null, opt.stewardAgeMs(this.clock().getTime()));
      if (v.action === 'pass') return msg;
      if (v.action === 'agenda') {
        // AUD-SUP-REPRESENTATIVE: stays at OP · the machine digest folds it (op-machine-digest.ts upward:fold → OP's 30-min card)
        try { debug.log('msg', 'msg.cos-door', { tier: 'agenda', into: msg.to, from: msg.from, kind: msg.kind ?? null, reason: route?.reason ?? null }); } catch { /* fail-open */ }
        const refs = [...(msg.refs ?? []), `${door.DOOR_TIER_REF}agenda`, door.UPWARD_CARD_REF];
        try { return validateMessageEnvelope({ ...msg, refs }); } catch { return msg; }
      }
      if (v.action === 'open') {
        try { debug.log('msg', 'msg.cos-door', { into: msg.to, open: v.why, from: msg.from, reason: route?.reason ?? null }, { level: 'warn' }); } catch { /* fail-open */ }
        return msg;
      }
      try { debug.log('msg', 'msg.cos-door', { tier: v.tier, into: v.to, from: msg.from, kind: msg.kind ?? null, reason: route?.reason ?? null }); } catch { /* fail-open */ }
      const refs = [...(msg.refs ?? []).filter((r) => !r.startsWith(FORWARDED_FROM_REF)), `${FORWARDED_FROM_REF}${canonicalMessageAddress(msg.to)}`, `${door.DOOR_TIER_REF}${v.tier}`];
      try { return validateMessageEnvelope({ ...msg, to: v.to, refs }); } catch { return msg; }
    } catch { return msg; }
  }

  private addressedByBook(msg: MessageEnvelope, seatTurn: boolean): MessageEnvelope {
    const book = this.addressBookOption === 'live' ? readMailAddressBook() : this.addressBookOption;
    if (!book) return msg;
    const v = addressVerdict(book, { from: msg.from, to: msg.to, kind: msg.kind ?? null, seatTurn });
    if (v.action === 'pass') return msg;
    if (v.action === 'refuse') {
      try { debug.log('msg', 'msg.post.dead-address', { from: msg.from, to: msg.to, kind: msg.kind ?? null }, { level: 'warn' }); } catch { /* fail-open */ }
      throw new DeadAddressError(msg.to, v.guide);
    }
    try { debug.log('msg', 'msg.post.forwarded', { from: msg.from, to: msg.to, into: v.to, note: v.note }); } catch { /* fail-open */ }
    // The marks (body prefix · ref) are best-effort: a mail at the body / ref limits is still delivered to its reader unmarked.
    const refs = [...(msg.refs ?? []).filter((r) => !r.startsWith(FORWARDED_FROM_REF)), `${FORWARDED_FROM_REF}${msg.to}`];
    for (const candidate of [{ ...msg, to: v.to, refs, body: `[forwarded from ${msg.to}] ${msg.body}` }, { ...msg, to: v.to, refs }, { ...msg, to: v.to }]) {
      try { return validateMessageEnvelope(candidate); } catch { /* next, less marked */ }
    }
    return validateMessageEnvelope({ ...msg, to: v.to });
  }

  append(input: MessageEnvelope): Message;
  append(input: MessageEnvelope): MessagePostResult { return this.post(input); }

  /** Append once for a coordination comment, task failure, or decided notification. */
  appendWithProvenance(input: MessageEnvelope, provenanceKey: string, mode: OutcomeMode): MessagePostResult;
  appendWithProvenance(input: MessageEnvelope, provenanceKey: string): Message;
  appendWithProvenance(input: MessageEnvelope, provenanceKey: string, _mode?: OutcomeMode): MessagePostResult {
    // MSG-FILTERS-RELAX: any nonempty key without whitespace names one logical message (no prefix allowlist).
    if (typeof provenanceKey !== 'string' || !/^\S{1,512}$/.test(provenanceKey)) {
      throw new Error('invalid message provenance key');
    }
    let msg = validateMessageEnvelope(input);
    // Integrity kept: a known family's key names its recipient in the third part — one key, one recipient.
    if (/^(?:coord|ta-failure|decision|release-event|rla-held-event|rla-command-reply|rla-question-reply):[^:]+:[^:]+$/.test(provenanceKey)
      && provenanceKey.split(':')[2] !== msg.to) {
      throw new Error('provenance recipient does not match message recipient');
    }
    msg = this.addressed(msg, false);
    return this.withPostedEvents(() => {
      const meta = envelopeMetaSql(this.db, true);
      const fromKindSql = columnPresent(this.db, 'from_kind') ? 'm.from_kind' : 'NULL AS from_kind';
      const existing = this.db.query(`SELECT m.id, m.sender, m.recipient, m.body, m.kind, m.reply_to, m.created_at, ${meta}, m.provenance_json, ${fromKindSql}, ${v2Select(this.db, true)}
        FROM msg_provenance p JOIN msg_messages m ON m.id = p.message_id WHERE p.provenance_key = ?`)
        .get(provenanceKey) as MessageRow | null;
      if (existing) return fromRow(existing);
      const consumed = this.consumeDoorPost(msg, this.clock(), { scope: 'provenance', key: provenanceKey });
      if (consumed) return consumed;
      if (msg.to.startsWith('group:') && !this.db.query('SELECT 1 FROM msg_groups WHERE address = ?').get(msg.to)) {
        throw new Error(`group not found: ${msg.to}`);
      }
      const reader = msg.to.startsWith('group:') || msg.to === 'ALL' ? null : this.readerVerdictFor(msg);
      if (reader?.action === 'hold') return this.holdForOwner(msg, reader, provenanceKey);
      const parked = this.parkOpMachineMail(msg, provenanceKey);
      if (parked) return parked;
      const folded = this.foldHandEscalation(msg);
      if (folded) {
        this.db.query('INSERT INTO msg_provenance(provenance_key, message_id) VALUES (?, ?)').run(provenanceKey, folded.id);
        return folded;
      }
      const message = this.insertMessage(msg);
      this.db.query('INSERT INTO msg_provenance(provenance_key, message_id) VALUES (?, ?)')
        .run(provenanceKey, message.id);
      if (msg.to === 'ALL') {
        try { debug.log('msg.broadcast-budget', 'provenance-exempt', { recipient: msg.to, count: 1, messageId: message.id, provenanceKey }); }
        catch { /* observability is fail-open; preserve the idempotent event */ }
      }
      return message;
    });
  }

  private insertMessage(input: MessageEnvelope, attemptToken?: string): Message {
    // RUNSHELL-OUTPUT-EGRESS-MASK-SINKS-FU: central mail write boundary masks secrets across CLI, MsgAsk, MsgPost, and direct store writes.
    const redactedInput: MessageEnvelope = {
      ...input,
      body: redactSecretText(input.body),
      ...(input.doneWhen !== undefined ? { doneWhen: redactSecretText(input.doneWhen) } : {}),
      ...(input.goal !== undefined ? { goal: redactSecretText(input.goal) } : {}),
    };
    let msg = validateMessageEnvelope(redactedInput);
    if (msg.refs?.some(ref => ref.startsWith('block:') || ref.startsWith('decision-order:'))) {
      const { stampDecisionOrder } = require('../kit/hand-stuck/orders.js') as typeof import('../kit/hand-stuck/orders.js');
      msg = stampDecisionOrder(msg, this.clock().getTime());
    }
    // ③ 이행된 원문에도 답장은 된다 — 운영 miss 일 때 보관 원장에 원문이 있으면 유효한 답장 대상이다.
    if (msg.replyTo !== undefined && this.db.query('SELECT 1 FROM msg_messages WHERE id = ?').get(msg.replyTo) === null
      && this.archivedMessagesWhere('id = ?', [msg.replyTo], 1).length === 0) {
      throw new Error(`reply target not found: #${msg.replyTo}`);
    }
    const createdAt = this.clock().toISOString();
    if (msg.supersedes !== undefined && !this.db.query('SELECT 1 FROM msg_messages WHERE id = ?').get(msg.supersedes)) throw new Error(`superseded message not found: #${msg.supersedes}`);
    // §5 canonical intent (v2 rows never store NULL): absent intent maps through the §1b legacy-kind table —
    // identical to the v1 read-path normalization (`fromRow`).
    const intent: MessageEnvelope['intent'] = msg.intent ?? (msg.verb ? legacyIntentFromVerb(msg.verb) : legacyIntent(msg.kind));
    const verb: MsgVerb = msg.verb ?? verbFromKindIntent({ kind: msg.kind, intent });
    // MSG-THREAD-AUTO (0.4.7 P1) — bind new-mail replies to open counterparty requests sharing a structured ref
    // (cell:/pr:) within the policy window (strictly structured fields, zero body regex) and auto-assign
    // correlationId on structured requests.
    const autoThread = columnPresent(this.db, 'correlation_id') && columnPresent(this.db, 'refs_json')
      ? resolveAutoThread(this.db, {
          from: msg.from,
          to: msg.to,
          intent,
          refs: msg.refs,
          replyTo: msg.replyTo,
          correlationId: msg.correlationId,
          createdAtMs: Date.parse(createdAt),
        })
      : { replyTo: msg.replyTo, correlationId: msg.correlationId, autoBound: false };
    const effectiveReplyTo = autoThread.replyTo;
    // ELS-ORCH-TASK-ENVELOPE §1 — a reply inherits the parent's correlationId when it carries none
    // (an explicit correlationId on the reply always wins; a parent without one leaves it absent).
    const correlationId = autoThread.correlationId ?? (effectiveReplyTo !== undefined && columnPresent(this.db, 'correlation_id')
      ? ((this.db.query('SELECT correlation_id FROM msg_messages WHERE id = ?').get(effectiveReplyTo) as { correlation_id: string | null } | null)?.correlation_id ?? undefined)
      : undefined);
    // needsAck default (SEAT-INBOX-PROTOCOL B1-A, doc-settled): request·decision → true, info·alert → false —
    // except a notice by kit/mail-route/notice-policy.yaml (passive kind · work-block shape): it informs, nobody owes a reply
    // (SILENCE-NOTICE-NOT-REQUEST). An explicit needsAck still wins.
    const needsAck = msg.needsAck ?? defaultNeedsAck(intent, msg);
    const baseOrigin = msg.origin ?? derivedOrigin(msg.from);
    // A crown directive is crown delegation even when the caller omitted the flag (mf3).
    const origin = baseOrigin && msg.crownDirective && baseOrigin.delegatedByCrown !== true
      ? { ...baseOrigin, delegatedByCrown: true as const }
      : baseOrigin;
    const fromKind = origin?.kind ?? null;
    const result = this.db.query(`INSERT INTO msg_messages(sender, recipient, body, kind, reply_to, created_at, expires_at, priority, supersedes, provenance_json, from_kind, intent, refs_json, deadline_at, needs_ack, crown_directive, schema_version, body_ref_json, origin_seat, origin_delegated, done_when, body_sha256, post_attempt, correlation_id, result_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(msg.from, msg.to, msg.body, msg.kind ?? null, effectiveReplyTo ?? null, createdAt, msg.expiresAt ?? null, msg.priority ?? null, msg.supersedes ?? null, msg.provenance ? JSON.stringify(msg.provenance) : null, fromKind, intent, msg.refs ? JSON.stringify(msg.refs) : null, msg.deadlineAt ?? null, needsAck ? 1 : 0, msg.crownDirective ?? null, 2, null, origin?.seat ?? null, origin?.delegatedByCrown === undefined ? null : (origin.delegatedByCrown ? 1 : 0), msg.doneWhen ?? null, messageBodySha256(msg.body), attemptToken ?? null, correlationId ?? null, msg.result ? JSON.stringify(msg.result) : null);
    const id = Number(result.lastInsertRowid);
    recordProxyLesson(this.db, { id, from: msg.from, body: msg.body, createdAt });
    // An addressed recipient's direct reply and outbox transition share this write transaction.
    // Other participants and replies to another thread must never suppress escalation.
    if (msg.replyTo !== undefined && msg.kind === 'reply' && this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dormant_guardian_outbox'").get()) {
      this.db.query(`UPDATE dormant_guardian_outbox SET state = 'replied'
        WHERE message_id = ? AND state IN ('pending', 'running')
        AND EXISTS (SELECT 1 FROM msg_messages original WHERE original.id = ? AND original.recipient = ? AND original.sender = ?)`)
        .run(msg.replyTo, msg.replyTo, msg.from, msg.to);
    }
    // CROWN-GOAL-APPLY — the structured goal rides its own column (same transaction as the INSERT above).
    if (msg.goal !== undefined && columnPresent(this.db, 'goal_text')) this.db.query('UPDATE msg_messages SET goal_text = ? WHERE id = ?').run(msg.goal, id);
    // MSG-THREE-VERBS — persist canonical verb (ask | propose | decide | fact) in the same transaction.
    if (columnPresent(this.db, 'verb')) this.db.query('UPDATE msg_messages SET verb = ? WHERE id = ?').run(verb, id);
    // OP-SILENCE-TURN-MAIL — an automatic door (explicit, else the process door) marks its row; a turn leaves it NULL.
    const door = mailDoorOf(msg.door);
    if (door !== undefined && columnPresent(this.db, 'door')) this.db.query('UPDATE msg_messages SET door = ? WHERE id = ?').run(door, id);
    if (this.shouldSuppressBellForIncident(msg, intent)) {
      try { debug.log('msg', 'msg.post.incident-batched', { msgId: id, to: msg.to, kind: msg.kind ?? intent }); }
      catch { /* observability is fail-open */ }
    } else {
      this.queueBell(msg.to, id);
    }
    // SEAT-INBOX B1-C §4a — posted = 원장 커밋. 수신자 칸은 주소 그대로(ALL · group 포함).
    recordReceiptOn(this.db, { messageId: id, recipient: msg.to, state: 'posted', source: 'ledger' }, () => new Date(createdAt),
      { deferEvent: emit => { this.pendingPostedEvents.push(emit); } });
    // ELS-SERVER-EVENT-HUB-NO-DB-POLL — the sidecar line waits with the posted receipts: emitted only past the
    // outermost commit, dropped with a rollback (withPostedEvents drains this queue after the commit).
    this.pendingPostedEvents.push(() => this.emitLedgerEvent('post'));
    // fed-state mail flow counter — after commit, fail-open.
    this.pendingPostedEvents.push(() => { recordFedFact({ type: 'mail', state: 'post', from: msg.from, to: msg.to, kind: msg.kind ?? intent, ref: String(id), source: 'msg-store' }); });
    // ELS-ORCH-TASK-ENVELOPE §1 — the returned message reflects the stored row: a reply's
    // inherited/auto-bound replyTo + correlationId and the result envelope.
    return {
      id,
      ...msg,
      ...(effectiveReplyTo !== undefined ? { replyTo: effectiveReplyTo } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
      intent,
      verb,
      needsAck,
      ...(origin ? { origin } : {}),
      schemaVersion: 2,
      createdAt,
    };
  }

  /**
   * DIRECTIVE-EXPIRY (Q5) — close an earlier mail: its expiry becomes now (never later than it already was), so every
   * unread read (held list · MsgList · digest) drops it. Only its sender or OP / CLAUDE-OP may retract.
   * Returns the closed id, or null when it had already lapsed.
   */
  retract(messageId: number, by: string, now: Date = new Date()): { retracted: number; previousExpiresAt: string | null } | null {
    const original = this.getMessage(messageId);
    if (original === null) throw new Error(`retracted message not found: #${messageId}`);
    const retractor = canonicalMessageAddress(by);
    if (!mayRetract(retractor, original.from)) throw new Error(`${retractor} may not retract #${messageId} (sender ${original.from}; only the sender or OP / CLAUDE-OP)`);
    if (!hasEnvelopeMetadata(this.db)) throw new Error('message ledger has no expiry column');
    if (!isLive(original, now.getTime())) return null;
    this.db.query('UPDATE msg_messages SET expires_at = ? WHERE id = ?').run(now.toISOString(), messageId);
    return { retracted: messageId, previousExpiresAt: original.expiresAt ?? null };
  }

  /**
   * OUTBOUND-COALESCE (H6) — append `body` to the newest mail `from` → `to` inside the window that the receiver has not
   * read, acked or taken into a turn (no delivered-or-later receipt) and that itself was foldable (no crown · goal ·
   * retraction · alert · P0). Returns the updated mail, or null when there is none (the caller posts a new row).
   */
  coalesceInto(from: string, to: string, body: string, windowMs: number, now: Date = new Date()): Message | null {
    const sender = canonicalMessageAddress(from);
    const recipient = canonicalMessageAddress(to);
    if (recipient === 'ALL' || recipient.startsWith('group:')) return null;
    return this.db.transaction((): Message | null => {
      const since = new Date(now.getTime() - windowMs).toISOString();
      const receipts = hasReceiptTable(this.db) ? "AND NOT EXISTS (SELECT 1 FROM msg_receipts r WHERE r.message_id = m.id AND r.recipient = m.recipient AND r.state <> 'posted')" : '';
      const acks = hasMessageAckTable(this.db) ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient)' : '';
      const crown = columnPresent(this.db, 'crown_directive') ? 'AND m.crown_directive IS NULL' : '';
      const goal = columnPresent(this.db, 'goal_text') ? 'AND m.goal_text IS NULL' : '';
      const meta = hasEnvelopeMetadata(this.db) ? "AND m.supersedes IS NULL AND COALESCE(m.priority, 0) < 1 AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday('now'))" : '';
      const row = this.db.query(`SELECT m.id FROM msg_messages m WHERE m.sender = ? AND m.recipient = ? AND m.created_at >= ?
          AND m.id > COALESCE((SELECT last_id FROM msg_cursors WHERE recipient = m.recipient), 0)
          AND m.kind IN ('info', 'notice', 'status', 'coord') AND m.reply_to IS NULL
          ${crown} ${goal} ${meta} ${acks} ${receipts} ORDER BY m.id DESC LIMIT 1`).get(sender, recipient, since) as { id: number } | null;
      if (row === null) return null;
      const current = this.getMessage(row.id);
      if (current === null) return null;
      const merged = appendedBody(current.body, redactSecretText(body), now);
      this.db.query('UPDATE msg_messages SET body = ? WHERE id = ?').run(merged, row.id);
      if (columnPresent(this.db, 'body_sha256')) this.db.query('UPDATE msg_messages SET body_sha256 = ? WHERE id = ?').run(messageBodySha256(merged), row.id);
      return this.getMessage(row.id);
    }).immediate();
  }

  /** MSG-NOISE (Q9) — the top sender × kind pairs by row count since `since` (kind-less rows read as «-»). */
  noiseTop(since: Date, limit: number = 5): Array<{ sender: string; kind: string; count: number }> {
    return this.db.query(`SELECT sender, COALESCE(NULLIF(kind, ''), '-') AS kind, COUNT(*) AS count FROM msg_messages
      WHERE created_at >= ? GROUP BY sender, COALESCE(NULLIF(kind, ''), '-') ORDER BY count DESC, sender ASC, kind ASC LIMIT ?`)
      .all(since.toISOString(), limit) as Array<{ sender: string; kind: string; count: number }>;
  }

  /** OUTBOUND-COALESCE (H6) — rows `from` stored since `since` (the outbound metric · soft budget). */
  countSentSince(from: string, since: Date): number {
    return (this.db.query('SELECT COUNT(*) AS count FROM msg_messages WHERE sender = ? AND created_at >= ?')
      .get(canonicalMessageAddress(from), since.toISOString()) as { count: number }).count;
  }

  /**
   * DIRECTIVE-EXPIRY (Q5) — mail to `recipient` (direct) whose expiry fell inside (since, now] and that the seat never
   * acked: the turn-start snapshot names each lapsed directive once and counts the rest.
   */
  listLapsed(recipient: string, since: Date, now: Date = new Date(), limit: number = 200): Message[] {
    const to = canonicalMessageAddress(recipient);
    if (!hasEnvelopeMetadata(this.db)) return [];
    const ack = hasMessageAckTable(this.db) ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = ?)' : '';
    const ids = this.db.query(`SELECT m.id FROM msg_messages m WHERE m.recipient = ? AND m.expires_at IS NOT NULL
        AND julianday(m.expires_at) > julianday(?) AND julianday(m.expires_at) <= julianday(?) ${ack} ORDER BY m.id DESC LIMIT ?`)
      .all(to, since.toISOString(), now.toISOString(), ...(ack ? [to] : []), limit) as Array<{ id: number }>;
    return ids.map(row => this.getMessage(row.id)).filter((m): m is Message => m !== null);
  }

  /** A replied order becomes eligible for backlog folding. Publish its reply only with its decision. */
  postOrderReply(input: MessageEnvelope, receipts: readonly ReceiptInput[]) {
    return this.withPostedEvents(() => {
      const reply = this.post(input, { dedupe: false });
      const results = this.recordReceipts(receipts);
      return { reply, seen: results[0]!.recorded };
    });
  }

  /** Commit receipts and compatibility ACKs together, publishing events only after commit. */
  recordReceipts(inputs: readonly ReceiptInput[]): ReceiptRecordOutcome[] {
    const results = this.withPostedEvents(() => inputs.map(input => this.recordReceipt(input)));
    if (!this.db.inTransaction) this.emitLedgerEvent('receipt');
    return results;
  }

  /**
   * SEAT-INBOX B1-C — one forward-only receipt for (message, recipient). The recipient must be a concrete seat
   * except for `posted`. Compat ack rows are written with it (§4c). Structured callers only — never text.
   */
  recordReceipt(input: ReceiptInput): ReceiptRecordOutcome {
    const recipient = canonicalMessageAddress(input.recipient);
    if (input.state !== 'posted' && (recipient === 'ALL' || recipient.startsWith('group:'))) throw new Error('receipt recipient must be one seat');
    if (input.state !== 'posted' && this.getMessage(input.messageId) !== null && this.messageStatus(recipient, input.messageId) === null)
      throw new Error(`message #${input.messageId} is not addressed to ${recipient}`);
    // [seat-mail #14 wiring] seen/done 3계기 clock — 이 깔때기 하나가 CLI·TUI·도구 전 경로를 커버한다.
    // orphan guard(unknown id 미기록)·fail-soft는 sink 안. clock upsert는 멱등이라 이중 기록 무해.
    // [JUD must=1 수리] recordReceiptOn 이 throw(done needs evidence 등)하면 clock 에 doneAt 이 남으면 안 된다 —
    // 검증·기록이 성공한 뒤에만 clock 을 남긴다(순서: receipt 먼저, clock 나중).
    const deferEvent = this.postedEventDepth > 0 ? (emit: () => void) => { this.pendingPostedEvents.push(emit); } : undefined;
    const receipt = recordReceiptOn(this.db, { ...input, recipient }, this.clock, { deferEvent });
    // A terminal receipt leaves the seat's actionable set; posted rings with the INSERT, delivered/seen are the
    // listener's own bookkeeping (ringing them would only wake it to re-read what it just took).
    if ((TERMINAL_RECEIPT_STATES as readonly string[]).includes(input.state)) {
      const ring = () => this.queueBell(recipient, input.messageId);
      if (deferEvent) deferEvent(ring);
      else ring();
    }
    if (input.state === 'seen' || input.state === 'done')
      recordReceiptClock(this.db, { messageId: input.messageId, recipient, event: input.state });
    // ELS-SERVER-EVENT-HUB-NO-DB-POLL — emitted only past a committed write (inside a caller's transaction the
    // caller's own completion point emits; any one complete line wakes the full recompute).
    if (!this.db.inTransaction) this.emitLedgerEvent('receipt');
    return receipt;
  }

  /**
   * A217 — requests nobody has seen: intent=request ⊕ needsAck to one seat, posted inside [postedAfter, postedBefore],
   * with no `seen`-or-later receipt and no ack (explicit or cursor). One query · newest first · SQL LIMIT, so stale
   * requests to a retired or mistyped seat (outside the window) never crowd out a fresh one (#38198 REVIEW-2 ①).
   */
  listUnseenRequests(query: { postedBefore: Date; postedAfter: Date; limit?: number;
    /**
     * SEAT-MAIL-ACK-SLA: `seen` (default) = nobody has seen it · `ack` = nobody has DECIDED it (accepted · rejected · done ·
     * expired) — a seen or hand-acked request still counts, because the SLA asks for accept/reject with a reason.
     */
    stage?: 'seen' | 'ack';
    /** Page below this id (newest first) — callers that need every row walk pages instead of stopping at `limit` (#38361 Terra ③). */
    beforeId?: number;
    /** Structured kinds excluded before pagination; absent preserves the legacy SLA query. */
    excludedKinds?: readonly string[] }): Array<{ message: Message; recipient: string; current: ReceiptState | null }> {
    const ackStage = query.stage === 'ack';
    const limit = query.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be between 1 and 1000');
    if (!columnPresent(this.db, 'intent') || !columnPresent(this.db, 'needs_ack')) return [];
    const receipts = hasReceiptTable(this.db);
    const acks = hasMessageAckTable(this.db);
    const meta = envelopeMetaSql(this.db, true);
    const fromKindSql = columnPresent(this.db, 'from_kind') ? 'm.from_kind' : 'NULL AS from_kind';
    const rows = this.db.query(`SELECT m.id, m.sender, m.recipient, m.body, m.kind, m.reply_to, m.created_at, ${meta}, m.provenance_json, ${fromKindSql}, ${v2Select(this.db, true)},
        ${receipts ? `(SELECT r.state FROM msg_receipts r WHERE r.message_id = m.id AND r.recipient = m.recipient AND r.state IN (${ackStage ? "'posted','delivered','seen'" : "'posted','delivered'"}) ORDER BY r.id DESC LIMIT 1)` : 'NULL'} AS receipt_state
      FROM msg_messages m
      WHERE m.intent = 'request' AND m.needs_ack = 1 AND m.recipient <> 'ALL' AND m.recipient NOT LIKE 'group:%'
        AND m.created_at >= ? AND m.created_at <= ?
        ${query.excludedKinds?.length ? `AND (m.kind IS NULL OR lower(trim(m.kind)) NOT IN (${query.excludedKinds.map(() => '?').join(', ')}))` : ''}
        ${query.beforeId === undefined ? '' : `AND m.id < ${Math.trunc(query.beforeId)}`}
        ${ackStage ? '' : 'AND m.id > COALESCE((SELECT c.last_id FROM msg_cursors c WHERE c.recipient = m.recipient), 0)'}
        ${acks ? `AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient${ackStage ? " AND a.status = 'done'" : ''})` : ''}
        ${receipts ? `AND NOT EXISTS (SELECT 1 FROM msg_receipts r WHERE r.message_id = m.id AND r.recipient = m.recipient AND r.state IN (${ackStage ? '' : "'seen',"}'accepted','rejected','done','expired'))` : ''}
      ORDER BY m.id DESC LIMIT ?`).all(query.postedAfter.toISOString(), query.postedBefore.toISOString(), ...(query.excludedKinds ?? []).map(k => k.trim().toLowerCase()), limit) as Array<MessageRow & { receipt_state: ReceiptState | null }>;
    return rows.map(row => ({ message: fromRow(row), recipient: row.recipient, current: row.receipt_state }));
  }

  /**
   * SEAT-MAIL-ACK-SLA alert ledger (#38361 Terra ①②): one row per (request, late seat, stage, alert target) that was SENT.
   * Separate from the overdue receipt — a `--mark` run or the other stage never consumes an alert — and written in the
   * same transaction as the alert mail, so a target whose post failed has no row and a rerun retries only that target.
   * Post one SLA alert unless that (request, seat, stage, target) was already alerted. Returns null if skipped, consumed or held without a message row. */
  postSlaAlertOnce(key: { messageId: number; recipient: string; stage: string; target: string }, envelope: MessageEnvelope): Message | null {
    return this.withPostedEvents(() => {
      this.db.exec(MSG_SLA_ALERTS_SCHEMA);
      const sent = this.db.query('SELECT 1 FROM msg_sla_alerts WHERE message_id = ? AND recipient = ? AND stage = ? AND target = ?')
        .get(key.messageId, key.recipient, key.stage, key.target);
      if (sent) return null;
      // A terminal receipt or done ack may have arrived since silence-watch selected the batch.
      if (key.stage === 'due' && this.db.query(`SELECT 1 FROM msg_receipts
          WHERE message_id=? AND recipient=? AND state IN ('done','rejected','expired')
        UNION ALL SELECT 1 FROM msg_message_acks WHERE message_id=? AND recipient=? AND status='done' LIMIT 1`)
        .get(key.messageId, key.recipient, key.messageId, key.recipient)) return null;
      const alert = this.post(envelope, { outcome: true });
      if ('consumed' in alert || !(alert.id > 0)) return null;
      this.db.query('INSERT INTO msg_sla_alerts (message_id, recipient, stage, target, alert_id, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(key.messageId, key.recipient, key.stage, key.target, alert.id, this.clock().toISOString());
      return alert;
    });
  }

  /** Newest receipt id (0 when none or before migration) — the SSE receipt scan starts here. */
  latestReceiptId(): number { return latestReceiptIdOn(this.db); }

  /** Receipts in append order, filtered by message and/or original sender. */
  listReceipts(query: ReceiptQuery = {}): Receipt[] {
    return listReceiptsOn(this.db, { ...query, ...(query.from === undefined ? {} : { from: canonicalSeatId(query.from) }) });
  }

  /** Persist a caller-owned request ID and its normalized payload atomically with the message.
   * Reusing an ID for a different payload is an error, even after a process restart. Unlike
   * windowed dedupe, distinct request IDs retain independent post outcomes. */
  postIdempotent(requestId: string, input: MessageEnvelope, mode: OutcomeMode): MessagePostResult;
  postIdempotent(requestId: string, input: MessageEnvelope): Message;
  postIdempotent(requestId: string, input: MessageEnvelope, _mode?: OutcomeMode): MessagePostResult {
    if (typeof requestId !== 'string' || !requestId.trim()) throw new Error('requestId must be nonempty');
    const message = validateMessageEnvelope(input);
    const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)])) : value;
    const payload = JSON.stringify(canonical(message));
    return this.withPostedEvents(() => {
      const prior = this.db.query('SELECT payload, message_id FROM msg_request_posts WHERE request_id = ?').get(requestId) as { payload: string; message_id: number } | null;
      if (prior) {
        if (prior.payload !== payload) throw new Error(`requestId payload conflict: ${requestId}`);
        const existing = this.getMessage(prior.message_id);
        if (!existing) throw new Error(`requestId message missing: ${requestId}`);
        return { ...existing, deduped: true };
      }
      // a requestId already HELD (msg_reader_held · request:<id>) answers like a stored post: same payload → the held shape ·
      // a different payload (another recipient included) → conflict — whatever the verdict for this retry would be
      // compared by the sha of the UNREDACTED canonical payload (two secrets that mask alike are still different payloads)
      const payloadSha = new Bun.CryptoHasher('sha256').update(payload).digest('hex');
      if (this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_reader_held'").get()) {
        this.ensureReaderHeldTable();   // migrate an older shape before reading its columns
        const held = this.db.query('SELECT id, payload_sha, envelope_json FROM msg_reader_held WHERE provenance_key = ?').get(`request:${requestId}`) as { id: number; payload_sha: string | null; envelope_json: string | null } | null;
        if (held) {
          // only the sha of the unredacted payload proves «the same post» — a row without it (written before the column) never does → conflict
          if (held.payload_sha === null || held.payload_sha !== payloadSha) throw new Error(`requestId payload conflict: ${requestId}`);
          return { id: 0, ...message, createdAt: this.clock().toISOString(), digested: held.id };
        }
      }
      const consumed = this.consumeDoorPost(message, this.clock(), { scope: 'request', key: requestId, payloadSha });
      if (consumed) return consumed;
      if (message.to.startsWith('group:') && !this.db.query('SELECT 1 FROM msg_groups WHERE address = ?').get(message.to)) throw new Error(`group not found: ${message.to}`);
      // MAIL-READER-REGISTRY-ONE — the idempotent entrance reads the registry too (held once per requestId · a turn is forwarded).
      if (message.to !== 'ALL' && !message.to.startsWith('group:')) {
        const reader = this.readerVerdictFor(message);
        if (reader.action === 'hold') return this.holdForOwner(message, reader, `request:${requestId}`, payloadSha);
      }
      const routed = message.to === 'ALL' || message.to.startsWith('group:') ? message : this.forwardedByReaders(message);
      const posted = this.insertMessage(routed);
      this.db.query('INSERT INTO msg_request_posts(request_id, payload, message_id) VALUES (?, ?, ?)').run(requestId, payload, posted.id);
      this.maybeCopyToBatonActing(posted, message, this.clock().getTime());
      return posted;
    });
  }

  /** Persist a dormant request and its dispatch obligation in the same ledger transaction.
   * This deliberately does not dispatch: callers need a durable, idempotent worker first. */
  postDormantGuardian(input: MessageEnvelope, options: { dedupe?: boolean; attemptToken?: string } = {}): Message {
    const message = validateMessageEnvelope(input);
    if (message.to === 'ALL' || message.to.startsWith('group:') || message.replyTo !== undefined)
      throw new Error('dormant guardian requires a direct original request');
    return this.withPostedEvents(() => {
      installDormantGuardianOutbox(this.db);
      const posted = this.post(message, { ...options, outcome: true });
      if ('consumed' in posted || posted.to !== message.to) throw new Error('dormant request was redirected');
      enqueueDormantGuardian(this.db, posted.id, posted.to, Date.parse(posted.createdAt));
      return posted;
    });
  }

  /** ELS-HQ-ACTING-BATON ③: while OP's acting baton is live, copy OP-bound mail/approvals/alerts to the acting seat (original stays in OP). */
  private maybeCopyToBatonActing(row: Message, message: MessageEnvelope, nowMs: number): void {
    if (this.batonDirOption === null) return;
    const batonDir = this.batonDirOption === 'live' ? join(elanousStateRoot(), 'els') : this.batonDirOption;
    const baton = readActiveBatonFile(batonDir, nowMs);
    if (!baton) return;
    const copy = buildBatonCopyEnvelope({
      id: row.id,
      from: message.from,
      to: message.to,
      body: message.body,
      ...(message.kind ? { kind: message.kind } : {}),
      ...(message.intent ? { intent: message.intent } : {}),
      ...(message.refs ? { refs: message.refs } : {}),
      ...(message.needsAck !== undefined ? { needsAck: message.needsAck } : {}),
      ...(message.priority !== undefined ? { priority: message.priority } : {}),
      ...(message.deadlineAt ? { deadlineAt: message.deadlineAt } : {}),
      ...(message.doneWhen ? { doneWhen: message.doneWhen } : {}),
      ...(message.correlationId ? { correlationId: message.correlationId } : {}),
    }, baton);
    if (copy) this.insertMessage(copy);
  }

  /** INCIDENT-MODE: suppress wake bells for routine info/report mail while an incident is active; alert/decision/P0/crown stay immediate. */
  private shouldSuppressBellForIncident(message: MessageEnvelope, intent: MessageEnvelope['intent']): boolean {
    if (this.incidentStateRootOption === null) return false;
    try {
      const stateRoot = this.incidentStateRootOption === 'live' ? elanousStateRoot() : this.incidentStateRootOption;
      if (!readActiveIncident(stateRoot)) return false;
      const packagedPolicy = defaultIncidentModePolicyPath(join(import.meta.dir, '../..'));
      const policy = this.incidentPolicyOption ?? loadIncidentModePolicy(existsSync(packagedPolicy) ? packagedPolicy : defaultIncidentModePolicyPath(process.cwd()));
      return shouldBatchInfoMailDuringIncident(stateRoot, policy, {
        ...(message.kind ? { kind: message.kind } : {}),
        ...(intent ? { intent } : {}),
        ...(message.priority !== undefined ? { priority: message.priority } : {}),
        ...(message.crownDirective ? { crownDirective: message.crownDirective } : {}),
      });
    } catch {
      return false;
    }
  }
  private findConsumedDoorPost(identity: PostIdentity): { payload_sha: string | null; outcome: ConsumedDoorPost } | null {
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_consumed_door_posts'").get()) return null;
    const row = this.db.query('SELECT payload_sha, outcome_json FROM msg_consumed_door_posts WHERE scope = ? AND post_key = ?')
      .get(identity.scope, identity.key) as { payload_sha: string | null; outcome_json: string } | null;
    return row && { payload_sha: row.payload_sha, outcome: JSON.parse(row.outcome_json) as ConsumedDoorPost };
  }

  /**
   * MAIL-AUTO-REPLY-INVARIANT — consume door responses before they reach any mail insert. The kinds are the policy table's
   * (graphs/policies/mail-auto-reply.yaml · never literals here); a door's non-ask self mail is a bell (scheduled wake), not a row.
   * First-class mail (kit/first-class-lane) and the registry's urgent body prefix are never consumed.
   */
  private consumeDoorPost(
    message: MessageEnvelope,
    now: Date,
    identity?: PostIdentity,
  ): ConsumedDoorPost | null {
    if (identity) {
      const prior = this.findConsumedDoorPost(identity);
      if (prior) {
        if (identity.scope === 'request' && prior.payload_sha !== identity.payloadSha) {
          throw new Error(`requestId payload conflict: ${identity.key}`);
        }
        return prior.outcome;
      }
    }
    const outcome = this.consumeDoorResponse(message, now);
    if (outcome && identity) {
      this.db.query('INSERT INTO msg_consumed_door_posts(scope, post_key, payload_sha, outcome_json) VALUES (?, ?, ?, ?)')
        .run(identity.scope, identity.key, identity.payloadSha ?? null, JSON.stringify(outcome));
    }
    return outcome;
  }

  private consumeDoorResponse(message: MessageEnvelope, now: Date): ConsumedDoorPost | null {
    const door = mailDoorOf(message.door);
    if (!door || message.result || message.origin?.kind === 'human' || deriveMessageFromKind(message.from) === 'human') return null;
    let policy: ReturnType<typeof readAutoReplyPolicy>;
    try { policy = this.autoReplyOption ?? readAutoReplyPolicy(); } catch { return null; }
    // an empty / unreadable table consumes nothing (fail toward «deliver as written»)
    if (!policy.replyKinds.size && !policy.rejectionKinds.size && !policy.wakeKinds.size && !policy.selfWake) return null;
    const kind = message.kind?.toLowerCase() ?? '';
    const rejection = policy.rejectionKinds.has(kind);
    const response = rejection || policy.replyKinds.has(kind) || message.replyTo !== undefined;
    const intent = message.intent ?? (message.verb ? legacyIntentFromVerb(message.verb) : legacyIntent(kind));
    const verb = verbFromKindIntent({ ...message, intent });
    if (verb === 'ask' || verb === 'propose' || intent === 'request' || intent === 'alert'
      || message.goal || message.crownDirective) return null;
    if (this.urgentMail(message)) return null;

    const self = message.from === message.to;
    const wake = policy.wakeKinds.has(kind) || (self && policy.selfWake && !response);
    if (!response && !(self && wake)) return null;
    const targetId = message.replyTo ?? (response && message.refs?.length
      ? resolveAutoThread(this.db, { ...message, intent, createdAtMs: now.getTime() }).replyTo
      : undefined);
    const live = targetId === undefined ? null : this.getMessage(targetId);
    const original = live ?? (targetId === undefined ? null : this.archivedMessagesWhere('id = ?', [targetId], 1)[0]);
    if (original?.door && original.origin?.kind !== 'human' && original.from === message.to && original.to === message.from) {
      // An existing reply can still be in an older ledger. Consuming its answer must not write a receipt either.
      const originalVerb = verbFromKindIntent(original);
      const originalKind = (original.kind ?? '').toLowerCase();
      if ((policy.replyKinds.has(originalKind) || policy.rejectionKinds.has(originalKind))
        && originalVerb !== 'ask' && originalVerb !== 'propose') {
        return { consumed: 'reply-loop', from: message.from, to: message.to, originalId: original.id };
      }
      // The receipt ledger references live mail rows. Archived requests retain their normal reply path.
      if (!live) return null;
      const body = redactSecretText(message.body);
      const receipt = recordReceiptOn(this.db, {
        messageId: live.id, recipient: message.from, source: 'ledger',
        ...(rejection ? { state: 'rejected', reason: body.trim() || 'Rejected by an automated door' }
          : { state: 'accepted', evidence: body }),
      }, () => now, { deferEvent: emit => { this.pendingPostedEvents.push(emit); } });
      if (receipt.recorded) this.pendingPostedEvents.push(() => this.emitLedgerEvent('receipt'));
      return { consumed: 'receipt', from: message.from, to: message.to, originalId: live.id };
    }
    if (!self || message.replyTo !== undefined) return null;
    // a self mail is a wake: ring the seat's bell (scheduled wake) instead of storing a row
    this.pendingPostedEvents.push(() => {
      this.queueBell(message.to, 0);
      this.flushBells();
    });
    try { debug.log('msg', 'msg.auto-reply.self-wake', { from: message.from, door, kind: kind || null }); } catch { /* fail-open */ }
    return { consumed: 'wake', from: message.from, to: message.to };
  }

  /** First-class by the lane policy, or the reader registry's urgent body prefix (first characters only) — never folded. */
  private urgentMail(msg: MessageEnvelope): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fc = require('../kit/first-class-lane/index.js') as typeof import('../kit/first-class-lane/index.js');
      if (fc.isFirstClassMail({ kind: msg.kind ?? null, intent: msg.intent ?? null, priority: msg.priority ?? null, crownDirective: msg.crownDirective ?? null, origin: msg.origin ?? null, refs: msg.refs ?? [], deadlineAt: msg.deadlineAt ?? null })) return true;
    } catch { /* fail-open: not urgent by the lane */ }
    const reg = this.readerRegistry() ?? (() => { try { return readReaderRegistry(); } catch { return null; } })();
    const lead = msg.body.trimStart();
    return !!reg && reg.urgentBodyPrefixes.some((x) => lead.startsWith(x));
  }

  /** `dedupe: true` = the sender idempotency key applies (see {@link MSG_DEDUPE_WINDOW_MS}). */
  // Generic sender surfaces use the outcome overload because the process door can be inherited.
  post(input: MessageEnvelope, options: PostOptions & OutcomeMode): MessagePostResult;
  post(input: MessageEnvelope, options?: PostOptions): Message;
  post(input: MessageEnvelope, options: PostOptions & Partial<OutcomeMode> = {}): MessagePostResult {
    if (this.dbPath !== ':memory:' && hqWriteFrozen(dirname(dirname(this.dbPath)))) {
      throw new Error('HQ write freeze is active; retry posting mail after it is lifted');
    }
    let message = validateMessageEnvelope(input);
    let coordinator: string | undefined;
    if (message.to === '@coordinator' || message.to === 'OP') {
      try {
        coordinator = mailCoordinatorOf(loadJournal(elsJournalPath()), message.from);
      } catch (error) {
        // Contextual addresses must fail closed; existing direct OP mail must remain deliverable
        // even if the optional ELS journal is corrupt or the sender's space is ambiguous.
        if (message.to === '@coordinator') throw error;
      }
      if (message.to === '@coordinator') {
        if (!coordinator || coordinator === message.from) throw new Error(`no distinct coordinator for ${message.from}`);
        message = { ...message, to: coordinator };
      }
    }
    if (message.to === 'OP' && coordinator === message.from && message.replyTo !== undefined) {
      const source = this.getMessage(message.replyTo) ?? this.archivedMessagesWhere('id = ?', [message.replyTo], 1)[0];
      if (source?.to === message.from && source.from !== message.from) {
        message = { ...message, body: `[원 발신자: ${source.from} · 원 우편 #${source.id}]\n${message.body}` };
      }
    }
    // MAIL-DEAD-ADDRESS-GUARD — a sender entrance (dedupe) with no automatic door is a seat's own post: refused at a dead address.
    message = this.addressed(message, options.dedupe === true && mailDoorOf(input.door) === undefined);
    // ELN-MSG-POST-IDEMPOTENT — the lookup and the insert share one IMMEDIATE transaction on EVERY branch (a seat,
    // `group:`, `ALL`): a concurrent identical post waits for this one and then finds it (no unique index can express
    // «within N minutes»). Sender entrances (`msg post`, MsgPost) opt in; programmatic producers keep exact append.
    const windowMs = options.dedupe === true ? this.dedupeWindowMs : 0;
    const causeKey = messageCauseKey(message);
    const hasCauseRef = (message.refs ?? []).some(ref => /^(?:causeRef|dedupKey):/i.test(ref));
    const now = this.clock();
    const recent = (): Message | null => {
      if (windowMs <= 0 || causeFoldProtected(message)) return null;
      if (causeKey) return this.findRecentCausePost(message, causeKey, new Date(now.getTime() - windowMs).toISOString(), now.toISOString());
      // State reports without a known explicit cause must not be conflated by the old body-based rule.
      if (hasCauseRef || /^(?:status|receipt)$/i.test(message.kind ?? '')) return null;
      return this.findRecentPost(message, new Date(now.getTime() - windowMs).toISOString());
    };
    const insert = (envelope: MessageEnvelope): Message => this.insertMessage(envelope, options.attemptToken);
    let posted = this.withPostedEvents((): MessagePostResult => {
      const handled = this.consumeDoorPost(message, now,
        options.attemptToken === undefined ? undefined : { scope: 'attempt', key: options.attemptToken });
      if (handled) return handled;
      const eventCause = explicitCauseKey(message);
      if (eventCause) this.recordCauseEvent(message, eventCause, now.toISOString());
      if (message.to.startsWith('group:')) {
        if (!this.db.query('SELECT 1 FROM msg_groups WHERE address = ?').get(message.to)) throw new Error(`group not found: ${message.to}`);
        const existing = recent();
        return existing === null ? insert(message) : this.recordRepeat(existing, windowMs);
      }
      if (message.to !== 'ALL') {
        // HAND-RAISE-DOMAIN-ROUTING — the same ✋ ask again inside the window (any recipient: a reroute may differ) is
        // answered by reference to the first row: no new row, no new wake, no new rung.
        const refusedSign = this.repeatSignOrder(message, now);
        if (refusedSign) return refusedSign;
        const sameAsk = options.dedupe === true ? this.findRepeatHandAsk(message) : null;
        if (sameAsk) return sameAsk;
        // MAIL-READER-REGISTRY-ONE — machine mail to an address no body reads: the owner's held row ⊕ digest (no mail row · nothing lost).
        const reader = this.readerVerdictFor(message);
        if (reader.action === 'hold') return this.holdForOwner(message, reader);
        const parked = this.parkOpMachineMail(message);
        if (parked) return parked;
        const existing = recent();
        const row = existing === null ? insert(message) : this.recordRepeat(existing, windowMs);
        if (existing === null) {
          this.maybeCopyToBatonActing(row, message, now.getTime());
          if (message.to === OP_DIGEST_RECIPIENT && coordinator && coordinator !== message.from && coordinator !== OP_DIGEST_RECIPIENT) {
            insert({ ...message, to: coordinator, replyTo: row.id, body: `[OP 직행 참조 · 원 우편 #${row.id}]\n${message.body}` });
          }
        }
        if (message.to === OP_DIGEST_RECIPIENT) this.flushOpDigestIfDue();
        return row;
      }
      // ALL: a retried identical broadcast is the same logical send — it returns the stored row.
      const existing = recent();
      if (existing !== null) return this.recordRepeat(existing, windowMs);
      // MSG-FILTERS-RELAX: the old 2-per-hour broadcast cap folded the 3rd broadcast into a summary and lost its body.
      // Every broadcast is stored now; the budget table stays only so older binaries keep opening the ledger.
      return insert(message);
    });
    if ('consumed' in posted) return posted;
    if (posted.deduped) {
      try { debug.log('msg', 'msg.post.deduped', { msgId: posted.id, from: posted.from, to: posted.to, windowMs, repeatCount: posted.repeatCount }, { level: 'warn' }); }
      catch { /* observability is fail-open */ }
    }
    // SEAT-MAIL #24 — a sender-entrance reply (options.dedupe === true: `msg post` — `--no-dedupe` skips it — and the
    // MsgPost tool; the same boundary as #16 dedupe) auto-acks the original for the replying seat: one per-message
    // ack row (the original leaves that seat's unread set) while every cursor stays untouched (#89448 — an ack never
    // moves a cursor). Only an original addressed to the replying seat qualifies (original.to === message.from); ALL
    // broadcasts, group mail and other seats' mail are naturally excluded. A failed auto-ack is a warn, never a post
    // failure — the reply is already stored.
    const resolvedReplyTo = posted.replyTo ?? message.replyTo;
    if (options.dedupe === true && resolvedReplyTo !== undefined) {
      try {
        // ③ 원문이 보관돼도 auto-ack 은 남는다 — 조회만 폴백(쓰기는 운영 원장).
        const liveOriginal = this.getMessage(resolvedReplyTo);
        const original = liveOriginal ?? this.archivedMessagesWhere('id = ?', [resolvedReplyTo], 1)[0] ?? null;
        if (original !== null && original.to === message.from) {
          if (liveOriginal !== null) this.ackMessage(message.from, resolvedReplyTo, 'acked');
          else { this.ackArchivedOriginal(message.from, resolvedReplyTo, 'acked'); this.flushBells(); }
          posted = { ...posted, autoAcked: resolvedReplyTo };
        }
      } catch (error) {
        try { debug.log('msg', 'msg.post.auto-ack-failed', { msgId: posted.id, replyTo: resolvedReplyTo, from: message.from, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
        catch { /* observability is fail-open */ }
      }
    }
    return posted;
  }

  /**
   * ELN-MSG-POST-IDEMPOTENT MF4 — the message stored under a provenance (origin) key, or null. The `--origin-key` path is
   * idempotent BY THAT KEY (appendWithProvenance returns the existing row), so recovery after an ambiguous write may
   * claim success through it: the key names one logical message by contract, whichever attempt stored it.
   */
  findByProvenanceKey(provenanceKey: string): Message | null {
    const row = this.db.query('SELECT message_id FROM msg_provenance WHERE provenance_key = ?').get(provenanceKey) as { message_id: number } | null;
    return row === null ? null : this.getMessage(row.message_id);
  }

  /**
   * #38516 r3 MF2 — recovery on the `--origin-key` path. The write may have failed BEFORE its own validation ran, so the
   * stored row under the key is this send only if it is the same sender → recipient; otherwise null (the caller reports
   * the original write error — never another recipient's row as this send's success).
   */
  findByProvenanceKeyFor(provenanceKey: string, input: Pick<MessageEnvelope, 'from' | 'to'>): MessagePostResult | null {
    const found = this.findByProvenanceKey(provenanceKey)
      ?? this.findConsumedDoorPost({ scope: 'provenance', key: provenanceKey })?.outcome ?? null;
    if (found === null) return null;
    return found.from === canonicalSeatId(input.from) && found.to === canonicalSeatId(input.to) ? found : null;
  }

  /**
   * ELN-MSG-POST-IDEMPOTENT MF3 — the row THIS attempt committed, by the token written in the same INSERT. Recovery after
   * an ambiguous write error only claims success through this: an older identical row never stands in for a send that
   * was not stored.
   */
  findPostByAttempt(attemptToken: string, mode: OutcomeMode): MessagePostResult | null;
  findPostByAttempt(attemptToken: string): Message | null;
  findPostByAttempt(attemptToken: string, mode?: OutcomeMode): MessagePostResult | null {
    if (mode) {
      const consumed = this.findConsumedDoorPost({ scope: 'attempt', key: attemptToken });
      if (consumed) return consumed.outcome;
    }
    const columns = new Set((this.db.query('PRAGMA table_info(msg_messages)').all() as { name: string }[]).map(row => row.name));
    if (!columns.has('post_attempt')) return null;
    const row = this.db.query('SELECT id FROM msg_messages WHERE post_attempt = ? ORDER BY id DESC LIMIT 1').get(attemptToken) as { id: number } | null;
    return row === null ? null : this.getMessage(row.id);
  }

  createGroup(name: string, owner: string): string {
    const address = canonicalGroupAddress(name.startsWith('group:') ? name : `group:${name}`);
    const seat = canonicalSeatId(owner);
    const created = this.db.transaction(() => {
      this.db.query('INSERT INTO msg_groups(address) VALUES (?)').run(address);
      this.db.query('INSERT INTO msg_group_memberships(address, seat, joined_after_id) VALUES (?, ?, ?)')
        .run(address, seat, this.latestId());
      return address;
    }).immediate();
    this.emitLedgerEvent('group');
    return created;
  }

  joinGroup(group: string, member: string): boolean {
    const address = canonicalGroupAddress(group);
    const seat = canonicalSeatId(member);
    const joined = this.db.transaction(() => {
      if (!this.db.query('SELECT 1 FROM msg_groups WHERE address = ?').get(address)) throw new Error(`group not found: ${address}`);
      const existing = this.db.query('SELECT 1 FROM msg_group_memberships WHERE address = ? AND seat = ? AND left_after_id IS NULL')
        .get(address, seat);
      if (existing) return false;
      this.db.query('INSERT INTO msg_group_memberships(address, seat, joined_after_id) VALUES (?, ?, ?)')
        .run(address, seat, this.latestId());
      return true;
    }).immediate();
    if (joined) this.emitLedgerEvent('group');
    return joined;
  }

  leaveGroup(group: string, member: string): boolean {
    const address = canonicalGroupAddress(group);
    const seat = canonicalSeatId(member);
    const left = this.db.transaction(() => {
      const result = this.db.query(`UPDATE msg_group_memberships SET left_after_id = ?
        WHERE id = (SELECT id FROM msg_group_memberships WHERE address = ? AND seat = ? AND left_after_id IS NULL ORDER BY id DESC LIMIT 1)`)
        .run(this.latestId(), address, seat);
      return result.changes > 0;
    }).immediate();
    if (left) this.emitLedgerEvent('group');
    return left;
  }

  listGroups(member: string): string[] {
    const seat = canonicalSeatId(member);
    return (this.db.query('SELECT DISTINCT address FROM msg_group_memberships WHERE seat = ? AND left_after_id IS NULL ORDER BY address')
      .all(seat) as Array<{ address: string }>).map(row => row.address);
  }

  isGroupDelivery(message: Message, recipient: string): boolean {
    const seat = canonicalSeatId(recipient);
    return message.to.startsWith('group:') && Boolean(this.db.query(`SELECT 1 FROM msg_group_memberships
      WHERE address = ? AND seat = ? AND ? > joined_after_id AND (left_after_id IS NULL OR ? <= left_after_id)`)
      .get(message.to, seat, message.id, message.id));
  }

  /** Delivery state is separate from the single linked reply; an uncertain send keeps its claim. */
  taDeliveryStatus(requestId: number): 'pending' | 'delivered' | null {
    return (this.db.query('SELECT status FROM msg_ta_delivery WHERE request_id = ?').get(requestId) as { status: 'pending' | 'delivered' } | null)?.status ?? null;
  }

  setTaDeliveryStatus(requestId: number, status: 'pending' | 'delivered'): void {
    this.db.query(`INSERT INTO msg_ta_delivery(request_id, status) VALUES (?, ?)
      ON CONFLICT(request_id) DO UPDATE SET status = excluded.status`).run(requestId, status);
  }

  /** A short DB transaction grants one sender the external delivery. An abandoned claim stays ambiguous. */
  claimTaDelivery(requestId: number): string | null {
    return this.db.transaction(() => {
      if (this.taDeliveryStatus(requestId) !== 'pending') return null;
      const previous = this.db.query('SELECT 1 FROM msg_ta_claim WHERE request_id = ?').get(requestId);
      if (previous) return null;
      const token = randomUUID();
      this.db.query('INSERT INTO msg_ta_claim(request_id, token) VALUES (?, ?)').run(requestId, token);
      return token;
    }).immediate();
  }

  taDeliveryClaimState(requestId: number): 'none' | 'held' {
    return this.db.query('SELECT 1 FROM msg_ta_claim WHERE request_id = ?').get(requestId) ? 'held' : 'none';
  }

  /** Only the active sender may settle or report its own attempt; stale failures cannot overwrite success.
    * The claim cleanup runs after the settle commits and is fail-open: a cleanup failure must not flip
    * a durable settle into a reported failure — the stale claim keeps blocking rival claims while the
    * owner may re-settle, so the leftover row only narrows retries instead of losing the stored reply. */
  settleTaDelivery(requestId: number, token: string, replyBody: string, delivered: boolean): boolean {
    const settled = this.db.transaction(() => {
      const owner = this.db.query('SELECT token FROM msg_ta_claim WHERE request_id = ?').get(requestId) as { token: string } | null;
      if (owner?.token !== token || this.taDeliveryStatus(requestId) === 'delivered') return false;
      if (delivered) this.setTaDeliveryStatus(requestId, 'delivered');
      this.updateTaReply(requestId, replyBody);
      return true;
    }).immediate();
    if (settled) {
      try { this.db.query('DELETE FROM msg_ta_claim WHERE request_id = ? AND token = ?').run(requestId, token); }
      catch (error) { console.error(`msg: ta claim cleanup failed after settle — request #${requestId}; the claim stays held`, error); }
    }
    return settled;
  }

  /** Keep the claim after any transport/settlement exception: publication may already have happened. */
  markTaDeliveryUnknown(requestId: number, token: string, replyBody: string): boolean {
    return this.db.transaction(() => {
      const owner = this.db.query('SELECT token FROM msg_ta_claim WHERE request_id = ?').get(requestId) as { token: string } | null;
      if (owner?.token !== token || this.taDeliveryStatus(requestId) === 'delivered') return false;
      this.updateTaReply(requestId, replyBody);
      return true;
    }).immediate();
  }

  /** Settle only the TA reply reserved for this request; never create a second reply. */
  updateTaReply(requestId: number, body: string): void {
    const changed = this.db.query(`UPDATE msg_messages SET body = ? WHERE id = (
      SELECT id FROM msg_messages WHERE reply_to = ? AND sender = 'TA' ORDER BY id ASC LIMIT 1
    ) AND sender = 'TA'`).run(body, requestId);
    if (changed.changes !== 1) throw new Error(`TA reply missing: #${requestId}`);
  }

  /** Messages strictly after the supplied cursor, ordered by durable insertion ID. */
  /** `includeAcked`: history reading — messages acknowledged one by one (or marked seen, §4c compat ack) stay in the list. */
  listByRecipient(recipient: string, after: number = 0, limit: number = 100, opts: { includeAcked?: boolean } = {}): Message[] {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    validCursor(after);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be between 1 and 1000');
    return this.readWithSchema((hasReplyTo, hasGroupMemberships, hasProvenance, hasFromKind) => {
      const hasAcks = hasMessageAckTable(this.db);
      const hasMetadata = hasEnvelopeMetadata(this.db);
      const groupClause = hasGroupMemberships ? ` OR EXISTS (
        SELECT 1 FROM msg_group_memberships gm WHERE gm.address = m.recipient AND gm.seat = ?
          AND m.id > gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id <= gm.left_after_id)
      )` : '';
      const acksJoin = hasAcks ? 'LEFT JOIN msg_message_acks a ON a.message_id=m.id AND a.recipient=?' : '';
      const ackFilter = hasAcks && !opts.includeAcked ? 'AND a.message_id IS NULL' : '';
      const expiryFilter = hasMetadata ? "AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday('now'))" : '';
      const metadata = hasMetadata ? 'm.expires_at, m.priority, m.supersedes' : 'NULL AS expires_at, NULL AS priority, NULL AS supersedes';
      const provenance = hasProvenance ? 'm.provenance_json' : 'NULL AS provenance_json';
      const params = [...(hasAcks ? [to] : []), after, to, to, ...(hasGroupMemberships ? [to] : []), limit];
      return (this.db.query(`SELECT m.id, m.sender, m.recipient, m.body, m.kind, ${hasReplyTo ? 'm.reply_to' : 'NULL AS reply_to'}, m.created_at, ${metadata}, ${provenance}, ${hasFromKind ? 'm.from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, true)} FROM msg_messages m ${acksJoin}
        WHERE m.id > ? ${expiryFilter} ${ackFilter} AND (m.recipient = ? OR (m.recipient = 'ALL' AND m.sender <> ?)${groupClause}) ORDER BY m.id ASC LIMIT ?`)
        .all(...params) as MessageRow[]).map(fromRow);
    });
  }

  /** One message by durable ID, or null when absent. */
  getMessage(messageId: number): Message | null {
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    return this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => {
      const metadata = hasEnvelopeMetadata(this.db) ? 'expires_at, priority, supersedes' : 'NULL AS expires_at, NULL AS priority, NULL AS supersedes';
      const provenance = hasProvenance ? 'provenance_json' : 'NULL AS provenance_json';
      const row = this.db.query(`SELECT id, sender, recipient, body, kind, ${hasReplyTo ? 'reply_to' : 'NULL AS reply_to'}, created_at, ${metadata}, ${provenance}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
        WHERE id = ?`).get(messageId) as MessageRow | null;
      return row === null ? null : fromRow(row);
    });
  }

  messageStatus(recipient: string, messageId: number): 'delivered' | 'acked' | 'done' | null {
    const to = canonicalMessageAddress(recipient);
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    const hasAcks = hasMessageAckTable(this.db);
    const hasGroups = hasGroupMembershipTable(this.db);
    const ackProjection = hasAcks ? '(SELECT status FROM msg_message_acks WHERE message_id=m.id AND recipient=?)' : 'NULL';
    const groupEligibility = hasGroups ? ` OR EXISTS (SELECT 1 FROM msg_group_memberships gm WHERE gm.address=m.recipient AND gm.seat=?
      AND m.id>gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id<=gm.left_after_id))` : '';
    const row = this.db.query(`SELECT m.recipient, m.sender, ${ackProjection} AS explicit_status, COALESCE(c.last_id,0) AS cursor_id FROM msg_messages m
      LEFT JOIN msg_cursors c ON c.recipient=? WHERE m.id=?
      AND (m.recipient=? OR (m.recipient='ALL' AND m.sender<>?)${groupEligibility})`)
      .get(...[...(hasAcks ? [to] : []), to, messageId, to, to, ...(hasGroups ? [to] : [])]) as { recipient: string; sender: string; explicit_status: 'acked' | 'done' | null; cursor_id: number } | null;
    if (!row) return null;
    return row.explicit_status ?? (messageId <= row.cursor_id ? 'acked' : 'delivered');
  }

  // MSG-LEDGER-ARCHIVE-THREAD-READ-FU ③ — 보관 이행 뒤에도 원문에 답장하고 스레드를 온전히 읽는 읽기 폴백.
  // 쓰기(답장 INSERT·영수·ack)는 운영 원장에만 둔다: 보관 원장은 읽기 전용이고, «이동 행은 운영 store 의
  // getMessage → null» 이행 계약(#39606)은 그대로다. 폴백은 운영 원장이 대상을 못 찾은 읽기 경로에만 든다 —
  // 보관 원장 부재·훼손은 빈 결과로 내려 운영 조회를 깨지 않는다(fail-soft).
  private get archiveReader(): Database | null {
    if (this.archivePathOption === null) return null;
    if (this.archiveDb === null) {
      if (!existsSync(this.archivePathOption)) return null;
      // JUD-B #39635 mustFix: 보관 원장은 운영 조회의 보강 자료일 뿐 — 열기(busyTimeout PRAGMA 포함)가
      // 실패하는 파일(훼손·권한·잠금)은 폴백 없음(null)로 내려 listReplies/listThread 를 깨지 않는다(fail-soft).
      try {
        this.archiveDb = new Database(this.archivePathOption, { readonly: true });
        this.archiveDb.exec(`PRAGMA busy_timeout = ${MSG_BUSY_TIMEOUT_MS}`);
      } catch {
        this.archiveDb = null;
        return null;
      }
    }
    return this.archiveDb;
  }

  /** 보관 원장의 행 읽기 — 스키마 판정은 보관 원장 스스로에게 묻는다(운영과 열 구성이 다를 수 있다). */
  private archivedMessagesWhere(where: string, params: Array<string | number>, limit: number): Message[] {
    const db = this.archiveReader;
    if (db === null) return [];
    try {
      if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_messages'").get() === null) return [];
      const metadata = hasEnvelopeMetadata(db) ? 'expires_at, priority, supersedes' : 'NULL AS expires_at, NULL AS priority, NULL AS supersedes';
      const provenance = columnPresent(db, 'provenance_json') ? 'provenance_json' : 'NULL AS provenance_json';
      const fromKind = columnPresent(db, 'from_kind') ? 'from_kind' : 'NULL AS from_kind';
      const replyTo = columnPresent(db, 'reply_to') ? 'reply_to' : 'NULL AS reply_to';
      const rows = db.query(`SELECT id, sender, recipient, body, kind, ${replyTo}, created_at, ${metadata}, ${provenance}, ${fromKind}, ${v2Select(db, false)}
        FROM msg_messages WHERE ${where} ORDER BY id ASC LIMIT ?`).all(...params, limit) as MessageRow[];
      return rows.map(fromRow);
    } catch {
      return [];
    }
  }

  /** 스레드 끝점(id·reply_to)의 보관 원장 조회 — 운영 miss 시에만 불린다. */
  private archivedThreadTarget(messageId: number): { id: number; reply_to: number | null } | null {
    const db = this.archiveReader;
    if (db === null) return null;
    try {
      if (!columnPresent(db, 'reply_to')) {
        const bare = db.query('SELECT id FROM msg_messages WHERE id = ?').get(messageId) as { id: number } | null;
        return bare === null ? null : { id: bare.id, reply_to: null };
      }
      return db.query('SELECT id, reply_to FROM msg_messages WHERE id = ?').get(messageId) as { id: number; reply_to: number | null } | null;
    } catch {
      return null;
    }
  }

  /** 스레드 루트의 보관 행 — 루트와 답장 양쪽에서 보관 행을 모은다. */
  private archivedThreadRows(rootId: number, after: number, limit: number): Message[] {
    const db = this.archiveReader;
    if (db === null) return [];
    // JUD-B #39635 mustFix: 스키마 조회(columnPresent)도 보강 읽기의 일부 — 실패는 빈 결과로 내린다.
    let hasReplyTo = false;
    try { hasReplyTo = columnPresent(db, 'reply_to'); } catch { return []; }
    return this.archivedMessagesWhere(
      `id > ? AND (id = ? ${hasReplyTo ? 'OR reply_to = ?' : ''})`,
      hasReplyTo ? [after, rootId, rootId] : [after, rootId], limit);
  }

  /** 운영 행이 우선인 id 오름차순 병합 — 같은 id 가 양쪽에 살면(충돌 잔존) 운영 행으로 읽는다. */
  private static mergeById(live: Message[], archived: Message[], limit: number): Message[] {
    if (archived.length === 0) return live;
    const merged = new Map(live.map(message => [message.id, message]));
    for (const message of archived) if (!merged.has(message.id)) merged.set(message.id, message);
    return [...merged.values()].sort((a, b) => a.id - b.id).slice(0, limit);
  }

  /** Replies pointing at the supplied message, ordered by durable insertion ID. */
  listReplies(messageId: number, limit: number = 100, afterId: number = 0): Message[] {
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be between 1 and 1000');
    validCursor(afterId);
    return this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => {
      const live = hasReplyTo
        ? (this.db.query(`SELECT id, sender, recipient, body, kind, reply_to, created_at, ${envelopeMetaSql(this.db, false)}, ${hasProvenance ? 'provenance_json' : 'NULL AS provenance_json'}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
          WHERE reply_to = ? AND id > ? ORDER BY id ASC LIMIT ?`).all(messageId, afterId, limit) as MessageRow[]).map(fromRow)
        : [];
      // ③ 답장까지 이행된 스레드도 같은 호출로 — 보관 행을 합친다(운영 행 우선 · id 오름차순).
      return MsgStore.mergeById(live, this.archivedMessagesWhere('reply_to = ? AND id > ?', [messageId, afterId], limit), limit);
    });
  }

  /** A request and its direct replies, in insertion order, independent of recipient cursors. */
  listThread(messageId: number, after: number = 0, limit: number = 100): Message[] {
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    validCursor(after);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be between 1 and 1000');
    return this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => {
      const target = this.db.query(`SELECT id, ${hasReplyTo ? 'reply_to' : 'NULL AS reply_to'} FROM msg_messages WHERE id = ?`)
        .get(messageId) as { id: number; reply_to: number | null } | null;
      // ③ 운영에 없는 스레드 끝점은 보관 원장에서 본다 — 원문이 이행돼도 스레드는 예외 없이 온전하다.
      const resolved = target ?? this.archivedThreadTarget(messageId);
      if (resolved === null) throw new Error(`message not found: #${messageId}`);
      const rootId = resolved.reply_to ?? resolved.id;
      const live = (this.db.query(`SELECT id, sender, recipient, body, kind, ${hasReplyTo ? 'reply_to' : 'NULL AS reply_to'}, created_at, ${envelopeMetaSql(this.db, false)}, ${hasProvenance ? 'provenance_json' : 'NULL AS provenance_json'}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
        WHERE id > ? AND (id = ? ${hasReplyTo ? 'OR reply_to = ?' : ''}) ORDER BY id ASC LIMIT ?`)
        .all(...(hasReplyTo ? [after, rootId, rootId, limit] : [after, rootId, limit])) as MessageRow[]).map(fromRow);
      return MsgStore.mergeById(live, this.archivedThreadRows(rootId, after, limit), limit);
    });
  }

  /**
   * ELS-ORCH-TASK-ENVELOPE §2 — collect one correlation chain: the replies carrying the
   * `correlationId` and, per reply sender, that sender's furthest receipt on the message they
   * replied to. `join` picks the return point: `all` — every fan-out addressee's own reply is
   * resolved (a `result` envelope, or an `expired` receipt on the replied-to message: an expired
   * follow never resolves, so its absence from the done count is the partial result; an addressee
   * still owed a reply stays pending to the wall clock — and an `expired` receipt on that
   * addressee's own original is their termination, not a wait); `quorum` — `quorum`
   * replies carry `result.state === 'done'`; `first` — one does. `timeoutMs` is wall-clock
   * (`Date.now`, not the injected ledger clock): an expiry returns the partial result with
   * `timedOut: true` instead of throwing. This is the store's first awaiting method — a poll
   * between snapshots, never a blocking sleep, so the host process keeps serving between checks.
   */
  async collect(correlationId: string, opts: { join?: 'all' | 'quorum' | 'first'; quorum?: number; timeoutMs?: number } = {}): Promise<CollectResult> {
    if (typeof correlationId !== 'string' || correlationId.trim() === '') throw new Error('correlationId must be a non-empty string');
    const join = opts.join ?? 'all';
    if (join !== 'all' && join !== 'quorum' && join !== 'first') throw new Error(`invalid collect join: ${String(join)}`);
    if (opts.quorum !== undefined && (!Number.isSafeInteger(opts.quorum) || opts.quorum < 1)) throw new Error('collect quorum must be a positive integer');
    if (join === 'quorum' && opts.quorum === undefined) throw new Error('collect quorum join needs a quorum');
    if (opts.timeoutMs !== undefined && (!Number.isSafeInteger(opts.timeoutMs) || opts.timeoutMs < 0)) throw new Error('collect timeoutMs must be a nonnegative integer');
    const deadline = opts.timeoutMs === undefined ? undefined : Date.now() + opts.timeoutMs;
    const pollMs = opts.timeoutMs === undefined ? 50 : Math.max(5, Math.min(100, Math.ceil(opts.timeoutMs / 20)));
    for (;;) {
      const snapshot = this.collectSnapshot(correlationId);
      const resolved = join === 'all' ? snapshot.pending === 0
        : join === 'quorum' ? snapshot.done >= (opts.quorum as number)
        : snapshot.done >= 1;
      if (resolved) return { ...snapshot, timedOut: false };
      if (deadline !== undefined && Date.now() >= deadline) return { ...snapshot, timedOut: true };
      await new Promise<void>(resolve => setTimeout(resolve, pollMs));
    }
  }

  /** One collect snapshot: the chain's reply rows, each sender's furthest receipt on the replied-to
   * message, and the resolution counts. `pending` counts only unresolved replies and unanswered
   * originals — an `expired` receipt (the reply sender's on the replied-to message, or an
   * unanswered addressee's own on their original) terminates that target instead of pending forever. */
  private collectSnapshot(correlationId: string): CollectResult {
    if (!columnPresent(this.db, 'correlation_id')) return { replies: [], receipts: {}, done: 0, failed: 0, pending: 0, timedOut: false };
    const { replies, unanswered } = this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => {
      if (!hasReplyTo) return { replies: [] as Message[], unanswered: [] as Array<{ id: number; recipient: string }> };
      const replies = (this.db.query(`SELECT id, sender, recipient, body, kind, reply_to, created_at, ${envelopeMetaSql(this.db, false)}, ${hasProvenance ? 'provenance_json' : 'NULL AS provenance_json'}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
        WHERE correlation_id = ? AND reply_to IS NOT NULL ORDER BY id ASC`).all(correlationId) as MessageRow[]).map(fromRow);
      // ELS-ORCH-TASK-ENVELOPE §2 (JUD-B #140802) — each original's addressee owes their own reply
      // (`from` = the addressee, `reply_to` = the original): a silent addressee is an unanswered
      // wait target, so a fan-out is never an early empty return while an addressee still owes one.
      const unanswered = (this.db.query('SELECT id, recipient FROM msg_messages WHERE correlation_id = ? AND reply_to IS NULL ORDER BY id ASC').all(correlationId) as Array<{ id: number; recipient: string }>)
        .filter(original => !replies.some(reply => reply.replyTo === original.id && reply.from === original.recipient));
      return { replies, unanswered };
    });
    const receipts: Record<string, ReceiptState> = {};
    let done = 0;
    let failed = 0;
    let pending = 0;
    for (const reply of replies) {
      if (reply.result?.state === 'done') done += 1;
      else if (reply.result?.state === 'failed') failed += 1;
      const repliedTo = reply.replyTo;
      const furthest = repliedTo === undefined || !hasReceiptTable(this.db) ? null
        : currentReceiptState((this.db.query('SELECT state FROM msg_receipts WHERE message_id = ? AND recipient = ?')
          .all(repliedTo, reply.from) as Array<{ state: ReceiptState }>).map(row => row.state));
      if (furthest !== null) receipts[reply.from] = furthest;
      // ELS-ORCH-TASK-ENVELOPE §2 — an expired follow will never resolve: close the reply instead of counting it pending forever.
      if (reply.result === undefined && furthest !== 'expired') pending += 1;
    }
    // ELS-ORCH-TASK-ENVELOPE §2 (JUD-B #140802 · judb-39920-471e820a4007) — `all` waits for the
    // fan-out's every addressee until they terminate, expiry included: an unanswered original whose
    // addressee's receipt on it already went `expired` is a terminated target (the partial result
    // names it in `receipts`), not a pending one; a silent addressee with no or a still-live
    // receipt stays pending to the wall clock, so the join never returns early on silence.
    for (const original of unanswered) {
      const furthest = !hasReceiptTable(this.db) ? null
        : currentReceiptState((this.db.query('SELECT state FROM msg_receipts WHERE message_id = ? AND recipient = ?')
          .all(original.id, original.recipient) as Array<{ state: ReceiptState }>).map(row => row.state));
      if (furthest !== null) receipts[original.recipient] = furthest;
      if (furthest !== 'expired') pending += 1;
    }
    return { replies, receipts, done, failed, pending, timedOut: false };
  }

  list(recipient: string, after: number = 0, limit: number = 100, opts: { includeAcked?: boolean } = {}): Message[] {
    return this.listByRecipient(recipient, after, limit, opts);
  }

  /** One ordered scan for every SSE subscriber; recipient filtering happens in the server. */
  listAfter(after: number, limit: number = 1000): Message[] {
    validCursor(after);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit must be between 1 and 1000');
    return this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => (this.db.query(`SELECT id, sender, recipient, body, kind, ${hasReplyTo ? 'reply_to' : 'NULL AS reply_to'}, created_at, ${envelopeMetaSql(this.db, false)}, ${hasProvenance ? 'provenance_json' : 'NULL AS provenance_json'}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
      WHERE id > ? ORDER BY id ASC LIMIT ?`).all(after, limit) as MessageRow[]).map(fromRow));
  }

  /** Read a half-open UTC timestamp window for periodic message-mirror summaries. */
  listCreatedBetween(start: string, end: string): Message[] {
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error('invalid message time window');
    return this.readWithSchema((hasReplyTo, _groups, hasProvenance, hasFromKind) => (this.db.query(`SELECT id, sender, recipient, body, kind,
      ${hasReplyTo ? 'reply_to' : 'NULL AS reply_to'}, created_at, ${envelopeMetaSql(this.db, false)}, ${hasProvenance ? 'provenance_json' : 'NULL AS provenance_json'}, ${hasFromKind ? 'from_kind' : 'NULL AS from_kind'}, ${v2Select(this.db, false)} FROM msg_messages
      WHERE created_at >= ? AND created_at < ? ORDER BY id ASC`).all(new Date(startMs).toISOString(), new Date(endMs).toISOString()) as MessageRow[]).map(fromRow));
  }

  latestId(): number {
    return (this.db.query('SELECT COALESCE(MAX(id), 0) AS id FROM msg_messages').get() as { id: number }).id;
  }

  getCursor(recipient: string): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    return (this.db.query('SELECT last_id FROM msg_cursors WHERE recipient = ?').get(to) as { last_id: number } | null)?.last_id ?? 0;
  }

  /** Atomically reject future IDs and keep concurrent or stale acknowledgements from rewinding. */
  advanceCursor(recipient: string, cursor: number): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    validCursor(cursor);
    const result = this.db.query(`INSERT INTO msg_cursors(recipient, last_id)
      SELECT ?, ? WHERE ? <= (SELECT COALESCE(MAX(id), 0) FROM msg_messages)
      ON CONFLICT(recipient) DO UPDATE SET last_id = MAX(msg_cursors.last_id, excluded.last_id)`)
      .run(to, cursor, cursor);
    if (result.changes === 0) throw new Error('cursor exceeds the latest message ID');
    this.queueBell(to, cursor);
    // ELS-SERVER-EVENT-HUB-NO-DB-POLL — emitted only past a committed write (inside a caller's transaction the
    // caller's own completion point emits; any one complete line wakes the full recompute).
    if (!this.db.inTransaction) this.emitLedgerEvent('ack');
    return this.getCursor(to);
  }

  ack(recipient: string, cursor: number): number { return this.advanceCursor(recipient, cursor); }

  /**
   * Cursor ack. The CLI hand-ack of #38305 also leaves «seen» for every message it moves past (unacknowledged · after the
   * cursor · ≤ through) in one transaction — a terminal's human eyes are the eyes-on evidence. The agent's MsgAck tool
   * (#122460 · CX-16 postland 실측 2026-11-21) moves the cursor only: a tool call is not processing, «seen» is the answered
   * turn's receipt (tui-queue, queueItemId-bound) — the tool-ack seen the 11-18 rule added was stamped before the answer
   * (seen 영수 queueItemId 공백 · 정답 턴의 queue 결속 seen 은 not-forward 로 밀림). A failed receipt is a warn and never
   * changes the ack.
   */
  ackThroughSeen(recipient: string, through: number, source: Extract<ReceiptSource, 'cli-ack' | 'tool-ack'>): number {
    const moved = this.db.transaction(() => {
      // #122460 — a tool call is not processing: the agent's MsgAck advances the cursor and leaves the seen receipt to
      // the turn that answers the message.
      if (source !== 'cli-ack') return this.ack(recipient, through);
      const HAND_ACK_SEEN_MAX = 1000; // Source: #38305 REVIEW ③ — the same bound as listByRecipient's page
      const page = this.listByRecipient(recipient, this.getCursor(recipient), HAND_ACK_SEEN_MAX);
      const passing = page.filter(message => message.id <= through).map(message => message.id);
      if (page.length === HAND_ACK_SEEN_MAX && page.every(message => message.id <= through)) {
        try { debug.log('msg.receipt-writer', 'hand-ack-seen-truncated', { recipient, through, marked: passing.length, source }, { level: 'warn' }); }
        catch { /* observability is fail-open */ }
      }
      const moved = this.ack(recipient, through);
      for (const id of passing) {
        try { this.recordReceipt({ messageId: id, recipient, state: 'seen', source }); }
        catch (error) {
          try { debug.log('msg.receipt-writer', 'record-failed', { msgId: id, recipient, state: 'seen', source, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
          catch { /* observability is fail-open */ }
        }
      }
      return moved;
    }).immediate();
    // ELS-SERVER-EVENT-HUB-NO-DB-POLL — the cursor move and the seen receipts are visible only now: one line wakes the recompute.
    this.emitLedgerEvent('ack');
    return moved;
  }

  /** ③ 보관된 원문에 대한 자리 한정 ack — 운영 원장에 ack 행만 남긴다(보관 원장은 읽기 전용). */
  private ackArchivedOriginal(recipient: string, messageId: number, status: 'acked' | 'done'): void {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    this.db.query(`INSERT INTO msg_message_acks(message_id, recipient, status) VALUES (?, ?, ?)
      ON CONFLICT(message_id,recipient) DO UPDATE SET status=excluded.status`).run(messageId, to, status);
    this.queueBell(to, messageId);
  }

  /** Acknowledge exactly one delivered message for its recipient without moving past siblings. */
  ackMessage(recipient: string, messageId: number, status: 'acked' | 'done' = 'acked'): boolean {    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error('message ID must be a positive integer');
    if (status !== 'acked' && status !== 'done') throw new Error('status must be acked or done');
    const result = this.db.query(`INSERT INTO msg_message_acks(message_id, recipient, status)
      SELECT id, ?, ? FROM msg_messages WHERE id=? AND (recipient=? OR (recipient='ALL' AND sender<>?) OR EXISTS (
        SELECT 1 FROM msg_group_memberships gm WHERE gm.address=msg_messages.recipient AND gm.seat=?
          AND msg_messages.id>gm.joined_after_id AND (gm.left_after_id IS NULL OR msg_messages.id<=gm.left_after_id)))
      ON CONFLICT(message_id,recipient) DO UPDATE SET status=excluded.status`)
      .run(to, status, messageId, to, to, to);
    if (!result.changes) throw new Error(`message not found for ${to}: #${messageId}`);
    this.queueBell(to, messageId);
    if (!this.db.inTransaction) this.emitLedgerEvent('ack');
    recordFedFact({ type: 'mail', state: 'ack', seat: to, ref: String(messageId), source: 'msg-store' });
    return true;
  }

  /** The explicit per-id ack row of (recipient, message) — null = none (the cursor is not read). */
  explicitAck(recipient: string, messageId: number): 'acked' | 'done' | null {
    if (!hasMessageAckTable(this.db)) return null;
    const row = this.db.query('SELECT status FROM msg_message_acks WHERE message_id = ? AND recipient = ?')
      .get(messageId, canonicalMessageAddress(recipient)) as { status: 'acked' | 'done' } | null;
    return row?.status ?? null;
  }

  /**
   * SILENCE-NOTICE-NOT-REQUEST — the exact undo of one `ackMessage`: put the explicit ack row of (recipient, message) back
   * to what it was before (`null` = there was none → the row is removed). The receipt ledger is never touched.
   */
  restoreAck(recipient: string, messageId: number, prior: 'acked' | 'done' | null): boolean {
    const to = canonicalMessageAddress(recipient);
    if (!hasMessageAckTable(this.db)) return false;
    const changes = prior === null
      ? this.db.query('DELETE FROM msg_message_acks WHERE message_id = ? AND recipient = ?').run(messageId, to).changes
      : this.db.query('UPDATE msg_message_acks SET status = ? WHERE message_id = ? AND recipient = ?').run(prior, messageId, to).changes;
    if (changes && !this.db.inTransaction) this.emitLedgerEvent('ack');
    return changes > 0;
  }

  /** A batch either acknowledges every requested message or none, without moving the cursor. */
  ackMessages(recipient: string, ids: readonly number[]): void {
    if (!ids.length) throw new Error('at least one message ID is required');
    this.db.transaction(() => { for (const id of ids) this.ackMessage(recipient, id); }).immediate();
    if (!this.db.inTransaction) this.emitLedgerEvent('ack');
  }

  unreadCount(recipient: string): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    return unreadCountOn(this.db, to);
  }

  /**
   * MSG-RECEIPT-IMPLIES-ACK ② — the seat counter («[미읽음 총 N통]»): unread mail that still needs this seat. Same unread
   * set as {@link unreadCount} (cursor · per-id ack · expiry), narrowed to ACTIONABLE rows: needsAck, or intent
   * request · decision · alert; and no terminal receipt (accepted · rejected · done · expired) for this recipient.
   * Info mail never counts — it is read, not handled.
   */
  actionableUnreadCount(recipient: string): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    const arms = unreadArmsOn(this.db, to);
    // MAIL-INFO-AUTO-CONSUME — «needs this seat» = the consume rule's ack duty (mail-importance.yaml consume:): ack-required
    // kinds always · consume-on-delivery kinds never · any other kind by needsAck or intent request/decision/alert.
    const actionable = ackRequiredSql({ intent: columnPresent(this.db, 'intent'), needsAck: columnPresent(this.db, 'needs_ack') });
    const terminal = hasReceiptTable(this.db)
      ? `AND NOT EXISTS (SELECT 1 FROM msg_receipts r WHERE r.message_id = m.id AND r.recipient = ?
          AND r.state IN (${TERMINAL_RECEIPT_STATES.map(state => `'${state}'`).join(', ')}))`
      : '';
    return (this.db.query(`SELECT COUNT(*) AS count FROM (${arms.sql}) u JOIN msg_messages m ON m.id = u.id
      WHERE ${actionable} ${terminal}`).get(...arms.params, ...(terminal ? [to] : [])) as { count: number }).count;
  }

  /** MAIL-INFO-AUTO-CONSUME — «미확인» for boards (els ls badge · world lens): unread minus named information (info · report …). */
  unconsumedUnreadCount(recipient: string): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    const arms = unreadArmsOn(this.db, to);
    const info = consumedByDeliverySql({ intent: columnPresent(this.db, 'intent'), needsAck: columnPresent(this.db, 'needs_ack') });
    return (this.db.query(`SELECT COUNT(*) AS count FROM (${arms.sql}) u JOIN msg_messages m ON m.id = u.id WHERE NOT ${info}`)
      .get(...arms.params) as { count: number }).count;
  }

  /**
   * MSG-RECEIPT-IMPLIES-ACK ③ — one-shot backfill (`eln msg ack --to <seat> --receipted`): per-id ack every message this
   * recipient already has a terminal receipt for (done → done, the rest → acked). Idempotent: an existing ack is kept
   * (never downgraded). Returns the ids newly acked, oldest first.
   */
  ackReceipted(recipient: string): number[] {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL' || to.startsWith('group:')) throw new Error('receipted ack needs one seat');
    if (!hasReceiptTable(this.db)) return [];
    const ids = this.db.transaction((): number[] => {
      const rows = this.db.query(`SELECT r.message_id AS id, MAX(r.state = 'done') AS done FROM msg_receipts r
        JOIN msg_messages m ON m.id = r.message_id
        WHERE r.recipient = ? AND r.state IN (${TERMINAL_RECEIPT_STATES.map(state => `'${state}'`).join(', ')})
          AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = r.message_id AND a.recipient = ?)
        GROUP BY r.message_id ORDER BY r.message_id ASC`).all(to, to) as Array<{ id: number; done: number }>;
      const insert = this.db.query(`INSERT INTO msg_message_acks(message_id, recipient, status) VALUES (?, ?, ?)
        ON CONFLICT(message_id, recipient) DO NOTHING`);
      for (const row of rows) insert.run(row.id, to, row.done ? 'done' : 'acked');
      if (rows.length > 0) this.queueBell(to, rows.at(-1)!.id);
      return rows.map(row => row.id);
    }).immediate();
    if (ids.length > 0) this.emitLedgerEvent('ack');
    return ids;
  }

  /** Count the same unacknowledged, unexpired recipient set as list(), strictly after an explicit ID. */
  unreadCountAfter(recipient: string, after: number): number {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
    validCursor(after);
    // ③ UNION 팔(direct · ALL · group)을 탄다 — 기존 OR 술어(unreadWhereOn)는 커버 색인을 못 타고 전수 행을 훑는다.
    const arms = unreadArmsOn(this.db, to, after);
    return (this.db.query(`SELECT COUNT(*) AS count FROM (${arms.sql})`).get(...arms.params) as { count: number }).count;
  }

  /**
   * MAIL-INFO-AUTO-CONSUME ③ — the backlog: unread mail to `recipient` (direct · ALL · group) that a delivery receipt would
   * consume now (a named info · report · bulletin … kind that owes no ack). Dry by default — `apply` writes the compat ack row (= consumed) for each.
   * Returns the rows (oldest first) so the caller can keep an undo file; an existing ack is never touched.
   */
  /** `only` = apply to exactly these ids (still re-checked inside the write) — the caller wrote them to its undo file first. */
  consumeBacklog(recipient: string, opts: { apply?: boolean; only?: readonly number[] } = {}): Array<{ id: number; sender: string; kind: string | null }> {
    const to = canonicalMessageAddress(recipient);
    if (to === 'ALL' || to.startsWith('group:')) throw new Error('consume-backlog needs one seat');
    if (!hasMessageAckTable(this.db)) return [];
    // The same set a delivery receipt would consume now — named information kinds only (a kindless post is conversation).
    const pred = consumedByDeliverySql({ intent: columnPresent(this.db, 'intent'), needsAck: columnPresent(this.db, 'needs_ack') });
    const read = (): Array<{ id: number; sender: string; kind: string | null }> => {
      const arms = unreadArmsOn(this.db, to);
      return this.db.query(`SELECT m.id AS id, m.sender AS sender, m.kind AS kind FROM (${arms.sql}) u JOIN msg_messages m ON m.id = u.id
        WHERE ${pred} ORDER BY m.id ASC`).all(...arms.params) as Array<{ id: number; sender: string; kind: string | null }>;
    };
    if (!opts.apply) return read();
    const rows = this.db.transaction(() => {
      const only = opts.only === undefined ? null : new Set(opts.only);
      const found = only === null ? read() : read().filter(row => only.has(row.id));
      const insert = this.db.query(`INSERT INTO msg_message_acks(message_id, recipient, status) VALUES (?, ?, 'acked') ON CONFLICT(message_id, recipient) DO NOTHING`);
      for (const row of found) insert.run(row.id, to);
      if (found.length > 0) this.queueBell(to, found.at(-1)!.id);
      return found;
    }).immediate();
    if (rows.length > 0) this.emitLedgerEvent('ack');
    return rows;
  }

  /** Undo of {@link consumeBacklog}: removes exactly these `acked` rows (a later `done` is kept). Returns how many went. */
  unconsumeBacklog(recipient: string, ids: readonly number[]): number {
    const to = canonicalMessageAddress(recipient);
    if (!hasMessageAckTable(this.db) || ids.length === 0) return 0;
    const removed = this.db.transaction(() => {
      const del = this.db.query(`DELETE FROM msg_message_acks WHERE message_id = ? AND recipient = ? AND status = 'acked'`);
      let n = 0;
      for (const id of ids) n += del.run(id, to).changes;
      return n;
    }).immediate();
    if (removed > 0) { this.queueBell(to, Math.max(...ids)); this.emitLedgerEvent('ack'); }
    return removed;
  }

  unreadRecipients(): UnreadRecipient[] {
    const hasGroups = this.hasGroupMemberships;
    const hasAcks = hasMessageAckTable(this.db);
    const hasMetadata = hasEnvelopeMetadata(this.db);
    const membershipRecipients = hasGroups ? ' UNION SELECT seat FROM msg_group_memberships' : '';
    const ackFilter = hasAcks ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id=m.id AND a.recipient=r.recipient)' : '';
    const expiryFilter = hasMetadata ? "AND (m.expires_at IS NULL OR julianday(m.expires_at)>julianday('now'))" : '';
    const groupClause = hasGroups ? ` OR EXISTS (
          SELECT 1 FROM msg_group_memberships gm WHERE gm.address = m.recipient AND gm.seat = r.recipient
            AND m.id > gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id <= gm.left_after_id)
        )` : '';
    return this.db.query(`WITH recipients(recipient) AS (
        SELECT 'OP' UNION SELECT 'MK' UNION SELECT 'TC' UNION SELECT 'UX'
        UNION SELECT recipient FROM msg_messages WHERE recipient <> 'ALL' AND recipient NOT LIKE 'group:%'
        UNION SELECT recipient FROM msg_cursors WHERE recipient <> 'ALL'
        ${membershipRecipients}
      )
      SELECT r.recipient AS recipient, COUNT(m.id) AS count
      FROM recipients r
      LEFT JOIN msg_cursors c ON c.recipient = r.recipient
      JOIN msg_messages m ON m.id > COALESCE(c.last_id, 0)
        ${expiryFilter} ${ackFilter}
        AND (m.recipient = r.recipient OR (m.recipient = 'ALL' AND m.sender <> r.recipient)${groupClause})
      GROUP BY r.recipient ORDER BY r.recipient ASC`).all() as UnreadRecipient[];
  }

  unread(): UnreadRecipient[] { return this.unreadRecipients(); }

  /** MAILBOX-HYGIENE: does a cursor row exist for this recipient? (없으면 고아 우편함) */
  hasCursor(recipient: string): boolean {
    const to = canonicalSeatId(recipient);
    return !!this.db.query('SELECT 1 FROM msg_cursors WHERE recipient = ?').get(to);
  }

  /** MAILBOX-HYGIENE: 미읽음 원시 행(만료 포함, per-message ack 제외, 직접 수신자만) — 분류 도구용. */
  listUnreadRows(): Array<{ id: number; recipient: string; sender: string; kind: string | null; expires_at: string | null; supersedes: number | null }> {
    return this.db.query(`SELECT m.id, m.recipient, m.sender, m.kind, m.expires_at, m.supersedes
      FROM msg_messages m
      LEFT JOIN msg_cursors c ON c.recipient = m.recipient
      LEFT JOIN msg_message_acks a ON a.message_id = m.id AND a.recipient = m.recipient
      WHERE m.id > COALESCE(c.last_id, 0)
        AND a.message_id IS NULL
        AND m.recipient <> 'ALL' AND m.recipient NOT LIKE 'group:%'
      ORDER BY m.id`).all() as never;
  }

  close(): void {
    this.archiveDb?.close();
    this.archiveDb = null;
    this.db.close();
  }
}

/** SEAT-MAIL-ACK-SLA sent-alert ledger — additive table, created on the first alert (old binaries never read it). */
export const MSG_SLA_ALERTS_SCHEMA = `CREATE TABLE IF NOT EXISTS msg_sla_alerts (
  message_id INTEGER NOT NULL, recipient TEXT NOT NULL, stage TEXT NOT NULL, target TEXT NOT NULL,
  alert_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (message_id, recipient, stage, target))`;

export { defaultMsgStorePath } from './msg-path.js';
export function openMsgStore(path?: string, options: { archivePath?: string } = {}): MsgStore { return new MsgStore(path, options); }
export function openMsgStoreReadOnly(path?: string, options: { archivePath?: string } = {}): MsgStore { return new MsgStore(path, { ...options, readOnly: true }); }

/** Observe one recipient without creating a store or advancing its acknowledgement. */
export function readUnreadCount(recipient: string, path: string = defaultMsgStorePath()): number | null {
  const to = canonicalMessageAddress(recipient);
  if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
  if (!existsSync(path)) return null;
  // Without a busy wait a reader fails at once while any writer commits (11-18: «database is locked» every few seconds).
  const db = openLedgerReadOnly(path, MSG_BUSY_TIMEOUT_MS);
  try { return unreadCountOn(db, to); }
  finally { db.close(); }
}

/** Observe one recipient's unread count ⊕ newest unread ID (read-only · no cursor change). null = ledger absent («모름»). */
export function readUnreadSummary(recipient: string, path: string = defaultMsgStorePath()): { count: number; maxId: number | null } | null {
  const to = canonicalMessageAddress(recipient);
  if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
  if (!existsSync(path)) return null;
  const db = openLedgerReadOnly(path, MSG_BUSY_TIMEOUT_MS);
  try { return unreadSummaryOn(db, to); }
  finally { db.close(); }
}

/** Unread mail badge for the els ls listing (OP #100208 · cell 6): count + oldest unacked waiting time. */
export interface UnreadMailBadge {
  count: number;
  /** ISO timestamp of the oldest unread message (최장 대기 anchor) — null when count = 0. */
  oldestCreatedAt: string | null;
}

/** Read-only unread badge summary for one seat (els ls 결합용) — absent ledger = null. */
export function readUnreadMailBadge(recipient: string, path: string = defaultMsgStorePath()): UnreadMailBadge | null {
  const to = canonicalMessageAddress(recipient);
  if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
  if (!existsSync(path)) return null;
  const db = openLedgerReadOnly(path, MSG_BUSY_TIMEOUT_MS);
  try {
    const { where, params } = unreadWhereOn(db, to);
    const row = db.query(`SELECT COUNT(*) AS count, MIN(m.created_at) AS oldest_created_at FROM msg_messages m WHERE ${where}`)
      .get(...params) as { count: number; oldest_created_at: string | null };
    return { count: row.count, oldestCreatedAt: row.oldest_created_at ?? null };
  } finally { db.close(); }
}

// 출처: JUD #39000 FU — els ls 경로의 우편 DB 대기 상한(잠긴 원장에 pane×5s 로 서버 스레드를 막지 않게).
export const UNREAD_BADGE_BUSY_TIMEOUT_MS = 100;

/**
 * Unread badges for several seats in ONE read-only open (JUD #39000 FU): `els ls` asks once per listing, not once
 * per pane, and waits at most UNREAD_BADGE_BUSY_TIMEOUT_MS on a locked ledger. Absent ledger, a busy/locked ledger
 * or a seat that cannot be a recipient → null for that seat; never throws.
 */
export function readUnreadMailBadges(
  recipients: Iterable<string>,
  path: string = defaultMsgStorePath(),
  busyTimeoutMs: number = UNREAD_BADGE_BUSY_TIMEOUT_MS,
): Map<string, UnreadMailBadge | null> {
  const seats = [...new Set(recipients)];
  const empty = new Map<string, UnreadMailBadge | null>(seats.map((seat) => [seat, null]));
  if (seats.length === 0 || !existsSync(path)) return empty;
  let db: Database;
  try { db = openLedgerReadOnly(path, busyTimeoutMs); } catch { return empty; }
  try {
    return readUnreadMailBadgesOn(db, seats).badges;
  } catch { return empty; /* pragma failed: badges stay null */ } finally { db.close(); }
}

/**
 * The badge read on an already open ledger connection (ELS-SERVER-MAINLOOP-STARVATION: the els server's badge worker
 * keeps one read-only connection and asks here). A seat that cannot be a recipient is skipped (null, not an error).
 * `error` = a read failed: a busy/locked ledger stops the read at once; any other SQL error (an incomplete schema, a
 * damaged page) skips that seat and is reported. Either way some seats are null for a reason that is not «no badge»,
 * so a cache must keep its last badges for this answer (JUD-B #39546 must ②).
 */
export function readUnreadMailBadgesOn(db: Database, recipients: Iterable<string>): { badges: Map<string, UnreadMailBadge | null>; error: string | null } {
  const seats = [...new Set(recipients)];
  const out = new Map<string, UnreadMailBadge | null>(seats.map((seat) => [seat, null]));
  let failure: string | null = null;
  // MAIL-INFO-AUTO-CONSUME — the els ls badge leaves out named information (info · report · bulletin … — consumed on delivery,
  // never «미확인»); requests and kindless conversation still count. One schema probe per listing (the 5 ms line · #128692).
  let pred: string;
  try { pred = `NOT ${consumedByDeliverySql({ intent: columnPresent(db, 'intent'), needsAck: columnPresent(db, 'needs_ack') })}`; }
  catch (error) { return { badges: out, error: error instanceof Error ? error.message : String(error) }; }
  for (const seat of seats) {
    let to: string;
    try { to = canonicalMessageAddress(seat); } catch { continue; /* a bad address only skips that seat */ }
    if (to === 'ALL') continue;
    try {
      const arms = unreadArmsOn(db, to);
      const row = db.query(`SELECT COUNT(*) AS count, MIN(u.created_at) AS oldest_created_at FROM (${arms.sql}) u JOIN msg_messages m ON m.id = u.id WHERE ${pred}`)
        .get(...arms.params) as { count: number; oldest_created_at: string | null };
      out.set(seat, { count: row.count, oldestCreatedAt: row.oldest_created_at ?? null });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      // A busy/locked ledger stays so for the rest of this listing — stop asking (ls stays fast).
      if (/busy|locked/i.test(failure)) return { badges: out, error: failure };
    }
  }
  return { badges: out, error: failure };
}

/** The single agent seat the unread set came from (see `UnreadSource`), or null. Read-only; absent ledger = null. */
export function readUnreadSource(recipient: string, path: string = defaultMsgStorePath()): UnreadSource | null {
  const to = canonicalMessageAddress(recipient);
  if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
  if (!existsSync(path)) return null;
  const db = openLedgerReadOnly(path, MSG_BUSY_TIMEOUT_MS);
  try { return unreadSourceOn(db, to); }
  finally { db.close(); }
}

const V2_CORE_COLUMNS = ['intent', 'refs_json', 'deadline_at', 'needs_ack', 'crown_directive', 'schema_version', 'body_ref_json', 'correlation_id', 'result_json'] as const;
const V2_ORIGIN_COLUMNS = ['origin_seat', 'origin_delegated', 'done_when', 'goal_text', 'door', 'verb'] as const;

function columnPresent(db: Database, name: string): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = ?")
    .get(name) as { count: number }).count > 0;
}

/** Each optional column is projected on its own. A missing origin column is omitted (undefined on
 *  the row) so a pre-origin ledger still derives the sender; an explicit NULL stays NULL.
 *  Missing core columns are NULL and do not hide a row that has the other v2 columns.
 *  The settled seven v2 columns are the gate inside this projection — a canonical ledger without
 *  origin_seat/origin_delegated still reads intent, refs, and body refs. */
function v2Select(db: Database, qualified: boolean): string {
  const prefix = qualified ? 'm.' : '';
  // Project each core column on its own. A partial migration must not NULL out columns that exist.
  const core = V2_CORE_COLUMNS.map(name => columnPresent(db, name) ? `${prefix}${name}` : `NULL AS ${name}`).join(', ');
  const origin = V2_ORIGIN_COLUMNS.filter(name => columnPresent(db, name)).map(name => `${prefix}${name}`);
  return origin.length === 0 ? core : `${core}, ${origin.join(', ')}`;
}
