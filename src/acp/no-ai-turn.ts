// CHAT-NO-AI-NOTICE — a chat turn on a computer with no AI connected failed with «응답 오류 · Internal error» (12-22 Windows run after
// setup continued without an AI). Only the runtime's own «no LLM provider» error (llm.ts NoLlmProviderAvailableError), while no
// route is usable (llm/usable-llm.ts), is answered with one plain sentence and where to connect. Any other failure, also on a
// computer without an AI (a full disk), is thrown on unchanged.
import { classNoticeLocale } from '../kit/compute-grant/class-ended.js';
import { debug } from '../debug/log.js';
import { resolveUsableLlm } from '../llm/usable-llm.js';

interface TurnLike { sessionId: string; userText: string; isAborted(): boolean; push(chunk: string): Promise<void> }

// A browser has no File menu, so the sentence itself is the way there: a link to the page that connects an AI.
const TEXT = {
  en: 'No AI is connected yet. Open [Connect an AI](/app/setup/), choose one, then send your message again. (In the Elanous app: File › Connect AI Subscription… · in a terminal: `eln ai`)',
  ko: '아직 연결된 AI 가 없습니다. [AI 연결하기](/app/setup/)를 눌러 하나를 고른 뒤 다시 보내 주세요. (엘라누스 앱에서는 메뉴 파일 › AI 구독 연결…, 영어 메뉴면 File › Connect AI Subscription… · 터미널에서는 `eln ai`)',
} as const;

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  'openai-codex': 'ChatGPT', 'acp:claude': 'Claude', 'acp:agy': 'Antigravity',
  openai: 'OpenAI', anthropic: 'Anthropic', grok: 'Grok', gemini: 'Gemini', openrouter: 'OpenRouter', local: 'local AI',
};

export function withNoAiNotice<T extends TurnLike>(run: (turn: T) => Promise<void>, opts: { usable?: () => boolean; route?: typeof resolveUsableLlm; machineLocale?: () => string | undefined; keep?: (sessionId: string, text: string) => void } = {}): (turn: T) => Promise<void> {
  const route = opts.route ?? resolveUsableLlm;
  const machineLocale = opts.machineLocale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale);
  return async (turn: T): Promise<void> => {
    try { await run(turn); } catch (err) {
      if ((err as Error | undefined)?.name !== 'NoLlmProviderAvailableError') throw err; // by name, as llm/judge-layer.ts does
      let connected = true;
      let provider: string | undefined;
      try {
        if (opts.usable) connected = opts.usable();
        else { const result = route(); connected = result.usable; provider = result.provider; }
      } catch { /* not known: keep the real error */ }
      if (turn.isAborted() || connected) throw err;
      try { debug.log('acp.turn', 'no-ai-connected', { sessionId: turn.sessionId }); } catch { /* observation */ }
      const locale = classNoticeLocale(turn.userText, process.env, machineLocale())?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
      const name = provider && PROVIDER_NAMES[provider];
      const prefix = name ? (locale === 'ko' ? `${name} 연결 또는 로그인이 필요합니다. ` : `${name} needs to be connected or signed in. `) : '';
      const text = prefix + TEXT[locale];
      opts.keep?.(turn.sessionId, text);
      await turn.push(text);
    }
  };
}
