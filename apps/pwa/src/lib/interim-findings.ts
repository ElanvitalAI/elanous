// CHAT-SHOWS-FINDINGS-AND-GOES-ON — a long answer says what it has found and looks further in the same turn (src/llm/progress-note.ts asks for it).
// The findings stay on the screen while it goes on; a short «I will look at the file» between two tools stays folded, as before.
import type { ChatMessage } from './chat-message-types';

const FINDINGS_CHARS = 60; // not-policy: a line that only says what comes next is shorter

/** The part of the answer that just ended, when it says more than the next step. */
export function interimFindings(message: Pick<ChatMessage, 'text' | 'finalTextStart' | 'interimText'>, segmentStart: number | undefined): { interimText?: string } {
  const from = message.finalTextStart ?? 0;
  if (segmentStart === undefined || segmentStart <= from) return {};
  const ended = message.text.slice(from, segmentStart).trim();
  return ended.length >= FINDINGS_CHARS ? { interimText: ended } : {};
}
