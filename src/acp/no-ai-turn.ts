// CHAT-NO-AI-NOTICE — a chat turn on a computer with no AI connected failed with «응답 오류 · Internal error» (12-22 Windows run after
// setup continued without an AI). Only the runtime's own «no LLM provider» error (llm.ts NoLlmProviderAvailableError), while no
// route is usable (llm/usable-llm.ts), is answered with one plain sentence and where to connect. Any other failure, also on a
// computer without an AI (a full disk), is thrown on unchanged.
import { classNoticeLocale } from '../kit/compute-grant/class-ended.js';
import { debug } from '../debug/log.js';
import { resolveUsableLlm } from '../llm/usable-llm.js';

interface TurnLike { sessionId: string; userText: string; isAborted(): boolean; push(chunk: string): Promise<void> }

const TEXT = {
  en: 'No AI is connected yet. In the Elanous app, choose File › Connect AI Subscription… (in a terminal: `eln ai`), then send your message again.',
  ko: '연결된 AI 가 없습니다. Elanous 앱의 메뉴 파일 › AI 구독 연결… (File › Connect AI Subscription…) 에서 AI 를 연결한 뒤 다시 보내 주세요. (터미널에서는 `eln ai`)',
} as const;

export function withNoAiNotice<T extends TurnLike>(run: (turn: T) => Promise<void>, opts: { usable?: () => boolean; machineLocale?: () => string | undefined } = {}): (turn: T) => Promise<void> {
  const usable = opts.usable ?? (() => resolveUsableLlm().usable);
  const machineLocale = opts.machineLocale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale);
  return async (turn: T): Promise<void> => {
    try { await run(turn); } catch (err) {
      if ((err as Error | undefined)?.name !== 'NoLlmProviderAvailableError') throw err; // by name, as llm/judge-layer.ts does
      let connected = true;
      try { connected = usable(); } catch { /* not known: keep the real error */ }
      if (turn.isAborted() || connected) throw err;
      try { debug.log('acp.turn', 'no-ai-connected', { sessionId: turn.sessionId }); } catch { /* observation */ }
      await turn.push(TEXT[classNoticeLocale(turn.userText, process.env, machineLocale())?.toLowerCase().startsWith('ko') ? 'ko' : 'en']);
    }
  };
}
