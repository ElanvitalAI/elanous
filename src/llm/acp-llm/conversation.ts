// ACP-LLM-PR2-SESSION — «is this call the next turn of a conversation a session
// already holds?» A finished call records the key of (system · messages · its own
// answer); the next call computes the key of its messages up to the last
// assistant turn. Equal keys = continue that session and send only the new user
// turn(s), instead of a fresh session with the whole transcript.
//
// The key ignores what callers do not keep stable (tool-call ids, whitespace at
// the ends of text) and keeps what changes meaning (roles, text, tool names and
// arguments, tool results, media bytes). A miss is never wrong, only slower: the
// call falls back to a fresh session with the transcript.
import { createHash } from 'node:crypto';
import type { ContentBlock, LLMMessage } from '../../llm/types.js';

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function digest(data: string): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}

function canonBlock(block: ContentBlock): string {
  switch (block.type) {
    case 'text': return `t:${block.text.trim()}`;
    case 'image': case 'audio': case 'video': return `${block.type}:${digest(block.base64)}`;
    case 'tool_use': return `u:${block.name}:${stable(block.input)}`;
    case 'tool_result': {
      const body = typeof block.content === 'string' ? block.content.trim()
        : block.content.map((c) => (c.type === 'text' ? c.text.trim() : `image:${digest(c.base64)}`)).join('|');
      return `r:${block.isError ? 'e' : ''}:${body}`;
    }
  }
}

function canonMessage(m: LLMMessage): string {
  const body = typeof m.content === 'string' ? `t:${m.content.trim()}` : m.content.map(canonBlock).filter((p) => p !== 't:').join('\u0001');
  return `${m.role}\u0002${body}`;
}

/** Key of a conversation state: every message, system included, in order. */
export function conversationKey(messages: readonly LLMMessage[]): string {
  return createHash('sha256').update(messages.map(canonMessage).join('\u0003')).digest('hex').slice(0, 32);
}

/** Split a call's messages into «what a session may already hold» and «the new user turn(s)».
 *  Null when the call cannot continue a session: no earlier assistant turn, or the tail is not plain user input. */
export function splitForContinuation(messages: readonly LLMMessage[]): { prefixKey: string; tailFrom: number } | null {
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'assistant') { lastAssistant = i; break; }
  if (lastAssistant < 0) return null;
  const tail = messages.slice(lastAssistant + 1);
  if (!tail.length || tail.some((m) => m.role !== 'user' || (typeof m.content !== 'string' && m.content.some((b) => b.type === 'tool_result')))) return null;
  const nonSystemBefore = messages.slice(0, lastAssistant + 1).filter((m) => m.role !== 'system').length;
  return { prefixKey: conversationKey(messages.slice(0, lastAssistant + 1)), tailFrom: nonSystemBefore };
}
