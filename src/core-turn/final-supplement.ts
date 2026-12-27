// CHAT-ANSWER-WITHOUT-RAW-CHECK-LINES — the runtime adds «changed files · check command · FAIL …» after the model's answer. The live
// chat hid them, but the saved answer kept them, so a person who opened the conversation again read raw commands and errors.
// The tool calls and results of the turn stay in the history: the next turn knows as much as before.
import type { LLMMessage } from '../llm.js';

export interface FinalSupplement { readonly answer: string; readonly supplement: string; readonly finalText: string }

/** The same messages, the last answer without the supplement. Only an answer that is exactly `finalText` is touched. */
export function withoutFinalSupplement(messages: LLMMessage[], added: FinalSupplement | null): LLMMessage[] {
  const last = messages.map(message => message.role).lastIndexOf('assistant'), content = messages[last]?.content;
  if (!added?.supplement || content === undefined) return messages;
  const put = (next: LLMMessage['content']) => messages.map((message, index) => index === last ? { ...message, content: next } as LLMMessage : message);
  if (typeof content === 'string') return content === added.finalText ? put(added.answer) : messages;
  if (!Array.isArray(content)) return messages;
  const lastText = content.map(block => block.type === 'text').lastIndexOf(true);
  const block = content[lastText];
  if (block?.type === 'text' && block.text === added.finalText) {
    return put(content.map((part, index) => index === lastText ? { ...block, text: added.answer } : part));
  }
  if (content.map(block => block.type === 'text' ? block.text : '').join('') !== added.finalText) return messages;
  if (!added.finalText.startsWith(added.answer)) return messages;
  // Cut from the end only: text and tool calls before the notes keep their order and their words.
  let left = added.answer.length;
  return put(content.flatMap((block): Exclude<LLMMessage['content'], string> => {
    if (block.type !== 'text') return [block];
    const text = block.text.slice(0, left);
    left -= text.length;
    return text ? [{ ...block, text }] : [];
  }));
}

/** Keep the answer clean and attach the exact checks to the same saved turn. */
export function preserveFinalSupplement(messages: LLMMessage[], added: FinalSupplement | null): LLMMessage[] {
  const clean = withoutFinalSupplement(messages, added);
  if (clean === messages || !added?.supplement) return clean;
  const last = clean.map(message => message.role).lastIndexOf('assistant');
  return clean.map((message, index) => index === last
    ? { ...message, finalAnswerCheckText: added.supplement } : message);
}
