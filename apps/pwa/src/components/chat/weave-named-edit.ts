import type { ChatBlock, ChatMessage } from '@/lib/chat-message-types';
import { isUndo } from '@/lib/undo-words';

/** A named card in the latest visible draft can be edited without asking the chat model to rediscover its id. */
export function namedWeaveEdit(messages: readonly ChatMessage[], request: string): { request: string; draftId: string; cardName: string } | null {
  const draft = [...messages].reverse().flatMap(message => [...(message.blocks ?? [])].reverse())
    .find(block => block.kind === 'weave_draft');
  if (!draft || draft.kind !== 'weave_draft') return null;
  const candidates = draft.draft.nodes.flatMap(node => [node.label, node.id]).filter((name): name is string => !!name?.trim());
  const names = [...new Set(candidates)].sort((a, b) => b.length - a.length);
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}\\s+card(?:$|[^\\p{L}\\p{N}_])`, 'iu').test(request)) {
      return { request, draftId: draft.draft.draftId, cardName: name };
    }
  }
  return null;
}

/** «undo» right after a card edit: the draft before that edit, shown again. Drafts are never rewritten, so nothing is lost by it.
 *  Only right after the edit: «no» anywhere else in a conversation is an answer to something. */
export function undoWeaveEdit(messages: readonly ChatMessage[], request: string): Extract<ChatBlock, { kind: 'weave_draft' }> | null {
  if (!isUndo(request) || !messages.at(-1)?.blocks?.some(block => block.kind === 'weave_draft' && block.edited)) return null;
  const before = messages.flatMap(message => message.blocks ?? []).filter(block => block.kind === 'weave_draft').at(-2);
  return before ? { kind: 'weave_draft', draft: before.draft } : null;
}
