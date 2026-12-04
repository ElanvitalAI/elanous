// SEAT-SELF-EXIT-TOOL (0.4.6 P1) — formal seat tool for graceful turn-boundary self-exit:
// verifies the seat's HANDOFF closing line AND authority (human approval or OP decision mail),
// then calls the canonical turn-boundary stop door (`requestSeatStop`), avoiding queue-flood races
// and raw SIGTERM workarounds.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { emitTurnLife } from '../../debug/turn-life.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { approvalCardDir, FileApprovalCardStore, isApprovalId } from '../../hitl/store.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import type { Message, MsgStore } from '../../msg/msg-store.js';
import type { SeatControlMode } from '../../seat/seat-control.js';
import { resolveSeatIdentity } from '../../seat/seat-identity.js';
import { requestSeatStop, type SeatStopRequest, type SeatStopResult } from '../../tui/seat-stop-port.js';

export const SEAT_SELF_EXIT_TOOL_NAME = 'SeatSelfExit';

const CLOSING_MARKER_RE = /(?:마감|종료|handoff\s*마감|handoff\s*complete|closing|closed)/i;

export function buildSeatSelfExitTool(): LLMToolSpec {
  return {
    name: SEAT_SELF_EXIT_TOOL_NAME,
    description:
      'Gracefully exit this seat TUI at the current turn boundary after verifying authority and recording the HANDOFF closing line '
      + '(approved human card or human/OP decision mail addressed to this seat with ref seat-self-exit:approved:<SEAT>). Never aborts the active turn mid-flight: '
      + 'arms the canonical seat-stop door so no queued mail opens a new turn, checkpoints, and exits cleanly when this turn settles.',
    parameters: {
      type: 'object',
      properties: {
        handoffPath: {
          type: 'string',
          description: 'Path to the existing seat HANDOFF file to close before exiting.',
        },
        closingMarker: {
          type: 'string',
          description: 'Optional exact substring expected in the HANDOFF closing tail; defaults to canonical closing markers (마감/종료/HANDOFF COMPLETE/CLOSED).',
        },
        approvalType: {
          type: 'string',
          enum: ['human', 'op-mail'],
          description: 'Authority basis: "human" (explicit human approval quote/decision) or "op-mail" (OP/crown decision mail verified in the message ledger).',
        },
        approvalEvidence: {
          type: 'string',
          description: 'Required when approvalType="human": human decision message ID or an approved card titled "SeatSelfExit: <SEAT>".',
        },
        opMailId: {
          type: 'integer',
          description: 'Required when approvalType="op-mail": message ID of the OP or crown decision mail authorizing exit.',
        },
        reason: {
          type: 'string',
          description: 'Concise reason for self-exit (e.g. migration, drain, release cutover).',
        },
        mode: {
          type: 'string',
          enum: ['quit', 'migrate'],
          description: 'Turn-boundary stop mode (default: "quit").',
        },
        seat: {
          type: 'string',
          description: 'Optional seat ID for recipient verification against OP mail.',
        },
      },
      required: ['handoffPath', 'approvalType', 'reason'],
      additionalProperties: false,
    },
  };
}

export type HandoffClosingVerification =
  | { readonly ok: true; readonly resolvedPath: string; readonly closingLine: string; readonly sha256: string }
  | { readonly ok: false; readonly code: 'handoff-closing-missing'; readonly error: string };

/** Fail-closed verification that `handoffPath` is a regular file containing a closing line. */
export function verifyHandoffClosingLine(
  handoffPath: string,
  options: { readonly cwd?: string; readonly closingMarker?: string } = {},
): HandoffClosingVerification {
  const rawPath = handoffPath.trim();
  if (!rawPath) {
    return { ok: false, code: 'handoff-closing-missing', error: 'handoffPath is required' };
  }
  const resolvedPath = resolve(options.cwd ?? process.cwd(), rawPath);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(resolvedPath);
  } catch {
    return { ok: false, code: 'handoff-closing-missing', error: `HANDOFF file not found: ${resolvedPath}` };
  }
  if (!stat.isFile()) {
    return { ok: false, code: 'handoff-closing-missing', error: `HANDOFF path must be a regular file (symlinks/directories refused): ${resolvedPath}` };
  }
  const content = readFileSync(resolvedPath, 'utf8');
  const lines = content.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
  if (lines.length === 0) {
    return { ok: false, code: 'handoff-closing-missing', error: `HANDOFF file is empty: ${resolvedPath}` };
  }
  // 출처: SEAT-SELF-EXIT-TOOL — HANDOFF 꼬리(마지막 비공백 줄들)에서 마감 줄을 찾는다.
  const tailWindow = 10;
  const tail = lines.slice(-tailWindow);
  const marker = options.closingMarker?.trim();
  const matchedLine = marker
    ? [...tail].reverse().find(line => line.includes(marker))
    : [...tail].reverse().find(line => CLOSING_MARKER_RE.test(line));
  if (!matchedLine) {
    return {
      ok: false,
      code: 'handoff-closing-missing',
      error: marker
        ? `HANDOFF closing marker ${JSON.stringify(marker)} not found in closing lines of ${resolvedPath}`
        : `HANDOFF file has no closing line marker (마감/종료/CLOSED/HANDOFF COMPLETE): ${resolvedPath}`,
    };
  }
  const sha256 = createHash('sha256').update(content).digest('hex');
  return { ok: true, resolvedPath, closingLine: matchedLine, sha256 };
}

export type SelfExitAuthorityVerification =
  | { readonly ok: true; readonly kind: 'human'; readonly evidence: string }
  | { readonly ok: true; readonly kind: 'op-mail'; readonly opMailId: number; readonly from: string; readonly to: string }
  | { readonly ok: false; readonly code: 'human-approval-missing' | 'op-mail-unverified'; readonly error: string };

export interface SelfExitStoreLike {
  getMessage(id: number): Pick<Message, 'id' | 'from' | 'to' | 'body' | 'kind' | 'intent' | 'refs' | 'expiresAt' | 'crownDirective' | 'origin'> | null;
  close(): void;
}

function isExitApproval(msg: NonNullable<ReturnType<SelfExitStoreLike['getMessage']>>, seat: string | undefined): boolean {
  return Boolean(seat && msg.to === seat && (msg.kind === 'decision' || msg.intent === 'decision')
    && msg.refs?.includes(`seat-self-exit:approved:${seat}`)
    && (!msg.expiresAt || (Number.isFinite(Date.parse(msg.expiresAt)) && Date.parse(msg.expiresAt) > Date.now())));
}

/** Verify either human approval evidence or an OP decision mail in the ledger. */
export function verifySelfExitAuthority(
  input: {
    readonly approvalType: unknown;
    readonly approvalEvidence?: unknown;
    readonly opMailId?: unknown;
    readonly seat?: string;
  },
  deps: { readonly openStore?: () => SelfExitStoreLike; readonly openCardStore?: () => Pick<FileApprovalCardStore, 'card' | 'answerOf'> } = {},
): SelfExitAuthorityVerification {
  if (input.approvalType === 'human') {
    const evidence = typeof input.approvalEvidence === 'string' ? input.approvalEvidence.trim() : '';
    if (!evidence) {
      return { ok: false, code: 'human-approval-missing', error: 'approvalType="human" requires non-empty approvalEvidence' };
    }
    if (isApprovalId(evidence)) {
      try {
        const cards = (deps.openCardStore ?? (() => new FileApprovalCardStore(approvalCardDir(elanousStateRoot()))))();
        const card = cards.card(evidence);
        const answer = cards.answerOf(evidence);
        if (input.seat && card?.seat === input.seat && card.title === `SeatSelfExit: ${input.seat}`
          && card.expiresAt > Date.now() && answer?.approved === true && answer.approvalId === evidence
          && answer.at >= card.createdAt && answer.at < card.expiresAt && card.surfaces.includes(answer.surface as 'tui' | 'desktop' | 'telegram')) {
          return { ok: true, kind: 'human', evidence: `card:${evidence}` };
        }
      } catch { /* an unreadable approval is not authority */ }
      return { ok: false, code: 'human-approval-missing', error: 'human approval card could not be verified for this seat' };
    }
    const mailId = Number(evidence);
    if (!Number.isSafeInteger(mailId) || mailId < 1 || !input.seat) {
      return { ok: false, code: 'human-approval-missing', error: 'human approval requires a message ID and a seat' };
    }
    try {
      const openStore = deps.openStore ?? (() => {
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        return openMsgStore() as unknown as SelfExitStoreLike;
      });
      const store = openStore();
      try {
        const msg = store.getMessage(mailId);
        if (!msg || msg.origin?.kind !== 'human' || !isExitApproval(msg, input.seat)) {
          return { ok: false, code: 'human-approval-missing', error: 'human approval mail could not be verified for this seat' };
        }
        return { ok: true, kind: 'human', evidence: `mail:#${mailId}` };
      } finally { store.close(); }
    } catch {
      return { ok: false, code: 'human-approval-missing', error: 'human approval mail could not be read' };
    }
  }
  if (input.approvalType === 'op-mail') {
    const mailId = Number(input.opMailId);
    if (!Number.isSafeInteger(mailId) || mailId < 1) {
      return { ok: false, code: 'op-mail-unverified', error: 'approvalType="op-mail" requires positive integer opMailId' };
    }
    const openStore = deps.openStore ?? (() => {
      const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      return openMsgStore() as unknown as SelfExitStoreLike;
    });
    try {
      const store = openStore();
      try {
      const msg = store.getMessage(mailId);
      if (!msg) {
        return { ok: false, code: 'op-mail-unverified', error: `OP decision mail #${mailId} not found in message ledger` };
      }
      const authorizedSender = msg.from === 'OP';
      if (!authorizedSender) {
        return {
          ok: false,
          code: 'op-mail-unverified',
          error: `mail #${mailId} sender ${JSON.stringify(msg.from)} is not OP`,
        };
      }
      if (input.seat && msg.to !== input.seat && msg.to !== 'ALL') {
        return {
          ok: false,
          code: 'op-mail-unverified',
          error: `mail #${mailId} recipient ${JSON.stringify(msg.to)} does not match seat ${JSON.stringify(input.seat)}`,
        };
      }
      if (!isExitApproval(msg, input.seat)) {
        return { ok: false, code: 'op-mail-unverified', error: `mail #${mailId} is not a current seat exit approval` };
      }
      return { ok: true, kind: 'op-mail', opMailId: mailId, from: msg.from, to: msg.to };
      } finally {
        store.close();
      }
    } catch {
      return { ok: false, code: 'op-mail-unverified', error: 'OP decision mail could not be read' };
    }
  }
  return { ok: false, code: 'human-approval-missing', error: 'approvalType must be "human" or "op-mail"' };
}

export interface SeatSelfExitDeps {
  readonly cwd?: string;
  readonly seat?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly openStore?: () => SelfExitStoreLike;
  readonly openCardStore?: () => Pick<FileApprovalCardStore, 'card' | 'answerOf'>;
  readonly requestStop?: (request: SeatStopRequest) => Promise<SeatStopResult>;
  readonly id?: () => string;
  readonly turnLifeLog?: (event: string, data: Record<string, unknown>) => void;
}

export type SeatSelfExitResult =
  | {
    readonly ok: true;
    readonly status: 'waiting' | 'accepted';
    readonly requestId: string;
    readonly mode: Exclude<SeatControlMode, 'force'>;
    readonly handoffPath: string;
    readonly handoffSha256: string;
    readonly closingLine: string;
    readonly authority: Extract<SelfExitAuthorityVerification, { ok: true }>;
    readonly output: string;
  }
  | {
    readonly ok: false;
    readonly code: string;
    readonly error: string;
    readonly output: string;
  };

/**
 * Single formal entry point for seat self-exit:
 *   1) Refuse headless harness children (`ELANOUS_HARNESS_ROLE`).
 *   2) Verify seat identity and human or OP authority.
 *   3) Write and verify the HANDOFF closing line.
 *   4) Arm the canonical turn-boundary seat-stop door (`requestSeatStop`).
 */
export async function dispatchSeatSelfExit(
  args: Record<string, unknown>,
  deps: SeatSelfExitDeps = {},
): Promise<SeatSelfExitResult> {
  const env = deps.env ?? process.env;
  const life = deps.turnLifeLog ?? emitTurnLife;
  if (env.ELANOUS_HARNESS_ROLE?.trim()) {
    const error = 'SeatSelfExit is disabled inside headless harness children (ELANOUS_HARNESS_ROLE set)';
    return { ok: false, code: 'harness-child-forbidden', error, output: `SeatSelfExit refused: ${error}` };
  }

  const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
  if (!reason) {
    const error = 'SeatSelfExit requires a non-empty reason';
    return { ok: false, code: 'invalid-input', error, output: `SeatSelfExit refused: ${error}` };
  }
  const rawMode = args.mode === undefined ? 'quit' : args.mode;
  if (rawMode !== 'quit' && rawMode !== 'migrate') {
    const error = 'SeatSelfExit mode must be "quit" or "migrate" (force is forbidden via self-exit)';
    return { ok: false, code: 'invalid-mode', error, output: `SeatSelfExit refused: ${error}` };
  }
  const mode: Exclude<SeatControlMode, 'force'> = rawMode;

  const seat = deps.seat ?? resolveSeatIdentity({ cwd: deps.cwd ?? process.cwd(), env })?.seat;
  if (!seat || (typeof args.seat === 'string' && args.seat.trim().toUpperCase() !== seat)) {
    const error = 'SeatSelfExit requires the current seat identity to match the approval recipient';
    return { ok: false, code: 'seat-unverified', error, output: `SeatSelfExit refused: ${error}` };
  }
  const authority = verifySelfExitAuthority(
    {
      approvalType: args.approvalType,
      approvalEvidence: args.approvalEvidence,
      opMailId: args.opMailId,
      ...(seat ? { seat } : {}),
    },
    { ...(deps.openStore ? { openStore: deps.openStore } : {}), ...(deps.openCardStore ? { openCardStore: deps.openCardStore } : {}) },
  );
  if (!authority.ok) {
    try { debug.log('seat-self-exit', 'refused', { code: authority.code, error: authority.error }); } catch { /* fail-open */ }
    return { ok: false, code: authority.code, error: authority.error, output: `SeatSelfExit refused (${authority.code}): ${authority.error}` };
  }

  const requestId = `self-exit-${(deps.id ?? randomUUID)()}`;
  const handoffPath = typeof args.handoffPath === 'string' ? args.handoffPath.trim() : '';
  if (!handoffPath) {
    const error = 'handoffPath is required';
    return { ok: false, code: 'handoff-closing-missing', error, output: `SeatSelfExit refused: ${error}` };
  }
  const resolvedPath = resolve(deps.cwd ?? process.cwd(), handoffPath);
  const requestedMarker = typeof args.closingMarker === 'string' ? args.closingMarker.trim() : '';
  if (requestedMarker) {
    try {
      const prior = verifyHandoffClosingLine(resolvedPath, { closingMarker: requestedMarker });
      if (!prior.ok) return { ok: false, code: prior.code, error: prior.error, output: `SeatSelfExit refused (${prior.code}): ${prior.error}` };
    } catch {
      const error = 'HANDOFF closing marker could not be read';
      return { ok: false, code: 'handoff-closing-missing', error, output: `SeatSelfExit refused: ${error}` };
    }
  }
  const authorityRef = authority.kind === 'op-mail' ? `op-mail:#${authority.opMailId}` : `human:${authority.evidence}`;
  try { life('turn-life:seat-self-exit-authority', { seat, requestId, authority: authorityRef }); } catch { /* observability is fail-open */ }
  const closingLine = `## HANDOFF COMPLETE: seat=${seat} authority=${authorityRef} request=${requestId}`;
  try {
    const fd = openSync(resolvedPath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) throw new Error('HANDOFF is not a regular file');
      writeSync(fd, `\n${closingLine}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
  } catch (cause) {
    const error = `HANDOFF closing write failed: ${cause instanceof Error ? cause.message : String(cause)}`;
    try { debug.log('seat-self-exit', 'refused', { code: 'handoff-write-failed', error }); } catch { /* fail-open */ }
    return { ok: false, code: 'handoff-write-failed', error, output: `SeatSelfExit refused: ${error}` };
  }
  let handoff: HandoffClosingVerification;
  try {
    handoff = verifyHandoffClosingLine(resolvedPath, { closingMarker: closingLine });
  } catch (cause) {
    const error = `HANDOFF closing read failed: ${cause instanceof Error ? cause.message : String(cause)}`;
    return { ok: false, code: 'handoff-closing-missing', error, output: `SeatSelfExit refused: ${error}` };
  }
  if (!handoff.ok) {
    return { ok: false, code: handoff.code, error: handoff.error, output: `SeatSelfExit refused (${handoff.code}): ${handoff.error}` };
  }
  try { life('turn-life:seat-self-exit-handoff', { seat, requestId, handoffPath: handoff.resolvedPath, closingLine: handoff.closingLine }); } catch { /* observability is fail-open */ }
  const requestStop = deps.requestStop ?? requestSeatStop;
  const stopResult = await requestStop({ requestId, mode });

  try {
    life('turn-life:seat-self-exit', {
      source: 'seat-self-exit-tool',
      requestId,
      mode,
      result: stopResult,
      approvalType: authority.kind,
      ...(authority.kind === 'op-mail' ? { opMailId: authority.opMailId } : {}),
      handoffPath: handoff.resolvedPath,
      handoffSha256: handoff.sha256,
    });
  } catch { /* observability is fail-open */ }

  if (stopResult !== 'waiting' && stopResult !== 'accepted') {
    const error = `seat-stop door returned ${stopResult}`;
    return {
      ok: false,
      code: stopResult,
      error,
      output: `SeatSelfExit could not arm exit (${stopResult}) — requestId=${requestId}`,
    };
  }

  const authoritySummary = authority.kind === 'op-mail'
    ? `op-mail:#${authority.opMailId}(${authority.from})`
    : `human(${authority.evidence})`;
  const output = [
    `SeatSelfExit armed (${stopResult}) · requestId=${requestId} · mode=${mode}`,
    `HANDOFF verified: ${handoff.resolvedPath} (sha256=${handoff.sha256.slice(0, 12)}) · closing="${handoff.closingLine}"`,
    `authority=${authoritySummary} · reason=${reason}`,
    stopResult === 'waiting'
      ? 'Finish your final response cleanly; this seat will checkpoint and exit at the turn boundary without opening any queued turns.'
      : 'Turn-boundary exit accepted.',
  ].join('\n');

  return {
    ok: true,
    status: stopResult,
    requestId,
    mode,
    handoffPath: handoff.resolvedPath,
    handoffSha256: handoff.sha256,
    closingLine: handoff.closingLine,
    authority,
    output,
  };
}
