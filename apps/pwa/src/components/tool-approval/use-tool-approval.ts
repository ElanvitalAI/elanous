'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AcpConnection } from '@/lib/daemon-client';
import { debugLog } from '@/lib/debug';
import { whereAsked } from '@/lib/finger-needed';
import { fingerAsk, phoneSigns, signOnPhone, stillGood, type FingerAsk, type FingerProof } from '@/lib/phone-finger';
import { ELANOUS_APPROVAL_ENDED_METHOD } from '@/lib/elanous-ask-extensions';
import { BROWSER_CHAT_APPROVAL_TIMEOUT_MS } from '@/lib/screen-words';

export type ApprovalChoice = 'allow_once' | 'allow_always' | 'reject_once';
export interface ToolApprovalRequest {
  sessionId: string;
  timeoutMs?: number | null;
  /** What the person called the tool server this call goes to. */
  serverName?: string;
  /** The server says a yes to this cannot be taken back; a page on a phone does not give it. */
  needsFinger?: true;
  /** What the finger signs. The computer sends it after a yes that needs one. */
  finger?: FingerAsk;
  /** What became of the yes just given: the computer has no finger key of this phone, or the signature did not count. */
  fingerSaid?: 'no-key' | 'again';
  /** What the call wants to do, as the computer saw it when it stopped it: one sentence in each language. */
  plain?: { en: string; ko: string };
  toolCall: { toolCallId: string; title: string; rawInput?: unknown };
  /** Several yeses are a question with several answers; each says its own name. */
  options: { optionId: string; kind: ApprovalChoice | 'reject_always'; name?: string }[];
}
export type ToolApprovalResponse =
  | { outcome: { outcome: 'selected'; optionId: string }; _meta?: { elanousFinger: FingerProof } }
  | { outcome: { outcome: 'cancelled' }; _meta?: { reason: 'timeout' } };

const SENTENCE = 400; // not-policy: a sentence with a path in it
function plainWords(raw: unknown): { en: string; ko: string } | null {
  const words = raw as { en?: unknown; ko?: unknown } | null | undefined;
  const one = (said: unknown): string => (typeof said === 'string' ? said.replace(/\p{C}+/gu, ' ').trim().slice(0, SENTENCE) : '');
  const en = one(words?.en), ko = one(words?.ko);
  return en && ko ? { en, ko } : null;
}

/** A yes that needs the finger is given here only inside the phone app that can sign it. */
export const answeredElsewhere = (request: ToolApprovalRequest): boolean => request.needsFinger === true && whereAsked().on === 'phone' && (request.fingerSaid === 'no-key' || !phoneSigns());
const signsHere = (request: ToolApprovalRequest): boolean => request.needsFinger === true && whereAsked().on === 'phone' && !answeredElsewhere(request);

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
      return { optionId: option.optionId, kind: option.kind as ToolApprovalRequest['options'][number]['kind'], ...(typeof option.name === 'string' && option.name.trim() ? { name: option.name.trim() } : {}) };
    });
    if (new Set(options.map((option) => option.optionId)).size !== options.length ||
        ['allow_always', 'reject_once', 'reject_always'].some((kind) => options.filter((option) => option.kind === kind).length > 1)) return null;
    // Two yeses that cannot be told apart are no question.
    const answers = options.filter((option) => option.kind === 'allow_once');
    if (answers.length > 1 && (answers.some((option) => !option.name) || new Set(answers.map((option) => option.name)).size !== answers.length)) return null;
    if (['allow_once', 'reject_once'].some((kind) => !options.some((option) => option.kind === kind))) return null;
    const plain = plainWords((request._meta as { elanousApprovalPlain?: unknown } | undefined)?.elanousApprovalPlain);
    const serverName = (request._meta as { elanousToolServer?: unknown } | undefined)?.elanousToolServer;
    return {
      sessionId: request.sessionId,
      ...(typeof serverName === 'string' && serverName ? { serverName } : {}),
      ...((request._meta as { elanousNeedsFinger?: unknown } | undefined)?.elanousNeedsFinger === true ? { needsFinger: true as const } : {}),
      ...((ask) => (ask ? { finger: ask } : {}))(fingerAsk((request._meta as { elanousFinger?: unknown } | undefined)?.elanousFinger)),
      ...(plain ? { plain } : {}),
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
  /** The yes on its way: pressed (the computer answers with what to sign), or signed. */
  const said = useRef<{ call: string; how: 'pressed' | 'signed' } | null>(null);
  const sign = useCallback((request: ToolApprovalRequest) => {
    const option = request.options.find((entry) => entry.kind === 'allow_once' && entry.optionId === request.finger?.answer); // the yes that was pressed, when there are several
    if (!request.finger || !option) return;
    void signOnPhone(request.finger).then((proof) => {
      if (!proof || pendingRef.current?.request !== request) return; // stopped: the question stays
      said.current = { call: request.toolCall.toolCallId, how: 'signed' };
      finish({ outcome: { outcome: 'selected', optionId: option.optionId }, _meta: { elanousFinger: proof } }, 'allow_once', request);
    });
  }, [finish]);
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
      const before = said.current?.call === request.toolCall.toolCallId ? said.current.how : null;
      said.current = null;
      if (before && !request.finger) request.fingerSaid = 'no-key'; else if (before === 'signed') request.fingerSaid = 'again';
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
        if (before === 'pressed' && signsHere(request)) sign(request);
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
  }, [acp, finish, interrupt, dismissInterrupted, sign]);

  useEffect(() => {
    if (pendingRef.current && pendingRef.current.request.sessionId !== sessionId) finish(cancelled, 'cancelled');
    if (interruptedRef.current?.sessionId !== sessionId) dismissInterrupted();
  }, [sessionId, finish, dismissInterrupted]);

  const choose = useCallback((request: ToolApprovalRequest, choice: ApprovalChoice, optionId?: string) => {
    if (pendingRef.current?.request !== request) return;
    const option = request.options.find((entry) => entry.kind === choice && (optionId === undefined || entry.optionId === optionId));
    if (!option || (choice !== 'reject_once' && answeredElsewhere(request))) return;
    if (choice !== 'reject_once' && signsHere(request)) {
      if (choice !== 'allow_once') return; // one finger is for one question
      if (request.finger?.answer === option.optionId && stillGood(request.finger)) return sign(request);
      said.current = { call: request.toolCall.toolCallId, how: 'pressed' };
    }
    finish({ outcome: { outcome: 'selected', optionId: option.optionId } }, choice, request);
  }, [finish, sign]);
  const cancel = useCallback((request: ToolApprovalRequest) => finish(cancelled, 'cancelled', request), [finish]);
  return { pendingRequest: pending?.request ?? null, interruptedRequest: interruptedRequest?.sessionId === sessionId ? interruptedRequest : null, receivedAt: pending?.receivedAt ?? 0, choose, cancel, interrupt, goOnWithout, dismissInterrupted };
}
