import type {
  ConfirmChannel,
  ConfirmRequest,
  HitlAnswer,
} from '../../hitl/confirm';
import type { QuestionChannel } from '../../hitl/question';
import type { AskUserQuestionRequest, AskUserQuestionResult } from '../../ask-user-question/types';

export interface AppPhonePrompt {
  requestId: string;
  kind: 'confirmation' | 'question';
  lockScreen: { title: 'Elanous asks'; body: 'Open Elanous to answer' };
  prompt: string;
  detail?: string;
  yesLabel?: string;
  noLabel?: string;
  options?: string[];
  header?: string;
  /** The questions as they were asked, with what each answer means. */
  questions?: AskUserQuestionRequest['questions'];
  /** Said by the program that asks. Not said = it cannot be taken back, and the yes needs the finger. */
  reversible?: boolean;
}

export interface AppPhoneConfirmationAnswer {
  answer: HitlAnswer;
  authToken?: string;
}

export interface AppPhoneTransport {
  available(): boolean;
  ring(prompt: AppPhonePrompt): Promise<void> | void;
  awaitConfirmation(requestId: string): Promise<AppPhoneConfirmationAnswer | null>;
  awaitQuestion(requestId: string): Promise<AskUserQuestionResult | null>;
  withdraw(requestId: string): Promise<void> | void;
}

export function ownerRequest(value: { agentKind?: string; asksOwner?: boolean; callsOwnPhones?: boolean }): boolean {
  if (value.asksOwner === false || value.callsOwnPhones === false) return false;
  const kind = value.agentKind?.toLowerCase();
  return kind !== 'seat' && kind !== 'seat-agent' && kind !== 'seat_request';
}

/** A person who walks looks at the phone minutes later (12-30: 103 s until the first question was opened). */
export const PHONE_WAITS_MS = 600_000; // not-policy: how long a person needs, not a limit of the computer

export function createAppPhoneConfirmChannel(transport: AppPhoneTransport): ConfirmChannel {
  const tokens = new Map<string, string>();
  const activeRequestIds = new Set<string>();
  let lastRequestId: string | undefined;
  return {
    name: 'phone',
    canRingPhone: req => transport.available() && ownerRequest(req),
    waitsMs: (req) => (transport.available() && ownerRequest(req)
      ? Math.min(28_800_000, Number.isFinite(req.phoneWaitMs) && req.phoneWaitMs! > 0 ? req.phoneWaitMs! : 1_800_000) // not-policy: eight-hour cap and thirty-minute default for phone confirmations
      : undefined),
    async request(req: ConfirmRequest): Promise<HitlAnswer | null> {
      if (!transport.available() || !ownerRequest(req)) return null;
      const requestId = req.requestId ?? `confirmation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      lastRequestId = requestId;
      activeRequestIds.add(requestId);
      await transport.ring({
        requestId,
        kind: 'confirmation',
        lockScreen: { title: 'Elanous asks', body: 'Open Elanous to answer' },
        prompt: req.prompt,
        detail: req.detail,
        header: req.header,
        reversible: req.reversible,
        yesLabel: req.yesLabel,
        noLabel: req.noLabel,
      });
      // A competing answer can arrive while delivery is still in flight.
      // Withdraw again after delivery so a late ring cannot leave a stale notice.
      if (!activeRequestIds.has(requestId)) {
        await transport.withdraw(requestId);
        return null;
      }
      const answer = await transport.awaitConfirmation(requestId);
      activeRequestIds.delete(requestId);
      if (!answer) return null;
      if (answer.authToken) tokens.set(requestId, answer.authToken);
      return answer.answer;
    },
    authToken(req: ConfirmRequest): string | null {
      if (!req.requestId) return null;
      const token = tokens.get(req.requestId) ?? null;
      tokens.delete(req.requestId);
      return token;
    },
    async cancel(_resolution, requestId): Promise<void> {
      const target = requestId ?? lastRequestId;
      if (target) {
        tokens.delete(target);
        activeRequestIds.delete(target);
        await transport.withdraw(target);
      }
    },
  };
}

export function createAppPhoneQuestionChannel(transport: AppPhoneTransport): QuestionChannel {
  const activeRequestIds = new Set<string>();
  return {
    name: 'phone',
    waitsMs: (req) => (transport.available() && ownerRequest(req) ? PHONE_WAITS_MS : undefined),
    async ask(req: AskUserQuestionRequest): Promise<AskUserQuestionResult | null> {
      if (!transport.available() || !ownerRequest(req)) return null;
      const requestId = req.requestId ?? req.runId ?? `question-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      activeRequestIds.add(requestId);
      await transport.ring({
        requestId,
        kind: 'question',
        lockScreen: { title: 'Elanous asks', body: 'Open Elanous to answer' },
        prompt: req.questions.map((question) => question.question).join('\n'),
        options: req.questions.flatMap((question) => question.options.map((option) => option.label)),
        questions: req.questions,
        reversible: req.questions.every((question) => question.impact === 'low'),
      });
      if (!activeRequestIds.has(requestId)) {
        await transport.withdraw(requestId);
        return null;
      }
      const answer = await transport.awaitQuestion(requestId);
      activeRequestIds.delete(requestId);
      return answer;
    },
    async cancel(requestId): Promise<void> {
      if (requestId && activeRequestIds.has(requestId)) {
        activeRequestIds.delete(requestId);
        await transport.withdraw(requestId);
      }
    },
  };
}
