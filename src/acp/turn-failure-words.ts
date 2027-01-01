// CHAT-FAILED-ANSWER-SAYS-WHY — why an answer did not come and what the person can do, for the page and for the service's own turns
// (an Automation that failed while nobody was there). Pure: no node imports. Never an address, a number or raw error text.
export const TURN_FAILURE_KINDS = ['not-open', 'code-not-allowed', 'code-spent', 'code-ended', 'not-allowed', 'spent', 'sign-in', 'busy', 'offline', 'too-long', 'blocked', 'unknown'] as const;
export type TurnFailureKind = typeof TURN_FAILURE_KINDS[number];

const WORDS: Readonly<Record<TurnFailureKind, readonly [en: string, ko: string]>> = {
  'not-open': ['The code you entered is not open yet. Try again when it opens.', '입력한 코드는 아직 열리지 않았습니다. 열리는 시각에 다시 해 보세요.'],
  'code-not-allowed': ['Your code does not work here yet. Ask the person who gave you the code, or connect your own AI in Settings.', '입력한 코드로는 여기서 아직 쓸 수 없습니다. 코드를 준 분에게 물어보거나, 설정에서 내 AI 를 연결하세요.'],
  'code-spent': ['The allowance of your code is used up. Ask the person who gave you the code, or connect your own AI in Settings.', '입력한 코드의 사용량을 다 썼습니다. 코드를 준 분에게 물어보거나, 설정에서 내 AI 를 연결하세요.'],
  'code-ended': ['Your code has ended. Ask the person who gave you the code for a new one, or connect your own AI in Settings.', '입력한 코드가 끝났습니다. 코드를 준 분에게 새 코드를 받거나, 설정에서 내 AI 를 연결하세요.'],
  'not-allowed': ['The connected AI cannot be used for this. Choose another model, or connect another AI in Settings.', '지금 연결된 AI 로는 이 일을 할 수 없습니다. 다른 모델을 고르거나, 설정에서 다른 AI 를 연결하세요.'],
  spent: ['The connected AI has no allowance left. Wait until it renews, or connect another AI in Settings.', '연결된 AI 의 사용량을 다 썼습니다. 다시 채워질 때까지 기다리거나, 설정에서 다른 AI 를 연결하세요.'],
  'sign-in': ['The connection to your AI has ended. Connect it again in Settings, then send your message again.', 'AI 연결이 끊겼습니다. 설정에서 다시 연결한 뒤 메시지를 다시 보내세요.'],
  busy: ['The AI is busy right now. Try again in a moment.', 'AI 가 지금 바쁩니다. 잠시 뒤 다시 보내세요.'],
  offline: ['The AI could not be reached. Check your internet connection, then try again.', 'AI 에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 보내세요.'],
  'too-long': ['This chat has become too long for the AI. Start a new chat.', '대화가 너무 길어져 AI 가 읽지 못합니다. 새 대화를 시작하세요.'],
  blocked: ['The AI did not answer this request. Try saying it another way.', 'AI 가 이 요청에는 답하지 않았습니다. 다르게 말해 보세요.'],
  unknown: ['The answer could not be made. Send it again. If it keeps failing, connect another AI in Settings.', '답을 만들지 못했습니다. 다시 보내 보세요. 계속 안 되면 설정에서 다른 AI 를 연결하세요.'],
};

export function answerFailureWords(kind: string | undefined, korean: boolean): string {
  return WORDS[kind !== undefined && Object.hasOwn(WORDS, kind) ? kind as TurnFailureKind : 'unknown'][korean ? 1 : 0];
}

/** The kind a failed request carries (`error.data.failure`), if it has one. */
export function failureKindOf(error: unknown): string | undefined {
  const kind = (error as { data?: { failure?: unknown } } | null | undefined)?.data?.failure;
  return typeof kind === 'string' ? kind : undefined;
}
