// REMOTE-HAND-HQ-STATE — the HQ side: `eln work hq-tool <runtime> --args-b64 <json>` runs one ledger runtime on THIS host for a
// remote hand and prints one answer line. It is reached only through a remote hand's wrapper (src/kit/remote-hand · the wrapper
// fixes ELANOUS_TRACK to the hand's seat and sets ELANOUS_REMOTE_HOST); without that mark it refuses, so a misnamed wrapper on a
// remote host can never turn the door into a local write.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolRuntime, ToolRuntimeContext } from '../../tool-runtime/types.js';
import { HQ_ACCOUNT_PACE, HQ_LLM_STATE, HQ_SEAT_MAIL_READ, HQ_SEAT_MAIL_RECEIPTS, HQ_WORK_CELLS, type HqDoorAnswer, type RemoteHandEnv } from './hq-ledger.js';

import { HQ_MAIL_REST, type HqMailRestPort } from './hq-mail-rest-contract.js';

const SURFACES = new Set(['tui', 'skill', 'chat', 'dashboard', 'mcp']);

export interface HqToolDoorDeps {
  readonly env?: RemoteHandEnv;
  /** The ledger runtimes by id (default ALL_OPS_LEDGER_RUNTIMES · their unwrapped run). */
  readonly runtimes?: () => readonly ToolRuntime<any, any>[];
  /** HQ working-board cells (default tui/seat-work-pull checklistCells). */
  readonly workCells?: () => unknown[];
  /** Read the HQ review ledger (injectable for isolated tests). */
  readonly reviewLedger?: () => string;
  /** REMOTE-SEAT-MAIL-HQ — the seat's inbox read and receipt writes on HQ (default: the TUI's own read/writer on HQ's ledger). */
  readonly seatMail?: SeatMailDoorPort;
  readonly seatMailRest?: HqMailRestPort;
  /** Where a write's first answer is kept by request id (default <instance>/remote-hand/hq-requests). */
  readonly requestsDir?: string;
  readonly now?: () => number;
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

function liveRequestsDir(): string {
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return join(effectiveInstanceRoot(), 'remote-hand', 'hq-requests');
}

// Source: the remote side reuses a lost write's id for 15 min (hq-ledger writeRequestId).
const KEPT_MS = 2 * 3_600_000, PRUNE_EVERY_MS = 10 * 60_000;

/** Drop kept answers no retry asks for any more. Every process of HQ shares the folder, so the mark is a file in it: each write used to read
 *  the date of every kept answer (12-23: 44,000 of them, a second of the nexus per write). Fail-soft. */
function pruneRequests(dir: string, now: number): void {
  const mark = join(dir, '.pruned');
  try {
    if (Math.abs(now - statSync(mark).mtimeMs) < PRUNE_EVERY_MS) return;
  } catch { /* never pruned */ }
  try {
    writeFileSync(mark, '');
    utimesSync(mark, now / 1000, now / 1000);
    for (const name of readdirSync(dir)) {
      if (name === '.pruned') continue;
      try { if (now - statSync(join(dir, name)).mtimeMs > KEPT_MS) rmSync(join(dir, name), { force: true }); } catch { /* raced */ }
    }
  } catch { /* no dir yet */ }
}

function liveRuntimes(): readonly ToolRuntime<any, any>[] {
  return (require('../../tool-runtime/ops-ledger-runtimes.js') as typeof import('../../tool-runtime/ops-ledger-runtimes.js')).ALL_OPS_LEDGER_RUNTIMES;
}

/** Run one door call → {answer, exit}. exit 0 = the answer line holds the tool's result or the tool's own error · 2 = refused. */
export async function runHqToolDoor(runtimeId: string, input: { argsB64: string; surface?: string; requestId?: string }, deps: HqToolDoorDeps = {}): Promise<{ answer: HqDoorAnswer; exit: number }> {
  const env = deps.env ?? process.env;
  const seat = env.ELANOUS_TRACK?.trim();
  if (!env.ELANOUS_REMOTE_HOST?.trim() || !seat) {
    return { answer: { ok: false, error: 'hq-tool: not reached through a remote-hand wrapper (ELANOUS_REMOTE_HOST · ELANOUS_TRACK) — refused' }, exit: 2 };
  }
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(input.argsB64, 'base64').toString('utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    args = parsed as Record<string, unknown>;
  } catch (error) {
    return { answer: { ok: false, error: `hq-tool: --args-b64 is not a JSON object (${error instanceof Error ? error.message : String(error)})` }, exit: 2 };
  }
  if (runtimeId === 'review_findings') {
    const { pr, head } = args;
    if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1 || typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) {
      return { answer: { ok: false, error: 'review_findings: pr must be a positive integer and head a full 40-character SHA' }, exit: 2 };
    }
    try {
      const read = deps.reviewLedger ?? (() => {
        const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
        return readFileSync(join(getElanousConfigDir(), 'stage-ledger', 'review.jsonl'), 'utf8');
      });
      const { latestMustFix } = require('../../land-graph/repair-cell.js') as typeof import('../../land-graph/repair-cell.js');
      const findings = latestMustFix(read(), pr, head);
      return findings ? { answer: { ok: true, result: { pr, head, findings } }, exit: 0 }
        : { answer: { ok: false, error: 'review_findings: no completed must-fix review for this PR and head' }, exit: 0 };
    } catch (error) { return { answer: { ok: false, error: `review_findings: ${error instanceof Error ? error.message : String(error)}` }, exit: 0 }; }
  }
  if (runtimeId === HQ_LLM_STATE) {
    const { latestState, readLocalLlmPolicyEvents, foldOverrides } = require('../resource-facts/llm-decide.js') as typeof import('../resource-facts/llm-decide.js');
    const { events, warning } = readLocalLlmPolicyEvents();
    const state = latestState(events);
    const overrides = foldOverrides(events, state, new Date((deps.now ?? Date.now)())).active;
    return { answer: warning ? { ok: false, error: warning } : { ok: true, result: overrides.length ? { state, overrides } : state }, exit: 0 };
  }
  if (runtimeId === HQ_ACCOUNT_PACE) {
    try {
      const pace = (require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js')).livePaceById();
      return { answer: { ok: true, result: pace }, exit: 0 };
    } catch (error) { return { answer: { ok: false, error: error instanceof Error ? error.message : String(error) }, exit: 0 }; }
  }
  if (runtimeId === HQ_WORK_CELLS) {
    try {
      const cells = (deps.workCells ?? (() => (require('../../tui/seat-work-pull.js') as typeof import('../../tui/seat-work-pull.js')).checklistCells()))();
      return { answer: { ok: true, result: cells }, exit: 0 };
    } catch (error) { return { answer: { ok: false, error: error instanceof Error ? error.message : String(error) }, exit: 0 }; }
  }
  if (runtimeId === HQ_SEAT_MAIL_READ || runtimeId === HQ_SEAT_MAIL_RECEIPTS) {
    // A receipt batch is idempotent on the ledger (receipt states only move forward · an ack is a set) — no request id needed.
    try {
      const port = deps.seatMail ?? liveSeatMailPort();
      if (runtimeId === HQ_SEAT_MAIL_READ) {
        const after = typeof args.afterId === 'number' && Number.isSafeInteger(args.afterId) && args.afterId >= 0 ? args.afterId : 0;
        return { answer: { ok: true, result: port.read(seat, after) }, exit: 0 };
      }
      return { answer: { ok: true, result: applySeatMailOps(seat, args.ops, port) }, exit: 0 };
    } catch (error) { return { answer: { ok: false, error: error instanceof Error ? error.message : String(error) }, exit: 0 }; }
  }
  const rt = runtimeId === HQ_MAIL_REST ? undefined : (deps.runtimes ?? liveRuntimes)().find((r) => r.id === runtimeId);
  if (!rt && runtimeId !== HQ_MAIL_REST) return { answer: { ok: false, error: `hq-tool: unknown ledger runtime ${runtimeId}` }, exit: 2 };
  const surface = SURFACES.has(input.surface ?? '') ? input.surface! : 'tui';
  // MCP: the wrapper's fixed seat is the authenticated seat (the remote side forwards only its own seat's MCP calls).
  const ctx: ToolRuntimeContext = { surface: surface as ToolRuntimeContext['surface'], ...(surface === 'mcp' ? { authenticatedSeat: seat } : {}) };
  const once = async (): Promise<HqDoorAnswer> => {
    try {
      if (rt) {
        const run = (rt as { localRun?: ToolRuntime<any, any>['run'] }).localRun ?? rt.run.bind(rt);
        return { ok: true, result: await run(args, ctx) };
      }
      if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) throw new Error('Invalid HQ wrapper seat');
      const { liveHqMailRest, parseHqMailRest } = await import('./hq-mail-rest.js');
      return { ok: true, result: (deps.seatMailRest ?? liveHqMailRest)(seat, parseHqMailRest(args)) };
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  };
  if (input.requestId === undefined) return { answer: await once(), exit: 0 };
  // A write with a request id: the first answer is kept · the same id again returns it (a lost answer's retry never writes twice).
  if (!REQUEST_ID.test(input.requestId)) return { answer: { ok: false, error: `hq-tool: bad --request-id ${input.requestId}` }, exit: 2 };
  const dir = deps.requestsDir ?? liveRequestsDir();
  const kept = join(dir, `${input.requestId}.json`);
  const lock = join(dir, `${input.requestId}.lock`);
  const read = (): HqDoorAnswer | null => { try { return JSON.parse(readFileSync(kept, 'utf8')) as HqDoorAnswer; } catch { return null; } };
  const first = read();
  if (first) return { answer: first, exit: 0 };
  mkdirSync(dir, { recursive: true });
  pruneRequests(dir, (deps.now ?? Date.now)());
  try { closeSync(openSync(lock, 'wx')); }
  catch {
    const raced = read();
    if (raced) return { answer: raced, exit: 0 };
    return { answer: { ok: false, error: `hq-tool: request ${input.requestId} is still running on HQ — read the ledger (MsgList / ChecklistList) before writing again` }, exit: 2 };
  }
  try {
    const answer = await once();
    writeFileSync(`${kept}.tmp`, JSON.stringify(answer));
    renameSync(`${kept}.tmp`, kept);
    return { answer, exit: 0 };
  } finally { rmSync(lock, { force: true }); }
}

// ── REMOTE-SEAT-MAIL-HQ — the seat mail door ─────────────────────────────────────────────────────────────────────────────

/** One receipt/ack write a remote seat TUI makes (the same four calls its local SeatReceiptWriter makes). */
export type SeatMailOp =
  | { readonly op: 'record'; readonly messageId: number; readonly recipient: string; readonly state: 'delivered' | 'seen'; readonly queueItemId: string }
  | { readonly op: 'started'; readonly messageId: number; readonly recipient: string; readonly eventId?: string | null }
  | { readonly op: 'done'; readonly messageId: number; readonly recipient: string }
  | { readonly op: 'ack'; readonly messageId: number; readonly recipient: string };

export interface SeatMailDoorPort {
  read(seat: string, afterId: number): unknown;
  writer(): {
    record(input: { messageId: number; recipient: string; state: 'delivered' | 'seen'; queueItemId: string }): void;
    recordStarted?(input: { messageId: number; recipient: string; eventId?: string | null }): void;
    recordDone?(input: { messageId: number; recipient: string }): void;
    ack?(input: { messageId: number; recipient: string }): void;
  };
}

function liveSeatMailPort(): SeatMailDoorPort {
  const mod = require('../../tui/seat-message-receipts.js') as typeof import('../../tui/seat-message-receipts.js');
  const { readHqSeatMail } = require('./hq-mail-rest.js') as typeof import('./hq-mail-rest.js');
  return { read: readHqSeatMail, writer: () => mod.createLedgerReceiptWriter() };
}

/** Apply a batch for `seat` only: an op naming another recipient is skipped (the wrapper fixed the seat on HQ). Pure over the port. */
export function applySeatMailOps(seat: string, raw: unknown, port: SeatMailDoorPort): { applied: number; skipped: number } {
  if (!Array.isArray(raw)) throw new Error('seat-mail-receipts: ops must be a list');
  const writer = port.writer();
  let applied = 0; let skipped = 0;
  for (const one of raw as Array<Record<string, unknown>>) {
    const id = one?.messageId;
    const recipient = typeof one?.recipient === 'string' ? one.recipient.trim().toUpperCase() : '';
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || recipient !== seat.toUpperCase()) { skipped += 1; continue; }
    if (one.op === 'record' && (one.state === 'delivered' || one.state === 'seen')) {
      writer.record({ messageId: id, recipient, state: one.state, queueItemId: typeof one.queueItemId === 'string' ? one.queueItemId : 'remote' });
    } else if (one.op === 'started' && writer.recordStarted) {
      writer.recordStarted({ messageId: id, recipient, eventId: typeof one.eventId === 'string' ? one.eventId : null });
    } else if (one.op === 'done' && writer.recordDone) writer.recordDone({ messageId: id, recipient });
    else if (one.op === 'ack' && writer.ack) writer.ack({ messageId: id, recipient });
    else { skipped += 1; continue; }
    applied += 1;
  }
  return { applied, skipped };
}
