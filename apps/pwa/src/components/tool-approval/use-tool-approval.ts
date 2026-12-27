'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AcpConnection } from '@/lib/daemon-client';
import { debugLog } from '@/lib/debug';
import { ELANOUS_APPROVAL_ENDED_METHOD } from '@/lib/elanous-ask-extensions';
import { BROWSER_CHAT_APPROVAL_TIMEOUT_MS } from '@/lib/screen-words';

export type ApprovalChoice = 'allow_once' | 'allow_always' | 'reject_once';
export interface ToolApprovalRequest {
  sessionId: string;
  timeoutMs?: number | null;
  toolCall: { toolCallId: string; title: string; rawInput?: unknown };
  options: { optionId: string; kind: ApprovalChoice | 'reject_always' }[];
}
export type ToolApprovalResponse =
  | { outcome: { outcome: 'selected'; optionId: string } }
  | { outcome: { outcome: 'cancelled' }; _meta?: { reason: 'timeout' } };

const cancelled: ToolApprovalResponse = { outcome: { outcome: 'cancelled' } };
/** Silence is not a no: the daemon tells the assistant which one it was. */
const timedOut: ToolApprovalResponse = { ...cancelled, _meta: { reason: 'timeout' } };
const choices = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];
// The ACP payload supplies only a display title, not an authenticated tool identity.
// Never persist or log that title: it may contain the command or file arguments.
const telemetryTool = 'unverified';

function parseRequest(value: unknown): ToolApprovalRequest | null {
  try {
    if (!value || typeof value !== 'object') return null;
    const request = value as Record<string, unknown>;
    const toolCall = request.toolCall;
    if (!toolCall || typeof toolCall !== 'object') return null;
    const tool = toolCall as Record<string, unknown>;
    if (typeof request.sessionId !== 'string' || !request.sessionId ||
        typeof tool.toolCallId !== 'string' || !tool.toolCallId ||
        typeof tool.title !== 'string' || !tool.title ||
        !Array.isArray(request.options)) return null;
    const options: ToolApprovalRequest['options'] = request.options.map((value: unknown) => {
      if (!value || typeof value !== 'object') throw new Error('invalid option');
      const option = value as Record<string, unknown>;
      if (typeof option.optionId !== 'string' || !option.optionId ||
          typeof option.kind !== 'string' || !choices.includes(option.kind)) throw new Error('invalid option');
      return { optionId: option.optionId, kind: option.kind as ToolApprovalRequest['options'][number]['kind'] };
    });
    if (new Set(options.map((option) => option.optionId)).size !== options.length ||
        new Set(options.map((option) => option.kind)).size !== options.length) return null;
    if (['allow_once', 'reject_once'].some((kind) => !options.some((option) => option.kind === kind))) return null;
    return {
      sessionId: request.sessionId,
      timeoutMs: (() => {
        const ms = (request._meta as { elanousApprovalTimeoutMs?: unknown } | undefined)?.elanousApprovalTimeoutMs;
        return ms === null ? null : typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : BROWSER_CHAT_APPROVAL_TIMEOUT_MS;
      })(),
      toolCall: {
        toolCallId: tool.toolCallId as string,
        title: tool.title as string,
        ...(tool.rawInput !== undefined ? { rawInput: tool.rawInput } : {}),
      },
      options,
    };
  } catch {
    return null;
  }
}

interface Pending {
  request: ToolApprovalRequest;
  receivedAt: number;
  resolve: (result: ToolApprovalResponse) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export function useToolApproval({ acp, sessionId }: { acp: AcpConnection | null; sessionId: string | null }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [interruptedRequest, setInterruptedRequest] = useState<ToolApprovalRequest | null>(null);
  const interruptedRef = useRef<ToolApprovalRequest | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const activeSession = useRef(sessionId);
  activeSession.current = sessionId;

  const finish = useCallback((result: ToolApprovalResponse, choice: ApprovalChoice | 'cancelled', displayed?: ToolApprovalRequest) => {
    const current = pendingRef.current;
    if (!current || (displayed && current.request !== displayed)) return;
    pendingRef.current = null;
    if (current.timer !== null) clearTimeout(current.timer);
    setPending(null);
    debugLog(`pwa.tool-approval.${choice === 'cancelled' ? 'cancelled' : 'decided'}`, { tool: telemetryTool, choice });
    current.resolve(result);
  }, []);

  const interrupt = useCallback((request: ToolApprovalRequest) => {
    if (pendingRef.current?.request !== request) return;
    interruptedRef.current = request;
    setInterruptedRequest(request);
    finish(cancelled, 'cancelled', request);
  }, [finish]);
  // The person went on without this question («Continue»): when its work is still waiting at the reconnect, it is not asked again,
  // or one press would run the old work beside the new.
  const passedOver = useRef(new Set<string>());
  const goOnWithout = useCallback(() => {
    const left = interruptedRef.current;
    if (!left) return false;
    passedOver.current.add(left.toolCall.toolCallId);
    interruptedRef.current = null;
    setInterruptedRequest(null);
    return true;
  }, []);
  const dismissInterrupted = useCallback(() => {
    const existed = interruptedRef.current !== null;
    interruptedRef.current = null;
    setInterruptedRequest(null);
    return existed;
  }, []);

  useEffect(() => {
    if (!acp) return;
    const offRequest = acp.onRequest('session/request_permission', (params) => {
      const request = parseRequest(params);
      if (!request || request.sessionId !== activeSession.current) {
        debugLog('pwa.tool-approval.cancelled', { tool: telemetryTool, choice: 'cancelled' });
        return cancelled;
      }
      if (passedOver.current.delete(request.toolCall.toolCallId)) return cancelled;
      debugLog('pwa.tool-approval.requested', { tool: telemetryTool, choice: null });
      dismissInterrupted();
      finish(cancelled, 'cancelled');
      return new Promise<ToolApprovalResponse>((resolve) => {
        const next: Pending = {
          request, receivedAt: Date.now(), resolve,
          // Expire unanswered bounded approvals so the waiting assistant can continue; null means no deadline.
          timer: request.timeoutMs === null ? null : setTimeout(() => {
            if (pendingRef.current === next) finish(timedOut, 'cancelled');
          }, request.timeoutMs ?? BROWSER_CHAT_APPROVAL_TIMEOUT_MS),
        };
        pendingRef.current = next;
        setPending(next);
      });
    });
    const offState = typeof acp.onState === 'function' ? acp.onState((state) => {
      if (state === 'CLOSED' || state === 'FAILED') {
        const current = pendingRef.current?.request;
        if (current?.timeoutMs === null) interrupt(current);
        else finish(cancelled, 'cancelled');
      }
    }) : () => {};
    const offEnded = typeof acp.onAny === 'function' ? acp.onAny((frame) => {
      if (frame.method !== ELANOUS_APPROVAL_ENDED_METHOD || frame.id !== undefined) return;
      const ended = frame.params as { sessionId?: unknown; toolCallId?: unknown } | null;
      const same = (request?: ToolApprovalRequest | null) => !!request && request.sessionId === ended?.sessionId && request.toolCall.toolCallId === ended?.toolCallId;
      if (same(pendingRef.current?.request)) finish(cancelled, 'cancelled');
    }) : () => {};
    return () => {
      offRequest();
      offEnded();
      offState();
      finish(cancelled, 'cancelled');
    };
  }, [acp, finish, interrupt, dismissInterrupted]);

  useEffect(() => {
    if (pendingRef.current && pendingRef.current.request.sessionId !== sessionId) finish(cancelled, 'cancelled');
    if (interruptedRef.current?.sessionId !== sessionId) dismissInterrupted();
  }, [sessionId, finish, dismissInterrupted]);

  const choose = useCallback((request: ToolApprovalRequest, choice: ApprovalChoice) => {
    if (pendingRef.current?.request !== request) return;
    const option = request.options.find((entry) => entry.kind === choice);
    if (!option) return;
    finish({ outcome: { outcome: 'selected', optionId: option.optionId } }, choice, request);
  }, [finish]);
  const cancel = useCallback((request: ToolApprovalRequest) => finish(cancelled, 'cancelled', request), [finish]);
  return { pendingRequest: pending?.request ?? null, interruptedRequest: interruptedRequest?.sessionId === sessionId ? interruptedRequest : null, receivedAt: pending?.receivedAt ?? 0, choose, cancel, interrupt, goOnWithout, dismissInterrupted };
}
