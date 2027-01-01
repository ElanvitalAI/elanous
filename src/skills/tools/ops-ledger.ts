import { isProxySeat } from '../../msg/proxy-lane.js';
import { routeAtEntrance } from '../../kit/mail-route/entrance.js';
import { postUpwardStatus, readUpwardMailPolicy } from '../../kit/mail-route/upward-mail.js';
import { handAskReference } from '../../kit/mail-route/hand-dedupe.js';
import tracks from '../../../scripts/coord-tracks.json';
import type { AcpAudience } from '../../acp/transport/types.js';
import { resolveAttachmentPath } from '../../boot/attachment-store.js';
import { handedOn, keptShelf } from '../../boot/attachment-keep.js';
import { sessionRoot } from '../../session/index.js';
import { createHash, randomUUID } from 'node:crypto';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { parseApplyField, recordAnnounceApply } from '../../msg/announce.js';
// ── Ops-ledger native tools — 우편(msg) · 판(release checklist) ──
//
// OP TUI turns previously drove `elanous msg list/post/ack` and
// `elanous release checklist list/move/set/add` through RunShell:
// 1.3–2s of CLI startup per call, 30+ spawns per turn, and the CLI's
// human-oriented stdout amplifying TUI screen defects. These
// tools reuse the SAME durable services in-process —
//
//   • msg tools → src/msg/msg-store.ts (the SQLite ledger `elanous msg`
//     reads/writes; same acknowledgement cursors, same ALL-broadcast rule)
//   • checklist tools → src/release-loop/checklist.ts + feature-store.ts
//     (the same per-version ledger, claim history, seat/OP move rules)
//
// MsgAsk joins this family through msg-ask.ts; the other dispatchers live here.
// The permission and audit contract is preserved 1:1:
//   • writes record the actor from ELANOUS_TRACK (seat identity),
//   • ChecklistMove keeps the CLI routing — anonymous (no ELANOUS_TRACK)
//     moves unchecked, a non-OP seat goes through seatMove (own cell ·
//     next version · capacity), only OP moves unrestricted,
//   • checklist writes pass the same HQ lease fence as the CLI
//     (`hqFenceDecision('ledger-cli', …)` — identical observation,
//     minus the CLI-only process.exitCode side effect),
//   • results are structured data, mirroring the CLI `--json` shapes.
//
// Budget: every call stays a local ledger read/write — no process
// spawn, no network, no running-runs sweep — so a call completes well
// under 300ms and a TUI OP turn needs zero RunShell round-trips.
//
// Output cap: a version's claim history is the bulk of the CLI `--json`
// (0.2.29: 1006 entries ≈ 630KB of ≈ 920KB). ChecklistList therefore omits
// it unless `historyLimit` asks for the newest N entries, and writes return
// only the touched cell ⊕ the summary — never the whole snapshot.
//
// Filled arguments: some models fill EVERY schema property (live 10-14,
// gpt-6-sol on ChecklistSet: disposition block · kind postpub · priority P2
// · ceoDate "" — the cell was clobbered). So the write schemas stay narrow
// (ChecklistSet = status/evidence/refs · ChecklistAdd = id/title/owner/…),
// metadata goes through ChecklistEdit one named field per call, and filled
// "" / null / [] / 0 read as absent.
//
// Observation: runtimes go through `observeLedgerCall`, which writes one
// `ops-ledger` `call` line per call (tool · ms · ok · actor · ids — never
// message bodies or evidence text), the native-call timing and audit line.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ackDigestInputs, recordAckDigest, type AckDigestInput, type AckDigestPorts } from '../../msg/msg-ack-digest.js';
import { canonicalMessageAddress, canonicalSeatId, defaultMsgStorePath, openMsgStore, openMsgStoreReadOnly, validateMessageEnvelope, type ConsumedDoorPost, type Message, type MessagePostResult, type MsgStore } from '../../msg/msg-store.js';
import { armMessageFollowUp } from '../../msg/msg-follow-up.js';
import { parseWatch, suggestWatch, withWatchFooter } from '../../commitment/condition-watch.js';
import { formatWaitCondition } from '../../msg/self-timer-watch.js';
import { divertedRootForStore, gatePost, storeGateDeps } from '../../msg/post-gate.js';
import { MSG_POST_KINDS } from '../../msg/post-discipline.js';
import { loadFederationLadder } from '../../msg/hand-raise-ladder.js';
import { senderAboveOnLadder } from '../../tui/seat-mail-turn-policy.js';
import {
  addItem,
  listChecklist,
  ownerMatches,
  parityGap,
  parseOwner,
  setItem,
  summarizeChecklist,
  type Checklist,
  type ChecklistItem,
  type ChecklistStatus,
  type ChecklistSummary,
  type ChecklistDispatchKind,
  requireChecklistContract,
} from '../../release-loop/checklist.js';
import { proofWaitCount, summarizeProven } from '../../release-loop/checklist-proof-wait.js';
import * as checklistFeatures from '../../release-loop/feature-store.js';
import { seatMove, type PlacementPriority } from '../../release-loop/placement.js';
import { listSchedules } from '../../release-loop/release-schedule.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../../instance/resolve.js';
import { getElanousConfigDirOverride } from '../../elanous-config-dir.js';
import { getUserConfig, userConfigPath } from '../../user-config.js';
import { hqFenceDecision, type HqDeps } from '../../hq/hq.js';
import { fileLeaseStore } from '../../hq/lease.js';
import { isIsolatedLedgerWriteRoot } from '../../hq/ledger-write-target.js';
import { debug, redactSecretText } from '../../debug/log.js';
import { boardVersion } from '../../release-loop/board-version.js';
import { isOpFaceSeat } from '../../seat/director-seat.js';

// ── shared helpers ──────────────────────────────────────────────────────────

/** Same release-version shape as `src/cli/release-cli.ts` (SEMVER). */
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/;

function requiredString(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error(`'${name}' must be a nonempty string`);
  return raw;
}

/** Optional string that tolerates «filled» absence. Models that fill every
 *  schema property send "" (or null) for fields they do not mean to set —
 *  live 10-14 gpt-6-sol: `owner: ""`, `ceoDate: ""`. Those read as absent. */
function filledString(raw: unknown, name: string): string | undefined {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) return undefined;
  return requiredString(raw, name);
}

/** Optional string array; a filled `[]` reads as absent (never «clear»). */
function filledArray(raw: unknown, name: string): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const values = stringArray(raw, name);
  return values.length ? values : undefined;
}

function stringArray(raw: unknown, name: string): string[] {
  if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== 'string')) {
    throw new Error(`'${name}' must be an array of strings`);
  }
  return raw;
}

function integerArg(raw: unknown, name: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    throw new Error(`'${name}' must be an integer between ${min} and ${max}`);
  }
  return raw;
}

/** Codename table from the active instance config — same source as the CLI. */
function checklistCodenames(): Record<string, string> {
  const path = getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath();
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { release?: { codenames?: Record<string, string> } };
  return raw.release?.codenames ?? {};
}

/** Resolve a version or codename alias — mirrors the CLI `checklistVersion`
 *  (default: package.json dev version with the -dev.N suffix stripped). */
function resolveChecklistVersion(input: string | undefined): string {
  const v = input ?? boardVersion();
  const resolved = RELEASE_VERSION.test(v)
    ? v
    : Object.entries(checklistCodenames()).find(([, name]) => name === v)?.[0] ?? v;
  if (!RELEASE_VERSION.test(resolved)) {
    throw new Error(`체크리스트 판 또는 별칭이 아니다: ${v} (x.y.z 또는 config release.codenames 별칭)`);
  }
  return resolved;
}

/** Seat identity recorded on ledger writes — same source as the CLI. */
function ledgerActor(): string {
  return process.env.ELANOUS_TRACK || 'cli';
}

/** Lease-store wiring for an explicitly overridden instance — mirrors the
 *  CLI `ledgerFenceDeps()` (no injected store, arbiter opt-out respected). */
function ledgerFenceDeps(): HqDeps {
  if (getElanousConfigDirOverride() && !getUserConfig().hq?.arbiter) {
    const root = effectiveInstanceRoot();
    return {
      store: fileLeaseStore(join(root, 'hq', 'lease.json')),
      seenPath: join(root, 'hq', 'seen-generation'),
      localPath: join(root, 'hq', 'local.json'),
    };
  }
  return {};
}

/** The HQ lease fence the CLI applies to `release checklist` writes.
 *  `hqFenceDecision` records the same observation (and retires the
 *  heartbeat cache) as `hqCliWriteAllowed`; the tool returns a structured
 *  refusal instead of the CLI's process.exitCode side effect.
 *  Returns null when the write may proceed. */
function ledgerWriteDenial(command: string, ledgerRoot: string): string | null {
  if (isIsolatedLedgerWriteRoot(ledgerRoot)) {
    try { debug.log('hq.fence', 'skipped-isolated', { root: ledgerRoot, command }); } catch { /* observation is fail-soft */ }
    return null;
  }
  const decision = hqFenceDecision('ledger-cli', ledgerFenceDeps());
  if (decision.run || decision.reason === 'no-lease') return null;
  return `원장 쓰기 거부 — 본부는 ${decision.holder ?? 'unknown'} gen ${decision.generation ?? 'unknown'} (${decision.reason}); 쓰기는 본부 자리로 보내라`;
}

/** Wrap one native ledger call with its timing/audit observation:
 *  `debug.log('ops-ledger', 'call', { tool, ms, ok, actor, … })`. `pick`
 *  chooses identifying fields from the args/result — ids only, no bodies. */
export async function observeLedgerCall<T extends Record<string, unknown>>(
  tool: string,
  args: Record<string, unknown>,
  run: () => Promise<T>,
  pick: (args: Record<string, unknown>, result?: T) => Record<string, unknown> = () => ({}),
): Promise<T> {
  const startedAt = performance.now();
  const actor = process.env.ELANOUS_TRACK || 'cli';
  try {
    const result = await run();
    try {
      debug.log('ops-ledger', 'call', {
        tool, ms: Math.round(performance.now() - startedAt), ok: result.ok !== false, actor,
        ...pick(args, result),
        ...(typeof result.error === 'string' ? { error: result.error } : {}),
      });
    } catch { /* observation is fail-soft */ }
    return result;
  } catch (error) {
    try {
      debug.log('ops-ledger', 'call', {
        tool, ms: Math.round(performance.now() - startedAt), ok: false, actor,
        ...pick(args), error: error instanceof Error ? error.message : String(error),
      });
    } catch { /* observation is fail-soft */ }
    throw error;
  }
}

export interface MsgLedgerDeps {
  /** Message-ledger opener; overridden by tests with a temp path. */
  openStore?: () => MsgStore;
  /** MAIL-ANTI-FLOOD F·G side ledgers (default: next to the mail ledger). */
  divertedRoot?: string;
  followUp?: typeof armMessageFollowUp;
  /** MSG-FILTERS-RELAX bulk-ack digest saver (default: the `eln memory add` store). */
  saveAckDigest?: AckDigestPorts['save'];
  now?: () => Date;
  /** QUESTION-TO-POLICY-GATE seams (default: the shipped question-routing.yaml live · off under bun test unless injected). */
  questionPolicy?: import('../../kit/mail-route/question-policy.js').QuestionPolicyLoad | null;
  questionLedgerDir?: string | null;
}

export interface ChecklistLedgerDeps {
  /** HQ fence override for tests — returns the denial message or null. */
  fence?: (command: string, ledgerRoot: string) => string | null;
}

// ── MsgList ─────────────────────────────────────────────────────────────────

export function buildMsgListTool(): LLMToolSpec {
  return {
    name: 'MsgList',
    description:
      'List durable seat-addressed messages for one recipient WITHOUT acknowledging them — the same SQLite ledger as `elanous msg list`, in-process (no CLI startup). ' +
      'Reading never advances the acknowledgement cursor; pass an explicit `after` to page beyond it. `ALL` recipients also see broadcast messages. ' +
      'ONE CALL RETURNS AT MOST `limit` MESSAGES (coordinator seats: 10) — it is a page, not the whole inbox. The result carries `total` (messages in this view, ' +
      'by default «unacked in inbox»), `hasMore` and `nextCursor`: returned < total means more remain — call again with `cursor: nextCursor` (a history view read with `after`: `after: nextCursor`) to read the next page. ' +
      'The TUI footer «📩 N held in TUI queue» counts a different thing (mail waiting inside this TUI until the current work finishes) — never compare it with `total`. ' +
      'Pair with MsgPost to reply and MsgAck to advance the cursor.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient seat: OP · MK · TC · UX · ALL or another canonical seat id.' },
        after: { type: 'integer', description: 'Exclusive message ID to page beyond; leave out (or 0) to start at the recipient’s acknowledged cursor.' },
        cursor: { type: 'integer', description: 'Continue the SAME view from a previous result’s `nextCursor` (keeps the unacked-only filter, unlike `after`).' },
        includeAcknowledged: { type: 'boolean', description: 'true = start from the first message, including ones already acknowledged.' },
        limit: { type: 'integer', description: 'Maximum messages to return, 1–1000 (default 100).' },
      },
      required: ['to'],
      additionalProperties: false,
    },
  };
}

export interface MsgListResult extends Record<string, unknown> {
  output: string;
  ok: true;
  recipient: string;
  after: number;
  count: number;
  /** Messages in this view from `after` on (lower bound when `totalCapped`) — `count < total` means more remain. */
  total: number;
  totalCapped: boolean;
  hasMore: boolean;
  /** Pass as `cursor` to read the next page of the same view (as `after` for a history view read with `after`); null when nothing remains. */
  nextCursor: number | null;
  messages: Message[];
}

/** Upper bound of one counting scan; a view this large reports `totalCapped`. */
const MSG_LIST_COUNT_SCAN = 1000;

export async function dispatchMsgList(rawArgs: Record<string, unknown>, deps: MsgLedgerDeps = {}): Promise<MsgListResult> {
  // MSG-FILTERS-RELAX: any seat's mailbox (sub-seat · pane · session included) can be read — reading never acks.
  const to = canonicalMessageAddress(requiredString(rawArgs.to, 'to'));
  const limit = rawArgs.limit === undefined || rawArgs.limit === null || rawArgs.limit === 0 ? 100 : integerArg(rawArgs.limit, 'limit', 1, 1000);
  // A filled `after: 0` means «not set» (the model fills every property);
  // reading acknowledged history is the explicit includeAcknowledged flag.
  const after = rawArgs.after === undefined || rawArgs.after === null || rawArgs.after === 0
    ? undefined
    : integerArg(rawArgs.after, 'after', 1, Number.MAX_SAFE_INTEGER);
  // `cursor` continues the same view (a page boundary); unlike `after` it never switches to the history view.
  const cursor = rawArgs.cursor === undefined || rawArgs.cursor === null || rawArgs.cursor === 0
    ? undefined
    : integerArg(rawArgs.cursor, 'cursor', 1, Number.MAX_SAFE_INTEGER);
  const store = deps.openStore?.() ?? openMsgStore();
  try {
    const includeAcked = rawArgs.includeAcknowledged === true || after !== undefined;
    const start = cursor ?? after ?? (rawArgs.includeAcknowledged === true ? 0 : store.getCursor(to));
    // includeAcknowledged or an explicit `after` reads history: per-message acks — now also written by MsgAck's «seen» (§4c) —
    // must not hide it. The default (from the cursor) still shows only what is not acknowledged.
    // OP 11-26: a 10-message page was read as «the whole inbox» — one scan counts the view so the page says what remains.
    const view = store.list(to, start, Math.max(limit, MSG_LIST_COUNT_SCAN), { includeAcked });
    const messages = view.slice(0, limit);
    const total = view.length;
    const totalCapped = total >= MSG_LIST_COUNT_SCAN && limit < total;
    const hasMore = total > messages.length;
    const nextCursor = hasMore ? messages[messages.length - 1]!.id : null;
    const noun = includeAcked ? 'message(s)' : 'unacked in inbox';
    const more = hasMore ? ` — ${totalCapped ? `${MSG_LIST_COUNT_SCAN}+` : total - messages.length} more remain: call again with ${after !== undefined && cursor === undefined ? 'after' : 'cursor'}=${nextCursor}` : ' — that is all';
    return {
      output: `MsgList ${to}: ${messages.length} of ${totalCapped ? `${MSG_LIST_COUNT_SCAN}+` : total} ${noun} after #${start}${more}`,
      ok: true,
      recipient: to,
      after: start,
      count: messages.length,
      total,
      totalCapped,
      hasMore,
      nextCursor,
      messages,
    };
  } finally {
    store.close();
  }
}

// ── MsgPost ─────────────────────────────────────────────────────────────────

// ACP authenticates a single owner class. Never take a sender, thread or path from a client.
const webSender = 'HUMAN-WEB';
export const webSeats = tracks.tracks.filter(t => 'title' in t).map(t => ({ id: t.id, title: t.title }));
export function requireWebRecipient(audience: AcpAudience | undefined, recipient: unknown): string {
  if (audience !== 'operator' || typeof recipient !== 'string' || !webSeats.some(s => s.id === recipient)) {
    debug.log('webchat.mail', 'refused', { audience: audience ?? 'unknown', reason: audience === 'operator' ? 'recipient' : 'operator' });
    throw new Error(audience === 'operator' ? 'invalid recipient' : 'verified operator required');
  }
  return recipient;
}

export async function webMail(audience: AcpAudience | undefined, sessionId: string,
  request: Record<string, unknown>, deps: MsgLedgerDeps = {}) {
  const items: Array<{ id: number; from: string; to: string; body: string }> = [];
  const thread = 'web-' + createHash('sha256').update(sessionId).digest('hex');
  if (Object.hasOwn(request, 'recipientId')) {
    const to = requireWebRecipient(audience, request.recipientId);
    const attachments = request.attachmentIds ?? [];
    if (!Array.isArray(attachments)) throw new Error('invalid attachments');
    const paths = attachments.map(id => {
      const path = typeof id === 'string' && resolveAttachmentPath(id);
      if (!path) throw new Error('unknown attachment');
      handedOn(keptShelf(sessionRoot()), id as string); // the letter names it, and may be read later
      return '[attached] ' + path;
    });
    const body = [requiredString(request.body, 'body'), ...paths].join('\n');
    const result = await postLedgerMessage({ from: webSender, to, body, noReplyTo: true }, deps, thread);
    if (!result.message?.id) throw new Error('mail not delivered');
    debug.log('webchat.mail', 'posted', { id: result.message.id, to });
    const { id, from, body: storedBody } = result.message;
    return { seats: webSeats, items: [{ id, from, to: result.message.to, body: storedBody }], id };
  }
  if (audience !== 'operator') return { seats: [], items };
  if (!deps.openStore && !existsSync(defaultMsgStorePath())) return { seats: webSeats, items };
  const store = deps.openStore?.() ?? openMsgStoreReadOnly();
  try {
    // Start with the indexed sender, then follow reply_to. Never scan unrelated bodies.
    const rows = store.db.query(`WITH roots AS (
        SELECT id, sender, recipient, body FROM msg_messages
        WHERE sender = ? AND correlation_id = ? AND reply_to IS NULL
      )
      SELECT id, sender AS "from", recipient AS "to", body FROM roots
      UNION ALL
      SELECT m.id, m.sender, m.recipient, m.body FROM roots r JOIN msg_messages m ON m.reply_to = r.id
        AND m.recipient = r.sender AND m.sender = r.recipient
      ORDER BY id DESC LIMIT ?`).all(webSender, thread, MSG_LIST_COUNT_SCAN) as typeof items;
    items.push(...rows.reverse());
    return { seats: webSeats, items };
  } finally { store.close(); }
}

export function buildMsgPostTool(): LLMToolSpec {
  return {
    name: 'MsgPost',
    description:
      'Post a durable seat-addressed message — the same SQLite ledger as `elanous msg post`, in-process (no CLI startup). ' +
      'The recipient sees it on their next MsgList/watch. ALL may receive but never send; `kind` tags the message; `replyTo` points a reply at a question message ID — '
      + 'when omitted it is set to the recipient\'s newest unanswered question/decision to you (noReplyTo: true opts out).',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Sender seat (ALL cannot send).' },
        to: { type: 'string', description: 'Recipient seat: OP · MK · TC · UX · ALL or another canonical seat id.' },
        body: { type: 'string', description: 'Message body (nonempty).' },
        kind: { type: 'string', enum: [...MSG_POST_KINDS], description: 'What this mail is (MAIL-ANTI-FLOOD E · closed set). Omitted → tagged from replyTo/refs/sender role: info unless the structure says otherwise.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Structured references, including act:<door> for an order to a coordinator.' },
        needsReply: { type: 'boolean', description: 'true only when you wait for an answer (default true for question · decision). false → the receiver reads it in its digest, no turn.' },
        replyTo: { type: 'integer', description: 'Question message ID this reply points at (default: the recipient\'s newest unanswered question/decision to you).' },
        noReplyTo: { type: 'boolean', description: 'Do not thread this post onto the recipient\'s unanswered question.' },
        intent: { type: 'string', enum: ['request', 'decision', 'info', 'alert'], description: 'Request and decision messages automatically receive a 30-minute follow-up.' },
        waitForPr: { type: 'integer', description: 'Optional PR number to watch for merge instead of waiting for a reply.' },
        watch: { type: 'string', description: 'The OUTCOME you await instead of a reply: pr-merged:<N> · pregate-receipt:<PR>[@head] · cell-status:<id>=green|owner=<seat> · seat-idle:<seat> · file-exists:<path> · mail-from:<seat>. The commitment closes itself with evidence when it holds; the recipient is told no reply is needed.' },
        doneWhen: { type: 'string', description: 'Optional completion condition for the request.' },
        apply: { type: 'string', description: 'Reply to a federation announce (with replyTo): one «적용:» line — what this seat will do differently.' },
      },
      required: ['from', 'to', 'body'],
      additionalProperties: false,
    },
  };
}

export interface MsgPostResult extends Record<string, unknown> {
  output: string;
  ok: true;
  /** The stored row — absent when MAIL-ANTI-FLOOD diverted the post (self-wake · coach-note · folded). */
  message?: Message;
  consumed?: ConsumedDoorPost;
  /** QUESTION-GATE-NO-DROP — the post was a question the policy answered: STORED in the COS batch (`into`), the answer attached. */
  policyBatched?: { rule: string; door: string; owner: string; into: string; receipt?: string };
  diverted?: 'self-wake' | 'coach-note' | 'folded' | 'retro-turn' | 'proxy-digest';
  followUp?: { commitmentId: string; wakerId: string; condition: string; merged: boolean; watch?: boolean } | { error: string };
  /** COND-WATCH — a watch the structured fields suggest when none was given (the reply-wait stays armed). */
  suggestedWatch?: string;
}

/** E auto-tag input — the sender sits above the recipient on the federation ladder (unknown ladder → omitted). */
function senderAboveOf(from: string, to: string): { senderAbove?: boolean } {
  try { const above = senderAboveOnLadder(loadFederationLadder(), from, to); return above === undefined ? {} : { senderAbove: above }; }
  catch { return {}; }
}

export async function dispatchMsgPost(rawArgs: Record<string, unknown>, deps: MsgLedgerDeps = {}): Promise<MsgPostResult> {
  return postLedgerMessage(rawArgs, deps);
}

async function postLedgerMessage(rawArgs: Record<string, unknown>, deps: MsgLedgerDeps, webThread?: string): Promise<MsgPostResult> {
  const apply = parseApplyField(rawArgs.apply);
  const refs = filledArray(rawArgs.refs, 'refs');
  if (apply !== null && (rawArgs.replyTo === undefined || rawArgs.replyTo === null || rawArgs.replyTo === 0)) throw new Error("'apply' needs 'replyTo' (the announce message ID)");
  const envelope = validateMessageEnvelope({
    ...(webThread ? { correlationId: webThread } : {}),
    from: requiredString(rawArgs.from, 'from'),
    to: requiredString(rawArgs.to, 'to'),
    body: redactSecretText(requiredString(rawArgs.body, 'body')),
    ...(refs === undefined ? {} : { refs }),
    ...(filledString(rawArgs.kind, 'kind') === undefined ? {} : { kind: requiredString(rawArgs.kind, 'kind') }),
    ...(rawArgs.replyTo === undefined || rawArgs.replyTo === null || rawArgs.replyTo === 0
      ? {} : { replyTo: integerArg(rawArgs.replyTo, 'replyTo', 1, Number.MAX_SAFE_INTEGER) }),
    ...(filledString(rawArgs.intent, 'intent') === undefined ? {} : { intent: requiredString(rawArgs.intent, 'intent') }),
    ...(filledString(rawArgs.doneWhen, 'doneWhen') === undefined ? {} : { doneWhen: redactSecretText(requiredString(rawArgs.doneWhen, 'doneWhen')) }),
  });
  const waitForPr = rawArgs.waitForPr === undefined || rawArgs.waitForPr === null || rawArgs.waitForPr === 0
    ? undefined : integerArg(rawArgs.waitForPr, 'waitForPr', 1, Number.MAX_SAFE_INTEGER);
  if (waitForPr !== undefined && envelope.intent !== 'request' && envelope.intent !== 'decision') throw new Error('waitForPr requires request or decision intent');
  // COND-WATCH — parse before storing: a bad condition never leaves a stored message behind.
  const watchRaw = filledString(rawArgs.watch, 'watch');
  const watch = watchRaw === undefined ? undefined : parseWatch(watchRaw);
  // OP-CLOSE-ON-OUTCOME (대표 11-26) — an OP delegation names its outcome (done-when) so the commitment closes on facts, not a reply.
  // #40202 must-fix: waitForPr alone is not the outcome either — it arms a reply-wait, never records doneWhen. Express it as
  // watch: 'pr-merged:<n>' (or a cell/receipt probe) like any other OP request, or the post is refused before storing.
  if (envelope.from.toUpperCase() === 'OP' && envelope.intent === 'request' && watch === undefined)
    throw new Error("OP request needs 'watch' (the done-when outcome: cell-status:<id>=<status> · pr-merged:<n> · pregate-receipt:<n> · seat-idle:<SEAT> · file-exists:<path>) — a sent request or a reply is not the outcome");
  if (watch !== undefined) envelope.body = withWatchFooter(envelope.body, watch);
  // DORMANT-ADDRESS REROUTE — an address with no live tab (RES · REL · REVIEW-2 · JUD-2 · ORCHESTRATOR) → its live reader.
  // KIT mail-route entrance — ✋ hand routing by root, then dormant reroute with the live probe (LA-R2 · #191271).
  // #38516 r2 MF3: recovery names THIS attempt's commit by its token — never an older identical row.
  const attemptToken = randomUUID();
  const store = deps.openStore?.() ?? openMsgStore();
  // KIT mail-route entrance — ✋ owner route · upward-mail rule (graphs/policies/upward-mail.yaml) · dormant reroute.
  let moves: Awaited<ReturnType<typeof routeAtEntrance>>;
  try { moves = await routeAtEntrance(envelope, { ...(deps.questionPolicy !== undefined ? { questionPolicy: deps.questionPolicy } : {}), ...(deps.questionLedgerDir !== undefined ? { questionLedgerDir: deps.questionLedgerDir } : {}) }); }
  catch (error) { try { store.close(); } catch { /* report the routing error */ } throw error; }
  for (const move of moves) {
    try { debug.log(move.kind === 'hand-route' ? 'msg.hand-route' : move.kind === 'dormant-reroute' ? 'msg.dormant-reroute' : 'msg.upward', 'rerouted', { from: envelope.from, to: move.to, into: move.into, kind: move.kind, ...(move.digest === undefined ? {} : { digest: move.digest }), ...(move.root ? { root: move.root } : {}) }); } catch { /* fail-open */ }
  }
  // QUESTION-GATE-NO-DROP — a question the policy answered is NOT dropped: the entrance re-addressed it to the COS
  // doorkeeper's batch with the answer appended; it is stored below like any post and the result carries the answer.
  const batchMove = moves.find((m) => m.kind === 'policy-batch');
  const policyBatched = batchMove ? { rule: batchMove.rule ?? '', door: batchMove.door ?? '', owner: batchMove.owner ?? '', into: batchMove.into, ...(batchMove.receipt ? { receipt: batchMove.receipt } : {}) } : null;
  // UPWARD-MAIL ② — a sub-coordinator's status to the HQ is one bus status line in its own space (a refusal mails it as addressed).
  const busMove = moves.find((m) => m.kind === 'upward-bus');
  const upwardPolicy = busMove ? readUpwardMailPolicy() : null;
  if (busMove?.busSpace && upwardPolicy) {
    try {
      const id = postUpwardStatus(dirname(dirname(store.storePath)), upwardPolicy, envelope, busMove.busSpace);
      try { store.close(); } catch { /* the bus line is written */ }
      return { output: `MsgPost ${envelope.from} → bus status ${id} in space ${busMove.busSpace} (not mailed to ${envelope.to}) · ${busMove.note}`, ok: true };
    } catch (error) { try { debug.log('msg.upward', 'bus-refused', { from: envelope.from, error: String(error).slice(0, 200) }, { level: 'warn' }); } catch { /* fail-open */ } }
  }
  let posted: Message;
  let applyNote = '';
  try {
    // MSG-WAIT-CONTRACT ① — thread onto the recipient's newest unanswered question/decision (or a mail it waits on).
    const contract = require('../../msg/msg-wait-contract.js') as typeof import('../../msg/msg-wait-contract.js');
    const threaded = contract.withAutoReplyTo(store, envelope, {
      optOut: rawArgs.noReplyTo === true || envelope.to === 'TA',
      waitedOn: (seat) => contract.wakerWaitedOn((s) => (require('../../msg/self-timer-watch.js') as typeof import('../../msg/self-timer-watch.js')).listWakers(s))(seat),
    });
    // MAIL-ANTI-FLOOD E·F·G — tag kind ⊕ needsReply from structure, divert self-mail / coach injections, fold into a
    // saturated receiver's digest. A diverted post writes no row.
    const needsReply = typeof rawArgs.needsReply === 'boolean' ? rawArgs.needsReply : undefined;
    // CLAUDE-OP-PROXY-LANE — the MsgPost tool runs inside an eln seat, never in the proxy's process: a proxy sender
    // claimed here is not the proxy (proxyVerified false → coach note, no lane).
    const gate = gatePost({ envelope: threaded, entrance: 'tool', ...(needsReply === undefined ? {} : { needsReply }), ...senderAboveOf(threaded.from, threaded.to),
      ...(isProxySeat(threaded.from) ? { proxyVerified: false } : {}) },
      storeGateDeps(store, deps.divertedRoot ?? divertedRootForStore(store.storePath)));
    if (gate.action === 'context') return { ok: true, output: `MsgPost context saved on bus ${gate.receipt.id} in ${gate.receipt.space} for ${threaded.to}` };
    if (gate.action === 'refuse') throw new Error(gate.error);
    if (gate.action === 'divert') return { output: `MsgPost ${threaded.from} → ${threaded.to} · ${gate.line}`, ok: true, diverted: gate.ledger };
    threaded.kind = gate.envelope.kind;
    envelope.kind = gate.envelope.kind;
    if (gate.envelope.needsAck !== undefined) threaded.needsAck = gate.envelope.needsAck;
    if (gate.envelope.refs !== undefined) threaded.refs = gate.envelope.refs;
    // PRESCRIPTION-TO-OWNER-KPI ②: the gate's reply duty may set the intent ⊕ a default deadline
    if (gate.envelope.intent !== undefined) threaded.intent = gate.envelope.intent;
    if (gate.envelope.deadlineAt !== undefined) threaded.deadlineAt = gate.envelope.deadlineAt;
    // ELN-MSG-POST-IDEMPOTENT: the sender idempotency key — a retried identical post returns the stored message.
    let outcome: MessagePostResult;
    // Native deduplication ignores correlationId and could return another conversation's root.
    try { outcome = store.post(threaded, { dedupe: !webThread, attemptToken, outcome: true }); gate.laneCommit?.(); }
    catch (error) {
      // Ambiguous write (lock/I-O around COMMIT): read by the key before calling it a failure. A validation refusal
      // stored nothing — rethrow it unread.
      if (!/database is locked|SQLITE_BUSY|SQLITE_IOERR|disk I\/O|database is busy/i.test(error instanceof Error ? error.message : String(error))) { gate.laneCancel?.(); throw error; }
      const landed = (() => { try { return store.findPostByAttempt(attemptToken, { outcome: true }); } catch { return null; } })();
      if (landed === null) { gate.laneCancel?.(); throw error; }
      gate.laneCommit?.();
      outcome = landed;
    }
    if ('consumed' in outcome) return { ok: true, consumed: outcome, output: `MsgPost ${outcome.from} → ${outcome.to} · ${outcome.consumed}` };
    posted = outcome;
    // HAND-RAISE-DOMAIN-ROUTING — the same ✋ ask inside the window: the model reads the first row's answer (or «still open»).
    if (posted.handAskRepeat) applyNote += ` · ${handAskReference(store, posted).line}`;
    // ANNOUNCE-UPTAKE — the reply's apply field is the seat's «applied» event (fail-open: the reply is stored).
    if (apply !== null && posted.replyTo !== undefined) {
      try { if (recordAnnounceApply(store.db, { seat: posted.from, messageId: posted.replyTo, line: apply, viaMessageId: posted.id }) === null) applyNote = ` · apply ignored: #${posted.replyTo} is not an announce`; }
      catch (error) { applyNote = ` · apply not recorded: ${error instanceof Error ? error.message : String(error)}`; }
    }
  } finally {
    try { store.close(); } catch { /* the write already committed or already failed; closing never changes that */ }
  }
  let followUp: MsgPostResult['followUp'];
  if (posted.id !== 0 && (watch !== undefined || envelope.intent === 'request' || envelope.intent === 'decision')) {
    try { followUp = await (deps.followUp ?? armMessageFollowUp)(posted, waitForPr, undefined, watch === undefined ? undefined : formatWaitCondition(watch)); }
    catch (error) { followUp = { error: error instanceof Error ? error.message : String(error) }; }
  }
  const suggestedWatch = watch === undefined ? suggestWatch({ kind: envelope.kind, waitForPr, refs: envelope.refs }) ?? undefined : undefined;
  return {
    output: `${moves.map((move) => `${move.note} · `).join('')}${posted.digested !== undefined && posted.id === 0 ? `MsgPost ${posted.from} → OP · parked for the 30-min digest (item ${posted.digested})` : `MsgPost #${posted.id} ${posted.from} → ${posted.to}`}${posted.deduped ? ' · deduped: already stored, no new row' : ''}${followUp ? 'error' in followUp ? ' · follow-up failed; retry or schedule manually' : ` · ${followUp.watch ? 'watch' : 'follow-up'} ${followUp.condition}` : ''}${suggestedWatch ? ` · suggest watch ${suggestedWatch} (outcome instead of a reply)` : ''}${applyNote}`,
    ok: true,
    message: posted,
    ...(policyBatched ? { policyBatched } : {}),
    ...(followUp ? { followUp } : {}),
    ...(suggestedWatch ? { suggestedWatch } : {}),
  };
}

// ── MsgAck ──────────────────────────────────────────────────────────────────

export function buildMsgAckTool(): LLMToolSpec {
  return {
    name: 'MsgAck',
    description:
      'Acknowledge durable messages for one recipient — the same SQLite ledger as `elanous msg ack`, in-process. ' +
      'One call clears a batch: `ids` acks exactly those messages (per id, no cursor move), `id` acks every message through that ID ' +
      '(the cursor advances), `receipted: true` acks every message that already has an accepted/rejected/done/expired receipt. ' +
      'Give any combination; at least one.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient seat whose mail is acknowledged.' },
        ids: { type: 'array', items: { type: 'integer' }, description: 'Acknowledge exactly these message IDs (per id).' },
        id: { type: 'integer', description: 'Acknowledge every message through this ID (cursor).' },
        receipted: { type: 'boolean', description: 'true = also acknowledge every message that already has a terminal receipt.' },
        apply: { type: 'string', description: 'With `ids` naming a federation announce: one «적용:» line — what this seat will do differently. A bare ack is not uptake.' },
      },
      required: ['to'],
      additionalProperties: false,
    },
  };
}

export interface MsgAckResult extends Record<string, unknown> {
  output: string;
  ok: true;
  recipient: string;
  cursor: number;
  /** MSG-FILTERS-RELAX: ids acked one by one (`ids` · `receipted`). */
  acked: number[];
  /** `ids` entries that are not this recipient's mail — reported, never a failed call. */
  missing: number[];
  /** Bulk-ack digest (2+ mails): summary ⊕ meaningful lines ⊕ the memory entry name when one was saved. */
  digest?: { summary: string; lines: string[]; memory?: string };
}

export async function dispatchMsgAck(rawArgs: Record<string, unknown>, deps: MsgLedgerDeps = {}): Promise<MsgAckResult> {
  const to = canonicalMessageAddress(requiredString(rawArgs.to, 'to'));
  // MSG-FILTERS-RELAX: a batch in one call — ids (per id) · id (through) · receipted (terminal receipts).
  const ids = rawArgs.ids === undefined || rawArgs.ids === null ? []
    : (Array.isArray(rawArgs.ids) ? rawArgs.ids : [rawArgs.ids]).map(value => Number(value));
  if (ids.some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error("'ids' must be positive message IDs");
  const through = rawArgs.id === undefined || rawArgs.id === null ? undefined : integerArg(rawArgs.id, 'id', 0, Number.MAX_SAFE_INTEGER);
  const receipted = rawArgs.receipted === true;
  if (ids.length === 0 && through === undefined && !receipted) throw new Error("MsgAck needs 'ids', 'id' or 'receipted: true'");
  const apply = parseApplyField(rawArgs.apply);
  if (apply !== null && ids.length === 0) throw new Error("'apply' needs 'ids' naming the announce message");
  const store = deps.openStore?.() ?? openMsgStore();
  let digestInputs: AckDigestInput[] = [];
  let result: MsgAckResult;
  try {
    const acked: number[] = [];
    const missing: number[] = [];
    const passing = through === undefined ? []
      : (() => { try { return store.list(to, store.getCursor(to), 1000).filter(message => message.id <= through).map(message => message.id); } catch { return []; } })();
    // #122460 (CX-16 postland 실측): the tool's ack moves the cursor / ack rows only — a tool call is not processing;
    // «seen» is the answered turn's receipt (tui-queue, queueItemId-bound).
    for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
      try { store.ackMessage(to, id, 'acked'); acked.push(id); }
      catch { missing.push(id); }
    }
    const cursor = through === undefined ? store.getCursor(to) : store.ackThroughSeen(to, through, 'tool-ack');
    if (receipted) for (const id of store.ackReceipted(to)) if (!acked.includes(id)) acked.push(id);
    // ANNOUNCE-UPTAKE — the ack's apply field: one «applied» event per acked announce.
    const applied = apply === null ? [] : acked.filter(id => { try { return recordAnnounceApply(store.db, { seat: to, messageId: id, line: apply }) !== null; } catch { return false; } });
    const parts = [
      ...(through === undefined ? [] : [`through #${cursor}`]),
      ...(acked.length === 0 ? [] : [`${acked.length} by id (#${acked.join(' #')})`]),
      ...(missing.length === 0 ? [] : [`not ${to}'s mail: #${missing.join(' #')}`]),
      ...(apply === null ? [] : [applied.length === 0 ? 'apply ignored: no acked announce' : `applied #${applied.join(' #')}`]),
    ];
    digestInputs = ackDigestInputs(store, to, [...new Set([...passing, ...acked])].sort((a, b) => a - b));
    result = {
      output: `MsgAck ${to} acknowledged ${parts.length === 0 ? 'nothing new' : parts.join(' · ')}`,
      ok: true,
      recipient: to,
      cursor,
      acked,
      missing,
    };
  } finally {
    store.close();
  }
  // MSG-FILTERS-RELAX: a bulk ack leaves a compact digest (one seat memory entry) — never fails the ack.
  const recorded = await recordAckDigest(to, digestInputs, { ...(deps.saveAckDigest ? { save: deps.saveAckDigest } : {}), ...(deps.now ? { now: deps.now } : {}) });
  if (recorded === null) return result;
  const digest = { summary: recorded.digest.summary, lines: recorded.digest.lines, ...(recorded.saved ? { memory: recorded.memory.name } : {}) };
  return { ...result, digest,
    ...(recorded.saved ? { output: [result.output, `digest (memory ${recorded.memory.name}): ${recorded.digest.summary}`, ...recorded.digest.lines].join('\n') } : {}) };
}

// ── ChecklistList ───────────────────────────────────────────────────────────

export function buildChecklistListTool(): LLMToolSpec {
  return {
    name: 'ChecklistList',
    description:
      'List the release-checklist cells for one version — the same ledger as `elanous release checklist list --json`, in-process (no CLI startup). ' +
      'Returns the cells with the per-status summary, blocked cells, per-owner counts, and screen-parity warnings. Claim history is omitted unless historyLimit asks for the newest entries. Reading never mutates the ledger.',
    parameters: {
      type: 'object',
      properties: {
        version: { type: 'string', description: 'Release version or codename (default: dev version with -dev.N stripped).' },
        owner: { type: 'string', description: 'Filter cells by seat or sub-seat owner (e.g. OP · TC · MK/graphics).' },
        id: { type: 'string', description: 'Return only this cell (and, with historyLimit, only its history).' },
        historyLimit: { type: 'integer', description: 'Include the newest N claim-history entries, 0–200 (default 0 — history is omitted; it is most of the ledger’s size).' },
      },
      additionalProperties: false,
    },
  };
}

export interface ChecklistListResult extends Record<string, unknown> {
  output: string;
  ok: true;
  version: string;
  codename: string;
  released: Checklist['released'];
  dev: string;
  items: Checklist['items'];
  /** Newest `historyLimit` entries (oldest first); empty when not asked. */
  history: Checklist['history'];
  /** History entries in scope before the limit — tells the caller what was left out. */
  historyTotal: number;
  summary: ChecklistSummary;
  parity: Array<{ id: string; why: string }>;
}

export async function dispatchChecklistList(rawArgs: Record<string, unknown>): Promise<ChecklistListResult> {
  const version = resolveChecklistVersion(filledString(rawArgs.version, 'version'));
  const owner = filledString(rawArgs.owner, 'owner');
  if (owner !== undefined) parseOwner(owner);
  const id = filledString(rawArgs.id, 'id');
  const historyLimit = rawArgs.historyLimit === undefined ? 0 : integerArg(rawArgs.historyLimit, 'historyLimit', 0, 200);
  const ledgerRoot = releaseLedgerRoot();
  const snapshot = listChecklist(version, ledgerRoot);
  const data = {
    ...snapshot,
    items: snapshot.items.filter((item) => (owner === undefined || ownerMatches(item.owner, owner)) && (id === undefined || item.id === id)),
  };
  const scopedHistory = id === undefined ? snapshot.history : snapshot.history.filter((entry) => entry.id === id);
  const history = historyLimit === 0 ? [] : scopedHistory.slice(-historyLimit);
  const summary = summarizeProven(data);
  const parity = data.items.flatMap((item) => {
    const why = item.kind === 'screen' ? parityGap(item.evidence) : null;
    return why ? [{ id: item.id, why }] : [];
  });
  for (const { id, why } of parity) debug.log('release.checklist', 'parity-warning', { version, id, why });
  const codename = checklistCodenames()[version] ?? '';
  return {
    output: `ChecklistList ${version}${codename ? ` (${codename})` : ''}: 🟢${summary.green} · 🟡${summary.yellow} · 🔴${summary.red} · ✅${summary.done}${proofWaitCount(summary.proofWait)} · 칸 ${data.items.length}`,
    ok: true,
    version,
    codename,
    released: data.released,
    dev: data.dev,
    items: data.items,
    history,
    historyTotal: scopedHistory.length,
    summary,
    parity,
  };
}

// ── ChecklistAdd ───────────────────────────────────────────────────────────

export function buildChecklistAddTool(): LLMToolSpec {
  return {
    name: 'ChecklistAdd',
    description:
      'Add one cell to a release checklist — the same ledger as `elanous release checklist add`, in-process. ' +
      'HQ lease fence and claim-history audit are identical to the CLI. Only id and title are needed; leave every other field out unless the user named it. ' +
      'Kind (screen/postpub), CEO load and the accelerator tier are set afterwards with ChecklistEdit. ' +
      'A cell with no dispatchKind is a code cell and needs a complete goal-contract@1 (contract) — refused at add otherwise. ' +
      'The CLI’s target-path warnings (git/gh probes) are omitted: they would break the sub-300ms in-process budget and are advisory only.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cell id (e.g. T-1234).' },
        title: { type: 'string', description: 'Cell title.' },
        version: { type: 'string', description: 'Release version or codename (default: dev version with -dev.N stripped).' },
        owner: { type: 'string', description: 'Owner seat or sub-seat (e.g. TC · MK/graphics) — only when the user named one.' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2'], description: 'Only when the user named a priority.' },
        deadlineVersion: { type: 'string', description: 'Deadline version — only when the user named one.' },
        predecessors: { type: 'array', items: { type: 'string' }, description: 'Predecessor cell ids.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Evidence doc refs — repo-relative path[#section].' },
        proofUniverse: { type: 'string', enum: ['test', 'ops-synthetic', 'sim'], description: 'Synthetic E4 universe verifying cell completion.' },
        proofCommand: { type: 'string', description: 'One-line command in proofUniverse that verifies completion.' },
        dispatchKind: { type: 'string', enum: ['code', 'ops', 'measure', 'decision', 'umbrella'], description: 'Dispatch kind. Omitted = code: a code cell needs contract (CELL-DOOR-NO-KIND-MEANS-CODE).' },
        contract: { type: 'string', description: 'goal-contract@1 YAML (`eln work cell new` writes one) — required for a code cell; the cell door refuses a code cell without it and says why.' },
        allowDuplicateId: { type: 'boolean', description: 'Allow the same id in another version (CLI --allow-duplicate-id).' },
      },
      required: ['id', 'title'],
      additionalProperties: false,
    },
  };
}

/** Write results carry the touched cell and the version summary — never the
 *  whole snapshot (its history alone is hundreds of KB per version). */
export interface ChecklistWriteView {
  item?: ChecklistItem;
  summary?: ChecklistSummary;
}

function writeView(snapshot: Checklist, id: string): ChecklistWriteView {
  const item = snapshot.items.find((entry) => entry.id === id);
  const summary = summarizeChecklist(snapshot);
  return item ? { item, summary } : { summary };
}

export interface ChecklistAddResult extends Record<string, unknown>, ChecklistWriteView {
  output: string;
  ok: boolean;
  error?: string;
  version: string;
}

export async function dispatchChecklistAdd(rawArgs: Record<string, unknown>, deps: ChecklistLedgerDeps = {}): Promise<ChecklistAddResult> {
  const id = requiredString(rawArgs.id, 'id');
  const title = requiredString(rawArgs.title, 'title');
  const version = resolveChecklistVersion(filledString(rawArgs.version, 'version'));
  const owner = filledString(rawArgs.owner, 'owner');
  const priority = filledString(rawArgs.priority, 'priority');
  const deadlineVersion = filledString(rawArgs.deadlineVersion, 'deadlineVersion');
  const predecessors = filledArray(rawArgs.predecessors, 'predecessors');
  const refs = filledArray(rawArgs.refs, 'refs');
  const proofUniverse = filledString(rawArgs.proofUniverse, 'proofUniverse');
  const proofCommand = filledString(rawArgs.proofCommand, 'proofCommand');
  const doneProof = proofUniverse !== undefined || proofCommand !== undefined
    ? { universe: proofUniverse ?? '', command: proofCommand ?? '' }
    : { universe: 'ops-synthetic', command: `eln work who ${id}` };
  // CELL-DOOR-NO-KIND-MEANS-CODE: no dispatchKind = a code cell — the door asks it for a contract (the tool can now carry one)
  const dispatchKind = filledString(rawArgs.dispatchKind, 'dispatchKind') as ChecklistDispatchKind | undefined;
  const contractText = filledString(rawArgs.contract, 'contract');
  const contract = contractText !== undefined ? requireChecklistContract(contractText) : undefined;
  const ledgerRoot = releaseLedgerRoot();
  const denial = (deps.fence ?? ledgerWriteDenial)('release checklist add', ledgerRoot);
  if (denial) return { output: `ChecklistAdd ${id} 거부`, ok: false, error: denial, version };
  const snapshot = addItem(version, {
    origin: { by: 'hand', via: 'ops-ledger' }, // an agent's tool call on the board = a hand at the door (PRINCIPLES-LINT)
    id,
    title,
    doneProof,
    ...(dispatchKind !== undefined ? { dispatchKind } : {}),
    ...(contract !== undefined ? { contract } : {}),
    ...(refs !== undefined ? { refs } : {}),
    ...(owner !== undefined ? { owner } : {}),
    ...(priority !== undefined ? { priority: priority as PlacementPriority } : {}),
    ...(deadlineVersion !== undefined ? { deadlineVersion } : {}),
    ...(predecessors !== undefined ? { predecessors } : {}),
  }, { allowDuplicateId: rawArgs.allowDuplicateId === true });
  return { output: `ChecklistAdd ${id} 추가 — ${version} ${snapshot.items.length}칸`, ok: true, version, ...writeView(snapshot, id) };
}

// ── ChecklistSet ───────────────────────────────────────────────────────────
//
// Status ⊕ evidence (⊕ additive refs) only. Live 10-14 (minih, gpt-6-sol):
// the model filled EVERY optional property of the former wide patch schema
// (disposition block · kind postpub · priority P2 · ceoMinutes 0 …) and
// clobbered the cell. Metadata therefore goes through ChecklistEdit, which
// changes exactly one named field per call.

export function buildChecklistSetTool(): LLMToolSpec {
  return {
    name: 'ChecklistSet',
    description:
      'Set one release-checklist cell’s status and/or evidence line — the same ledger as `elanous release checklist set --status/--evidence`, in-process (no CLI startup). ' +
      'Pass only what changes. Invalid status transitions, the HQ lease fence and the actor audit behave exactly like the CLI. ' +
      'A screen cell turning green without the five-screen «짝:» evidence line surfaces a parityWarning. ' +
      'To change owner, priority, disposition, kind, dispatch kind, deadline, predecessors, CEO load or the accelerator tier use ChecklistEdit.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cell id.' },
        version: { type: 'string', description: 'Release version or codename (default: dev version with -dev.N stripped).' },
        status: { type: 'string', enum: ['green', 'yellow', 'red', 'done'], description: 'New status — leave out to keep the current one.' },
        evidence: { type: 'string', description: '근거 한 줄 — PR #·커밋·실측. REPLACES the current evidence (screen 칸이 green 이면 «짝: PWA … · 데스크톱 … · 폴드 … · 아이폰 … · 아이패드 …» 줄 필요). Leave out to keep it.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Evidence doc refs to add (deduped; never removes).' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  };
}

export interface ChecklistSetResult extends Record<string, unknown>, ChecklistWriteView {
  output: string;
  ok: boolean;
  error?: string;
  version: string;
  parityWarning?: string;
}

export async function dispatchChecklistSet(rawArgs: Record<string, unknown>, deps: ChecklistLedgerDeps = {}): Promise<ChecklistSetResult> {
  const id = requiredString(rawArgs.id, 'id');
  const version = resolveChecklistVersion(filledString(rawArgs.version, 'version'));
  const status = filledString(rawArgs.status, 'status');
  if (status !== undefined && !['green', 'yellow', 'red', 'done'].includes(status)) throw new Error(`잘못된 상태: ${status} (green|yellow|red|done)`);
  const evidence = filledString(rawArgs.evidence, 'evidence');
  const refs = filledArray(rawArgs.refs, 'refs');
  const patch = {
    ...(refs !== undefined ? { refs } : {}),
    ...(status !== undefined ? { status: status as ChecklistStatus } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  };
  if (Object.keys(patch).length === 0) {
    throw new Error('갱신할 칸을 지정하라 (status · evidence · refs 중 하나 — 다른 칸은 ChecklistEdit)');
  }
  const ledgerRoot = releaseLedgerRoot();
  const denial = (deps.fence ?? ledgerWriteDenial)('release checklist set', ledgerRoot);
  if (denial) return { output: `ChecklistSet ${id} 거부`, ok: false, error: denial, version };
  const snapshot = setItem(version, id, patch, ledgerActor());
  const item = snapshot.items.find((entry) => entry.id === id);
  const parityWarning = item?.kind === 'screen' && item.status === 'green' ? parityGap(item.evidence) : null;
  if (parityWarning) debug.log('release.checklist', 'parity-warning', { version, id, why: parityWarning });
  return {
    output: `ChecklistSet ${id} 갱신${parityWarning ? ` — ⚠ 짝: ${parityWarning}` : ''}`,
    ok: true,
    version,
    ...writeView(snapshot, id),
    ...(parityWarning ? { parityWarning } : {}),
  };
}

// ── ChecklistEdit ──────────────────────────────────────────────────────────

const CHECKLIST_EDIT_FIELDS = [
  'owner', 'priority', 'disposition', 'kind', 'dispatchKind', 'deadlineVersion',
  'predecessors', 'ceoMinutes', 'ceoDate', 'accelerator',
] as const;
type ChecklistEditField = typeof CHECKLIST_EDIT_FIELDS[number];

export function buildChecklistEditTool(): LLMToolSpec {
  return {
    name: 'ChecklistEdit',
    description:
      'Change exactly ONE metadata field of a release-checklist cell — the same ledger, HQ lease fence and actor audit as `elanous release checklist set --<field>`, in-process. ' +
      'Call once per field the user asked to change; status/evidence go through ChecklistSet. ' +
      'value encoding: priority P0|P1|P2 · disposition move|known-issue|block · kind screen|postpub · dispatchKind code|ops|measure|decision|umbrella · ' +
      'predecessors comma-separated ids ("" clears) · ceoMinutes integer ≥ 0 · ceoDate YYYY-MM-DD · accelerator true|false.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cell id.' },
        version: { type: 'string', description: 'Release version or codename (default: dev version with -dev.N stripped).' },
        field: { type: 'string', enum: [...CHECKLIST_EDIT_FIELDS], description: 'The one field to change.' },
        value: { type: 'string', description: 'New value, encoded as listed in the tool description.' },
      },
      required: ['id', 'field', 'value'],
      additionalProperties: false,
    },
  };
}

/** One-field patch for ChecklistEdit — `setItem` validates the value itself. */
function checklistEditPatch(field: ChecklistEditField, value: string): Record<string, unknown> {
  switch (field) {
    case 'predecessors':
      return { predecessors: value.split(/[\s,]+/).filter(Boolean) };
    case 'ceoMinutes': {
      if (!/^(0|[1-9]\d*)$/.test(value.trim())) throw new Error("'ceoMinutes' value must be an integer ≥ 0");
      return { ceoMinutes: Number(value.trim()) };
    }
    case 'accelerator':
      if (value !== 'true' && value !== 'false') throw new Error("'accelerator' value must be true or false");
      return { accelerator: value === 'true' ? true : null };
    default:
      if (!value.trim()) throw new Error(`'${field}' value must be nonempty`);
      return { [field]: value.trim() };
  }
}

export interface ChecklistEditResult extends Record<string, unknown>, ChecklistWriteView {
  output: string;
  ok: boolean;
  error?: string;
  version: string;
  field: string;
}

export async function dispatchChecklistEdit(rawArgs: Record<string, unknown>, deps: ChecklistLedgerDeps = {}): Promise<ChecklistEditResult> {
  const id = requiredString(rawArgs.id, 'id');
  const version = resolveChecklistVersion(filledString(rawArgs.version, 'version'));
  const field = requiredString(rawArgs.field, 'field');
  if (!(CHECKLIST_EDIT_FIELDS as readonly string[]).includes(field)) throw new Error(`고칠 수 없는 칸: ${field} (${CHECKLIST_EDIT_FIELDS.join('|')})`);
  if (typeof rawArgs.value !== 'string') throw new Error("'value' must be a string");
  const patch = checklistEditPatch(field as ChecklistEditField, rawArgs.value);
  const ledgerRoot = releaseLedgerRoot();
  const denial = (deps.fence ?? ledgerWriteDenial)('release checklist set', ledgerRoot);
  if (denial) return { output: `ChecklistEdit ${id} 거부`, ok: false, error: denial, version, field };
  const snapshot = setItem(version, id, patch as Parameters<typeof setItem>[2], ledgerActor());
  return { output: `ChecklistEdit ${id} ${field} 갱신`, ok: true, version, field, ...writeView(snapshot, id) };
}

// ── ChecklistMove ──────────────────────────────────────────────────────────

export function buildChecklistMoveTool(): LLMToolSpec {
  return {
    name: 'ChecklistMove',
    description:
      'Move one checklist cell to another release version in a single transaction — the same ledger and permission routing as `elanous release checklist move`, in-process. ' +
      'A seat (ELANOUS_TRACK) may move only its own cell into the next version (capacity-checked); the OP seat moves unrestricted; without ELANOUS_TRACK the move runs unchecked and is recorded as anonymous. Seat-rule violations throw.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cell id.' },
        from: { type: 'string', description: 'Current version (or codename).' },
        to: { type: 'string', description: 'Target version (or codename).' },
        reason: { type: 'string', description: 'Why the cell moves — required, recorded in the claim history.' },
      },
      required: ['id', 'from', 'to', 'reason'],
      additionalProperties: false,
    },
  };
}

export interface ChecklistMoveResult extends Record<string, unknown>, ChecklistWriteView {
  output: string;
  ok: boolean;
  error?: string;
  id: string;
  from: string;
  to: string;
  actor: string;
}

export async function dispatchChecklistMove(rawArgs: Record<string, unknown>, deps: ChecklistLedgerDeps = {}): Promise<ChecklistMoveResult> {
  const id = requiredString(rawArgs.id, 'id');
  const from = resolveChecklistVersion(requiredString(rawArgs.from, 'from'));
  const to = resolveChecklistVersion(requiredString(rawArgs.to, 'to'));
  const reason = filledString(rawArgs.reason, 'reason');
  if (!reason?.trim()) throw new Error('이동 이유가 필요하다');
  const ledgerRoot = releaseLedgerRoot();
  const denial = (deps.fence ?? ledgerWriteDenial)('release checklist move', ledgerRoot);
  if (denial) return { output: `ChecklistMove ${id} 거부`, ok: false, error: denial, id, from, to, actor: ledgerActor() };
  const actor = ledgerActor();
  if (actor === 'cli') {
    debug.log('release.placement', 'anonymous-move', { id, from, to });
    checklistFeatures.move(id, from, to, actor, undefined, undefined, reason);
  } else if (!isOpFaceSeat(actor)) {
    seatMove(id, from, to, actor, reason, { schedules: listSchedules(ledgerRoot) });
  } else {
    checklistFeatures.move(id, from, to, actor, undefined, undefined, reason);
  }
  const snapshot = listChecklist(to, ledgerRoot);
  return {
    output: `ChecklistMove ${id} ${from} → ${to}${actor === 'cli' ? ' (⚠ 자리 신원 없음 — 자리 규칙 검사 없이 옮김)' : ''}`,
    ok: true,
    id,
    from,
    to,
    actor,
    ...writeView(snapshot, id),
  };
}
