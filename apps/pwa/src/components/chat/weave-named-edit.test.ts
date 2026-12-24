import { expect, test } from 'bun:test';
import { namedWeaveEdit, undoWeaveEdit } from './weave-named-edit';
import type { ChatMessage } from '@/lib/chat-message-types';

const messages = [{ blocks: [{ kind: 'weave_draft', draft: { draftId: 'a'.repeat(20), nodes: [{ id: 'send-1', label: 'Send' }, { id: 'send-2', label: 'Send' }] } }] }] as unknown as ChatMessage[];
test('named card refers to the latest visible draft without resolving duplicate names locally', () => {
  expect(namedWeaveEdit(messages, 'Make the Send card wait ten minutes')).toEqual({ request: 'Make the Send card wait ten minutes', draftId: 'a'.repeat(20), cardName: 'Send' });
  expect(namedWeaveEdit(messages, 'Make the sender card wait')).toBeNull();
  expect(namedWeaveEdit([], 'Make the Send card wait')).toBeNull();
  const special = [{ blocks: [{ kind: 'weave_draft', draft: { draftId: 'b'.repeat(20), nodes: [{ id: 'notify', label: 'Send (email)' }] } }] }] as unknown as ChatMessage[];
  expect(namedWeaveEdit(special, 'Make the Send (email) card wait')).toEqual({ request: 'Make the Send (email) card wait', draftId: 'b'.repeat(20), cardName: 'Send (email)' });
  expect(namedWeaveEdit(special, 'Make the Send email card wait')).toBeNull();
  const dotted = [{ blocks: [{ kind: 'weave_draft', draft: { draftId: 'c'.repeat(20), nodes: [{ id: 'notify', label: 'A.B' }] } }] }] as unknown as ChatMessage[];
  expect(namedWeaveEdit(dotted, 'Make the A.B card wait')?.cardName).toBe('A.B');
  expect(namedWeaveEdit(dotted, 'Make the AxB card wait')).toBeNull();
  for (const label of ['A[B', 'A]B', 'A\\B', 'A+B', 'A?B']) {
    const specialName = [{ blocks: [{ kind: 'weave_draft', draft: { draftId: 'd'.repeat(20), nodes: [{ id: 'n', label }] } }] }] as unknown as ChatMessage[];
    expect(namedWeaveEdit(specialName, `Make the ${label} card wait`)?.cardName).toBe(label);
    expect(namedWeaveEdit(specialName, 'Make the AxB card wait')).toBeNull();
  }
});

test('«undo» shows the draft before a card edit, and only right after that edit', () => {
  const draft = (draftId: string, edited?: true) => ({ id: draftId, blocks: [{ kind: 'weave_draft', ...(edited ? { edited } : {}), draft: { draftId, nodes: [] } }] });
  const edited = [draft('first'), draft('second', true)] as unknown as ChatMessage[];
  for (const word of ['undo', 'Undo.', 'back', 'no', '되돌려', '되돌려 줘', '되돌려줘.', '되돌려 주세요']) expect(undoWeaveEdit(edited, word)?.draft.draftId).toBe('first');
  for (const other of ['no, make it blue', '되돌려 받을 사람을 바꿔 줘', 'back it up']) expect(undoWeaveEdit(edited, other)).toBeNull();
  expect(undoWeaveEdit([...edited, { id: 'answer-3', text: 'Shall I send it?' } as ChatMessage], 'no')).toBeNull();
  expect(undoWeaveEdit(edited.slice(1), 'undo')).toBeNull();
  // A new draft that is not an edit of the one before it: «no» is an answer to it.
  expect(undoWeaveEdit([edited[0]!, draft('other')] as unknown as ChatMessage[], 'no')).toBeNull();
  expect(undoWeaveEdit([edited[0]!, { id: '3', text: 'No draft came back.', blocks: [] } as unknown as ChatMessage], 'undo')).toBeNull();
});
