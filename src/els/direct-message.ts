// ELS-AGENT-DIRECT-MESSAGE — authenticated direct-message channel for agent panes.
// Replaces unsafe PTY text injection on agent panes (shell-transition race) with a fail-closed,
// ownerSeat-checked channel that preserves NEXUS-MSG-ENVELOPE intact and returns an explicit
// consumption receipt.
// File-disjoint from src/els/seat-boundary.ts, src/els/server.ts (#39617) and src/els/server-auth.ts (#39922).
import {
  DIRECT_MESSAGE_PROTOCOL_VERSION,
  parseWorkerMessageEnvelope,
  sendDirectMessageOverSocket,
  type DirectMessageFrame,
  type DirectMessageReceipt,
  type DirectMessageRefusalCode,
  type DirectMessageResult,
} from '../agent-events/direct-message.js';
import type { BindingKind, MessageEnvelope } from '../worker/contract.js';
import { looksSecret } from './agent-events.js';

export type { DirectMessageFrame, DirectMessageReceipt, DirectMessageRefusalCode, DirectMessageResult };

export interface DirectMessagePrincipal {
  readonly seat: string;
  /** True only after the caller's transport credentials (token / peercred / HMAC) were verified. */
  readonly verified: boolean;
  readonly authMethod?: 'token' | 'peercred' | 'hmac';
}

export interface DirectMessageTargetPane {
  readonly ws: string;
  readonly pane: string;
  readonly paneKind: 'agent' | 'shell';
  /** Fail-closed: unknown/absent ownerSeat is refused, never allowed by default. */
  readonly ownerSeat?: string;
  /** Optional explicit share list granted by the pane owner. */
  readonly sharedWith?: readonly string[];
  /** True while the pane is transitioning to/from shell mode or restarting its agent session. */
  readonly shellTransitioning?: boolean;
  /** Socket endpoint + per-tab HMAC secret when backed by a live #39370 worker listener. */
  readonly socketPath?: string;
  readonly authSecret?: string;
}

export interface DirectMessageDeliveryRequest {
  readonly principal?: DirectMessagePrincipal;
  readonly target: DirectMessageTargetPane;
  readonly binding: BindingKind;
  readonly envelope: unknown;
}

export interface AuthorizedDirectMessage {
  readonly ok: true;
  readonly principalSeat: string;
  readonly ownerSeat: string;
  readonly binding: Exclude<BindingKind, 'pty'>;
  readonly envelope: MessageEnvelope;
}

export type DirectMessageAuthDecision =
  | AuthorizedDirectMessage
  | { readonly ok: false; readonly code: DirectMessageRefusalCode; readonly reason: string };

/**
 * Pure fail-closed authorization and safety gate for agent direct messages.
 * Order of checks:
 *   1. Verified principal required (unauthenticated → refuse).
 *   2. Raw PTY binding forbidden on agent panes (pty-text-forbidden → refuse).
 *   3. Pane ownerSeat must be known (owner-unknown → refuse; never fail-open).
 *   4. Caller seat must match ownerSeat or explicit sharedWith (owner-mismatch → refuse).
 *   5. Pane must be an active agent pane not transitioning shell state (shell-transitioning → refuse).
 *   6. Envelope must be a valid NEXUS-MSG-ENVELOPE, non-secret, and its `from` must match principal.seat.
 */
export function authorizeDirectMessage(request: DirectMessageDeliveryRequest): DirectMessageAuthDecision {
  const principalSeat = request.principal?.verified === true ? request.principal.seat.trim() : '';
  if (!principalSeat) {
    return { ok: false, code: 'unauthenticated', reason: 'verified principal is required for agent direct-message delivery' };
  }

  if (request.binding === 'pty') {
    return {
      ok: false,
      code: 'pty-text-forbidden',
      reason: 'raw pty text injection onto agent panes is forbidden; use an authenticated direct-message binding',
    };
  }

  const ownerSeat = request.target.ownerSeat?.trim() ?? '';
  if (!ownerSeat) {
    return { ok: false, code: 'owner-unknown', reason: `pane ${request.target.pane} has unknown ownerSeat (fail-closed)` };
  }

  const shared = request.target.sharedWith?.includes(principalSeat) === true;
  if (principalSeat !== ownerSeat && !shared) {
    return {
      ok: false,
      code: 'owner-mismatch',
      reason: `pane ${request.target.pane} is owned by ${ownerSeat}, not ${principalSeat}`,
    };
  }

  if (request.target.paneKind !== 'agent' || request.target.shellTransitioning === true) {
    return {
      ok: false,
      code: 'shell-transitioning',
      reason: `pane ${request.target.pane} is in shell/transition state; agent direct-message delivery refused`,
    };
  }

  const parsed = parseWorkerMessageEnvelope(request.envelope);
  if (!parsed.ok) {
    return { ok: false, code: 'invalid-envelope', reason: parsed.reason };
  }
  if (parsed.envelope.from !== principalSeat) {
    return {
      ok: false,
      code: 'unauthenticated',
      reason: `envelope.from (${parsed.envelope.from}) does not match authenticated principal (${principalSeat})`,
    };
  }
  if (looksSecret(parsed.envelope.body)) {
    return { ok: false, code: 'secret-shaped-text', reason: 'direct-message body contains secret-shaped text' };
  }

  return {
    ok: true,
    principalSeat,
    ownerSeat,
    binding: request.binding,
    envelope: parsed.envelope,
  };
}

/** One binding adapter that delivers a validated frame and returns an honest consumption receipt. */
export interface DirectMessageBindingAdapter {
  readonly kind: Exclude<BindingKind, 'pty'>;
  deliver(frame: DirectMessageFrame, target: DirectMessageTargetPane): Promise<DirectMessageResult>;
}

/** Socket-backed binding adapter for `els-control-door` (or any binding backed by the worker tab's Unix socket). */
export function createSocketDirectMessageBinding(
  kind: Exclude<BindingKind, 'pty'> = 'els-control-door',
  opts: { readonly timeoutMs?: number } = {},
): DirectMessageBindingAdapter {
  return {
    kind,
    async deliver(frame, target) {
      if (!target.socketPath) {
        return { ok: false, code: 'delivery-failed', reason: `pane ${target.pane} has no direct-message socket` };
      }
      if (!target.authSecret || target.authSecret.trim().length === 0) {
        return { ok: false, code: 'unauthenticated', reason: `pane ${target.pane} has no per-tab direct-message authSecret` };
      }
      return sendDirectMessageOverSocket(target.socketPath, frame, {
        authSecret: target.authSecret,
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      });
    },
  };
}

/**
 * In-process binding adapter for non-socket bindings (e.g. `msg-store`, `acp`) that preserves the
 * identical NEXUS-MSG-ENVELOPE and explicit consumption receipt semantics.
 */
export function createConsumerDirectMessageBinding(
  kind: Exclude<BindingKind, 'pty'>,
  onConsume: (frame: DirectMessageFrame) => Promise<void> | void,
  now: () => number = () => Date.now(),
): DirectMessageBindingAdapter {
  return {
    kind,
    async deliver(frame) {
      try {
        await onConsume(frame);
        const receipt: DirectMessageReceipt = {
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
        return { ok: true, receipt };
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'binding consumer failed';
        return { ok: false, code: 'delivery-failed', reason };
      }
    },
  };
}

export interface DirectMessageChannelOpts {
  readonly bindings: readonly DirectMessageBindingAdapter[];
  readonly now?: () => number;
}

export interface DirectMessageChannel {
  deliver(request: DirectMessageDeliveryRequest): Promise<DirectMessageResult>;
}

/**
 * Authenticated direct-message router over registered bindings.
 * Every binding shares the exact same fail-closed gate (authorizeDirectMessage) and NEXUS-MSG-ENVELOPE
 * preservation + consumption receipt contract.
 */
export function createDirectMessageChannel(opts: DirectMessageChannelOpts): DirectMessageChannel {
  const now = opts.now ?? (() => Date.now());
  const byKind = new Map<BindingKind, DirectMessageBindingAdapter>();
  for (const adapter of opts.bindings) byKind.set(adapter.kind, adapter);
  let seq = 0;

  return {
    async deliver(request) {
      const auth = authorizeDirectMessage(request);
      if (!auth.ok) return auth;

      const adapter = byKind.get(auth.binding);
      if (!adapter) {
        return { ok: false, code: 'delivery-failed', reason: `binding ${auth.binding} is not registered` };
      }

      seq += 1;
      const frame: DirectMessageFrame = {
        op: 'direct-message',
        v: DIRECT_MESSAGE_PROTOCOL_VERSION,
        ws: request.target.ws,
        pane: request.target.pane,
        ownerSeat: auth.ownerSeat,
        seq,
        at: now(),
        binding: auth.binding,
        envelope: auth.envelope,
      };
      return adapter.deliver(frame, request.target);
    },
  };
}
