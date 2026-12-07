import type { StreamWithToolsHandlers } from '../llm.js';
import { appendUnverifiedNumberWarning } from '../research/market-evidence.js';

export type TurnCompletion = Parameters<NonNullable<StreamWithToolsHandlers['onTurnComplete']>>[0];

export function createStagedHandlers(handlers: StreamWithToolsHandlers) {
  let text = '';
  let completion: TurnCompletion | undefined;
  return {
    handlers: {
      ...handlers,
      onText: (_delta: string, full: string) => { text = full; },
      onTurnComplete: (messages: TurnCompletion) => { completion = messages; },
    } satisfies StreamWithToolsHandlers,
    text: () => text,
    completion: () => completion,
  };
}

function commitCompletion(
  messages: TurnCompletion | undefined,
  handlers: StreamWithToolsHandlers,
  setFinalPhaseAnswer: (value: boolean) => void,
): void {
  if (!messages) return;
  const lastAssistant = [...messages].reverse().find(message => message.role === 'assistant');
  setFinalPhaseAnswer(lastAssistant?.phase === 'final_answer');
  handlers.onTurnComplete?.(messages);
}

export function commitProvisionalTurn(
  messages: TurnCompletion | undefined,
  handlers: StreamWithToolsHandlers,
  setFinalPhaseAnswer: (value: boolean) => void,
): void {
  commitCompletion(messages, handlers, setFinalPhaseAnswer);
}

export function applyMarketFinalEvidence(text: string, marketData: { evidenceTexts: string[]; summary?: string } | undefined): string {
  const checked = appendUnverifiedNumberWarning(text, marketData?.evidenceTexts);
  return marketData?.summary && !checked.includes(marketData.summary)
    ? `${checked.trimEnd()}\n\n${marketData.summary}` : checked;
}

export function completionWithFinalText(messages: TurnCompletion | undefined, text: string): TurnCompletion {
  const completed = [...(messages ?? [])];
  let lastAssistant = -1;
  for (let index = completed.length - 1; index >= 0; index -= 1) {
    if (completed[index]?.role === 'assistant') { lastAssistant = index; break; }
  }
  if (lastAssistant < 0) {
    completed.push({ role: 'assistant', content: text, phase: 'final_answer' });
  } else {
    const previous = completed[lastAssistant]!;
    let content: typeof previous.content;
    if (typeof previous.content === 'string') {
      content = text;
    } else {
      let lastText = -1;
      for (let index = previous.content.length - 1; index >= 0; index -= 1) {
        if (previous.content[index]?.type === 'text') { lastText = index; break; }
      }
      if (lastText < 0) {
        // A tool-only assistant message must stay paired with its tool result;
        // the synthesized prose is a separate final answer message.
        completed.push({ role: 'assistant', content: text, phase: 'final_answer' });
        return completed;
      }
      content = previous.content.map((block, index) => index === lastText && block.type === 'text'
        ? { ...block, text }
        : block);
    }
    completed[lastAssistant] = {
      ...previous, content, phase: 'final_answer',
    };
  }
  return completed;
}

function commitStagedTurn(
  messages: TurnCompletion | undefined,
  handlers: StreamWithToolsHandlers,
  text: string,
  replaceVisibleText: boolean,
  setFinalPhaseAnswer: (value: boolean) => void,
  onReplaceText?: (fullText: string) => void,
): void {
  // Replacement must reach the stream bridge before completion: ACP tracks the
  // visible tail in `onReplaceText` so its completion callback will not emit the
  // same synthesized answer a second time.
  if (replaceVisibleText && text) onReplaceText?.(text);
  commitCompletion(messages, handlers, setFinalPhaseAnswer);
}

/** When the citation guard changed the synthesized text, commit that text rather than the raw staged reply. */
export function withGuardedCompletion(
  staged: ReturnType<typeof createStagedHandlers>,
  changed: boolean,
  finalText: string,
): ReturnType<typeof createStagedHandlers> {
  if (!changed) return staged;
  return { ...staged, completion: () => { const raw = staged.completion(); return raw ? completionWithFinalText(raw, finalText) : undefined; } };
}

export function commitSynthesizedTurn(
  staged: ReturnType<typeof createStagedHandlers>,
  fallbackMessages: TurnCompletion | undefined,
  handlers: StreamWithToolsHandlers,
  finalText: string,
  provisionalText: string,
  setFinalPhaseAnswer: (value: boolean) => void,
  onReplaceText?: (fullText: string) => void,
): void {
  const completion = staged.completion() ?? completionWithFinalText(fallbackMessages, finalText);
  commitStagedTurn(completion, handlers, finalText, finalText !== provisionalText,
    setFinalPhaseAnswer, onReplaceText);
}
