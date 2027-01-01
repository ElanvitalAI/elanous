// STOP-KEEPS-THE-WAITING-MESSAGES — Stop ends the running answer, and nothing that waited behind it starts by itself. The messages of
// the person stay in a list beside the conversation, on disk, until the person presses «Send» or «Remove» on each of them. This file
// reads nothing but its own list: the session store deletes the list together with the conversation.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export interface HeldMessage {
  /** The message id of the page that sent it, so that a page that asks again after a lost line is answered the same. */
  id: string;
  /** What the person typed, for the list. */
  text: string;
  /** When the person sent it. */
  at: number;
  /** What goes to the model, with its pictures. */
  prompt: unknown[];
  /** What the page said about it (`_meta.elanous`). */
  meta?: Record<string, unknown>;
  /** Its window does not know this list. It read a sentence, and may send the words again. */
  told?: true;
}

const fileOf = (root: string, sessionId: string): string => join(root, `${Buffer.from(sessionId).toString('base64url')}.held-messages.json`);
const isHeld = (row: unknown): row is HeldMessage => {
  const m = row as HeldMessage | null;
  return !!m && typeof m === 'object' && typeof m.id === 'string' && typeof m.text === 'string' && typeof m.at === 'number' && Array.isArray(m.prompt);
};

export function readHeld(root: string, sessionId: string): HeldMessage[] {
  let text: string;
  try { text = readFileSync(fileOf(root, sessionId), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('not a list');
  return rows.filter(isHeld);
}

export function writeHeld(root: string, sessionId: string, rows: readonly HeldMessage[]): void {
  if (!rows.length) { forgetHeld(root, [sessionId]); return; }
  const path = fileOf(root, sessionId), next = `${path}.${randomUUID()}.tmp`;
  mkdirSync(root, { recursive: true });
  try { writeFileSync(next, JSON.stringify(rows), { encoding: 'utf8', mode: 0o600 }); renameSync(next, path); } finally { rmSync(next, { force: true }); }
}

export function forgetHeld(root: string, sessionIds: Iterable<string>): void {
  for (const id of sessionIds) rmSync(fileOf(root, id), { force: true });
}

/** `rows` with `more`, in the order in which the person sent them. The same message is there once. */
export function addHeld(rows: readonly HeldMessage[], more: readonly HeldMessage[]): HeldMessage[] {
  const known = new Set(more.map((m) => m.id));
  return [...rows.filter((m) => !known.has(m.id)), ...more].sort((a, b) => a.at - b.at);
}

/** What a window reads whose program does not know the list (the phone app, a terminal, a page from before an update). */
export function heldSentence(text: string): string {
  return /[가-힣]/.test(text)
    ? '아직 보내지 않았습니다. 답변을 멈춰서 이 메시지는 기다리고 있습니다. 다시 보내거나, 엘라누스 앱의 채팅에서 «보내기»를 누르세요.'
    : 'Not sent yet. The answer was stopped, so this message waits. Send it again, or press «Send» beside it in the chat of the Elanous app.';
}
