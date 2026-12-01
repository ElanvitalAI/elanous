// ELS-AGENT-DIRECT-MESSAGE — neutral agent direct-message protocol and Unix-socket transport on top of the
// #39370 agent-event wire conventions (one JSON frame per line, one JSON answer line).
// Preserves the canonical NEXUS-MSG-ENVELOPE (src/worker/contract.ts MessageEnvelope) intact.
// Neutral like protocol.ts and ceo-ingress.ts: zero els imports so eln-core and els can both import it.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import {
  BINDING_KINDS,
  ENVELOPE_KINDS,
  ENVELOPE_PRIORITIES,
  type BindingKind,
  type EnvelopeAttachment,
  type EnvelopeKind,
  type EnvelopePriority,
  type MessageEnvelope,
} from '../worker/contract.js';

export const DIRECT_MESSAGE_PROTOCOL_VERSION = 1 as const;
export const ENV_DIRECT_MESSAGE_SOCKET = 'ELANOUS_DIRECT_MESSAGE_SOCKET';
export const ENV_DIRECT_MESSAGE_AUTH = 'ELANOUS_DIRECT_MESSAGE_AUTH';

export type DirectMessageRefusalCode =
  | 'unauthenticated'
  | 'owner-unknown'
  | 'owner-mismatch'
  | 'shell-transitioning'
  | 'pty-text-forbidden'
  | 'invalid-envelope'
  | 'invalid-frame'
  | 'secret-shaped-text'
  | 'delivery-failed';

export interface DirectMessageFrame {
  readonly op: 'direct-message';
  readonly v: typeof DIRECT_MESSAGE_PROTOCOL_VERSION;
  readonly ws: string;
  readonly pane: string;
  readonly ownerSeat: string;
  readonly seq: number;
  readonly at: number;
  readonly binding: BindingKind;
  readonly envelope: MessageEnvelope;
}

export interface DirectMessageReceipt {
  readonly receiptId: string;
  readonly envelopeId: string;
  readonly pane: string;
  readonly ownerSeat: string;
  readonly principal: string;
  readonly binding: BindingKind;
  readonly consumed: true;
  readonly consumedAt: number;
  readonly envelope: MessageEnvelope;
}

export type DirectMessageResult =
  | { readonly ok: true; readonly receipt: DirectMessageReceipt }
  | { readonly ok: false; readonly code: DirectMessageRefusalCode; readonly reason: string };

export type ParsedDirectMessageFrame =
  | { readonly ok: true; readonly frame: DirectMessageFrame }
  | { readonly ok: false; readonly ignore: boolean; readonly reason: string };

// 출처: src/agent-events/ceo-ingress.ts parseEnvelopeFields — identical bounded text limits.
const idLimit = 128;
const bodyLimit = 4000;
const attachmentLimit = 8;
const pathLimit = 1000;
const reasonLimit = 200;
// 출처: src/agent-events/transport.ts ANSWER_TIMEOUT_MS — identical local-socket answer bound.
const defaultSocketTimeoutMs = 10_000;

const bounded = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
};

const rawText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.slice(0, max);
};

const shown = (value: unknown): string => {
  try { return String(value).slice(0, 40); } catch { return 'unprintable'; }
};

/** Validate and normalize one NEXUS-MSG-ENVELOPE (src/worker/contract.ts MessageEnvelope). Never throws. */
export function parseWorkerMessageEnvelope(
  raw: unknown,
): { readonly ok: true; readonly envelope: MessageEnvelope } | { readonly ok: false; readonly reason: string } {
  try {
    const e = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
    if (!e) return { ok: false, reason: 'envelope must be an object' };
    const id = bounded(e.id, idLimit);
    if (!id) return { ok: false, reason: 'envelope needs id' };
    const from = bounded(e.from, idLimit);
    if (!from) return { ok: false, reason: 'envelope needs from' };
    const to = bounded(e.to, idLimit);
    if (!to) return { ok: false, reason: 'envelope needs to' };
    const kind = ENVELOPE_KINDS.find((candidate): candidate is EnvelopeKind => candidate === e.kind);
    if (!kind) return { ok: false, reason: 'envelope has unknown kind' };
    const priority = ENVELOPE_PRIORITIES.find((candidate): candidate is EnvelopePriority => candidate === e.priority);
    if (!priority) return { ok: false, reason: 'envelope has unknown priority' };
    const body = rawText(e.body, bodyLimit);
    if (body === undefined) return { ok: false, reason: 'envelope needs body' };

    const correlationId = e.correlationId === undefined ? undefined : bounded(e.correlationId, idLimit);
    if (e.correlationId !== undefined && !correlationId) return { ok: false, reason: 'envelope correlationId invalid' };
    const dedupeKey = e.dedupeKey === undefined ? undefined : bounded(e.dedupeKey, idLimit);
    if (e.dedupeKey !== undefined && !dedupeKey) return { ok: false, reason: 'envelope dedupeKey invalid' };

    let ttlMs: number | undefined;
    if (e.ttlMs !== undefined) {
      if (typeof e.ttlMs !== 'number' || !Number.isFinite(e.ttlMs) || e.ttlMs <= 0) {
        return { ok: false, reason: 'envelope ttlMs must be positive number' };
      }
      ttlMs = e.ttlMs;
    }
    let expiresAt: number | undefined;
    if (e.expiresAt !== undefined) {
      if (typeof e.expiresAt !== 'number' || !Number.isFinite(e.expiresAt) || e.expiresAt <= 0) {
        return { ok: false, reason: 'envelope expiresAt must be positive number' };
      }
      expiresAt = e.expiresAt;
    }

    let attachments: readonly EnvelopeAttachment[] | undefined;
    if (e.attachments !== undefined) {
      if (!Array.isArray(e.attachments)) return { ok: false, reason: 'envelope attachments must be array' };
      const list: EnvelopeAttachment[] = [];
      for (const item of e.attachments.slice(0, attachmentLimit)) {
        const a = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : undefined;
        const path = a ? bounded(a.path, pathLimit) : undefined;
        const sha256 = a ? bounded(a.sha256, idLimit) : undefined;
        if (!path || !sha256) return { ok: false, reason: 'envelope attachment needs path and sha256' };
        list.push({ path, sha256 });
      }
      attachments = list;
    }

    const envelope: MessageEnvelope = {
      id,
      from,
      to,
      kind,
      priority,
      body,
      ...(correlationId !== undefined ? { correlationId } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(dedupeKey !== undefined ? { dedupeKey } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
    };
    return { ok: true, envelope };
  } catch {
    return { ok: false, reason: 'envelope could not be read' };
  }
}

/** Validate one direct-message wire frame. Never throws; newer versions return ignore=true. */
export function parseDirectMessageFrame(raw: unknown): ParsedDirectMessageFrame {
  try {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
    if (!f || f.op !== 'direct-message') return { ok: false, ignore: false, reason: 'not a direct-message frame' };
    if (f.v !== DIRECT_MESSAGE_PROTOCOL_VERSION) {
      return { ok: false, ignore: true, reason: `unknown protocol version ${shown(f.v)}`.slice(0, 64) };
    }
    const ws = bounded(f.ws, idLimit);
    const pane = bounded(f.pane, idLimit);
    const ownerSeat = bounded(f.ownerSeat, idLimit);
    if (
      !ws ||
      !pane ||
      !ownerSeat ||
      typeof f.seq !== 'number' ||
      !Number.isSafeInteger(f.seq) ||
      f.seq < 1 ||
      typeof f.at !== 'number' ||
      !Number.isFinite(f.at)
    ) {
      return { ok: false, ignore: false, reason: 'frame needs ws, pane, ownerSeat, seq and at' };
    }
    const binding = BINDING_KINDS.find((candidate): candidate is BindingKind => candidate === f.binding);
    if (!binding) return { ok: false, ignore: false, reason: 'frame has unknown binding' };
    const parsedEnv = parseWorkerMessageEnvelope(f.envelope);
    if (!parsedEnv.ok) return { ok: false, ignore: false, reason: parsedEnv.reason };
    return {
      ok: true,
      frame: {
        op: 'direct-message',
        v: DIRECT_MESSAGE_PROTOCOL_VERSION,
        ws,
        pane,
        ownerSeat,
        seq: f.seq,
        at: f.at,
        binding,
        envelope: parsedEnv.envelope,
      },
    };
  } catch {
    return { ok: false, ignore: false, reason: 'frame could not be read' };
  }
}

/** Canonical JSON representation of a MessageEnvelope with fixed key order (immune to caller key insertion order). */
export function canonicalEnvelopeJson(envelope: MessageEnvelope): string {
  return JSON.stringify({
    id: envelope.id,
    from: envelope.from,
    to: envelope.to,
    kind: envelope.kind,
    priority: envelope.priority,
    body: envelope.body,
    ...(envelope.correlationId !== undefined ? { correlationId: envelope.correlationId } : {}),
    ...(envelope.ttlMs !== undefined ? { ttlMs: envelope.ttlMs } : {}),
    ...(envelope.expiresAt !== undefined ? { expiresAt: envelope.expiresAt } : {}),
    ...(envelope.dedupeKey !== undefined ? { dedupeKey: envelope.dedupeKey } : {}),
    ...(envelope.attachments !== undefined
      ? { attachments: envelope.attachments.map((a) => ({ path: a.path, sha256: a.sha256 })) }
      : {}),
  });
}

/** Canonical JSON bytes signed by HMAC-SHA256 for per-frame authentication (mirrors ceo-ingress.ts). */
export function directMessageFrameAuthData(frame: DirectMessageFrame): string {
  return JSON.stringify({
    op: frame.op,
    v: frame.v,
    ws: frame.ws,
    pane: frame.pane,
    ownerSeat: frame.ownerSeat,
    seq: frame.seq,
    at: frame.at,
    binding: frame.binding,
    envelope: JSON.parse(canonicalEnvelopeJson(frame.envelope)),
  });
}

export function directMessageFrameAuth(frame: DirectMessageFrame, secret: string): string {
  return createHmac('sha256', secret).update(directMessageFrameAuthData(frame), 'utf8').digest('hex');
}

export function verifyDirectMessageFrameAuth(frame: DirectMessageFrame, raw: unknown, secret: string): boolean {
  let given: unknown;
  try { given = (raw as { auth?: unknown } | undefined)?.auth; } catch { return false; }
  if (typeof given !== 'string' || given.length === 0) return false;
  try {
    const expected = Buffer.from(directMessageFrameAuth(frame, secret), 'utf8');
    const provided = Buffer.from(given, 'utf8');
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

export interface DirectMessageListener {
  readonly socketPath: string;
  close(): Promise<void>;
}

export interface DirectMessageListenerOpts {
  readonly socketPath: string;
  readonly pane: string;
  readonly ownerSeat: string;
  /** Per-tab HMAC secret installed by els. Absent/empty → every frame refused fail-closed. */
  readonly authSecret?: string;
  /** Live check for shell-transition race: true → refuse fail-closed before invoking onConsume. */
  readonly isShellTransitioning?: () => boolean;
  readonly now?: () => number;
  /** Turn-input consumer: must resolve only when the envelope is actually consumed by the worker session. */
  readonly onConsume: (frame: DirectMessageFrame) => Promise<DirectMessageReceipt | void> | DirectMessageReceipt | void;
}

interface SocketWireAnswer {
  readonly ok: boolean;
  readonly code?: DirectMessageRefusalCode;
  readonly reason?: string;
  readonly receipt?: DirectMessageReceipt;
}

/**
 * Host the worker tab's direct-message Unix socket listener.
 * Fail-closed checks run in strict order before onConsume:
 *   1. Valid frame & NEXUS-MSG-ENVELOPE
 *   2. Non-PTY binding
 *   3. Per-tab HMAC authentication (missing secret or bad signature → unauthenticated)
 *   4. Pane + ownerSeat match (mismatch → owner-mismatch)
 *   5. Shell transition guard (transitioning → shell-transitioning)
 */
export function createDirectMessageListener(opts: DirectMessageListenerOpts): Promise<DirectMessageListener> {
  const now = opts.now ?? (() => Date.now());
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.on('connection', (socket) => {
      let buffered = '';
      socket.setEncoding('utf8');
      const reply = (answer: SocketWireAnswer): void => {
        try { socket.write(`${JSON.stringify(answer)}\n`); } catch { /* peer gone */ }
      };
      socket.on('data', (chunk: string) => {
        buffered += chunk;
        let end = buffered.indexOf('\n');
        while (end >= 0) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 1);
          let raw: unknown;
          try { raw = JSON.parse(line); } catch {
            reply({ ok: false, code: 'invalid-frame', reason: 'not json' });
            end = buffered.indexOf('\n');
            continue;
          }
          const parsed = parseDirectMessageFrame(raw);
          if (!parsed.ok) {
            reply({ ok: false, code: 'invalid-frame', reason: parsed.reason });
            end = buffered.indexOf('\n');
            continue;
          }
          const frame = parsed.frame;
          if (frame.binding === 'pty') {
            reply({ ok: false, code: 'pty-text-forbidden', reason: 'agent panes forbid raw pty text delivery' });
            end = buffered.indexOf('\n');
            continue;
          }
          if (typeof opts.authSecret !== 'string' || opts.authSecret.trim().length === 0 || !verifyDirectMessageFrameAuth(frame, raw, opts.authSecret)) {
            reply({ ok: false, code: 'unauthenticated', reason: 'direct-message frame failed per-tab authentication' });
            end = buffered.indexOf('\n');
            continue;
          }
          if (frame.pane !== opts.pane || frame.ownerSeat !== opts.ownerSeat) {
            reply({ ok: false, code: 'owner-mismatch', reason: `target pane ${opts.pane} is owned by ${opts.ownerSeat}` });
            end = buffered.indexOf('\n');
            continue;
          }
          if (opts.isShellTransitioning?.() === true) {
            reply({ ok: false, code: 'shell-transitioning', reason: 'pane is transitioning shell state; direct message refused' });
            end = buffered.indexOf('\n');
            continue;
          }
          void Promise.resolve(opts.onConsume(frame)).then(
            (customReceipt) => {
              const receipt: DirectMessageReceipt = customReceipt ?? {
                receiptId: `dm-rcpt:${frame.pane}:${frame.seq}:${frame.envelope.id}`,
                envelopeId: frame.envelope.id,
                pane: frame.pane,
                ownerSeat: frame.ownerSeat,
                principal: frame.envelope.from,
                binding: frame.binding,
                consumed: true,
                consumedAt: now(),
                envelope: frame.envelope,
              };
              reply({ ok: true, receipt });
            },
            (error: unknown) => {
              const reason = error instanceof Error ? error.message.slice(0, reasonLimit) : 'consumer failed';
              reply({ ok: false, code: 'delivery-failed', reason });
            },
          );
          end = buffered.indexOf('\n');
        }
      });
      socket.on('error', () => socket.destroy());
    });
    try { if (existsSync(opts.socketPath)) unlinkSync(opts.socketPath); } catch { /* listen reports */ }
    server.listen(opts.socketPath, () => {
      try { chmodSync(opts.socketPath, 0o600); } catch { /* best-effort */ }
      resolve({
        socketPath: opts.socketPath,
        close: () => new Promise<void>((res) => server.close(() => {
          try { if (existsSync(opts.socketPath)) unlinkSync(opts.socketPath); } catch { /* best-effort */ }
          res();
        })),
      });
    });
  });
}

export interface SendDirectMessageOpts {
  readonly authSecret?: string;
  readonly timeoutMs?: number;
}

/** Send one authenticated direct-message frame over the worker tab's Unix socket and await its consumption receipt. */
export function sendDirectMessageOverSocket(
  socketPath: string,
  frame: DirectMessageFrame,
  opts: SendDirectMessageOpts = {},
): Promise<DirectMessageResult> {
  return new Promise((resolve) => {
    let buffered = '';
    let settled = false;
    const socket = createConnection(socketPath);
    const finish = (result: DirectMessageResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, code: 'delivery-failed', reason: 'direct-message host did not answer' }),
      opts.timeoutMs ?? defaultSocketTimeoutMs,
    );
    (timer as { unref?: () => void }).unref?.();
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      try {
        const wire = opts.authSecret !== undefined
          ? { ...frame, auth: directMessageFrameAuth(frame, opts.authSecret) }
          : frame;
        socket.write(`${JSON.stringify(wire)}\n`);
      } catch {
        finish({ ok: false, code: 'invalid-frame', reason: 'direct-message frame failed to serialize' });
      }
    });
    socket.on('data', (chunk: string) => {
      buffered += chunk;
      const end = buffered.indexOf('\n');
      if (end < 0) return;
      const line = buffered.slice(0, end);
      try {
        const answer = JSON.parse(line) as SocketWireAnswer;
        if (answer.ok === true && answer.receipt && answer.receipt.consumed === true) {
          finish({ ok: true, receipt: answer.receipt });
          return;
        }
        finish({
          ok: false,
          code: answer.code ?? 'delivery-failed',
          reason: typeof answer.reason === 'string' && answer.reason.length > 0 ? answer.reason : 'direct-message refused',
        });
      } catch {
        finish({ ok: false, code: 'delivery-failed', reason: 'direct-message host returned malformed line' });
      }
    });
    socket.on('error', (error) => finish({ ok: false, code: 'delivery-failed', reason: error.message }));
    socket.on('close', () => finish({ ok: false, code: 'delivery-failed', reason: 'direct-message host closed connection' }));
  });
}
