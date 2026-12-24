import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appendMessage, loadSession, sessionRoot, type SerializedMessage } from '../session/index.js';

export type HalfAnswer = { sessionId: string; turnId: string; /** When the turn began. */ startedAt?: string; text: string; tools: Array<{ id: string; name: string; state: string }> };
export type HalfAnswerRead = { kind: 'found'; answer: HalfAnswer } | { kind: 'missing' } | { kind: 'error'; message: string };

/** Sidecar names encode the session ID to prevent path traversal. */
export function halfAnswerPath(sessionId: string, root = sessionRoot()): string {
  return join(root, `${Buffer.from(sessionId).toString('base64url')}.half-answer.json`);
}

export function write(sessionId: string, turnId: string, value: Pick<HalfAnswer, 'text' | 'tools' | 'startedAt'>): void {
  const root = sessionRoot();
  mkdirSync(root, { recursive: true });
  const path = halfAnswerPath(sessionId, root);
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ sessionId, turnId, ...value }), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    try { unlinkSync(tmp); } catch { /* renamed or already removed */ }
  }
}

export function clear(sessionId: string): void {
  try { unlinkSync(halfAnswerPath(sessionId)); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** The turn's whole answer is already in the history: the turn engine marks it as final. Its words can differ from the streamed ones
 *  (what was said before a tool is streamed but is not part of the final answer), so words are not compared. */
export function answerSaved(sessionId: string, startedAt: string | undefined, turnEnded = false): boolean {
  if (!startedAt) return false;
  // Not every writer marks the final answer (the app's own turns do not). Such a row counts only when the turn is known to have ended by itself:
  // after a restart it could also be an answer that was cut while closing.
  const isWhole = (m: SerializedMessage) => m.replyFinal === true
    || (turnEnded && m.replyFinal === undefined && !m.goalInterim && !m.replyFailure && !m.halfAnswer);
  return loadSession(sessionId)?.messages.some(m => m.role === 'assistant' && isWhole(m) && typeof m.ts === 'string' && m.ts >= startedAt) === true;
}

/** Persist first, then clear. The turn marker closes the crash window between those operations. */
export function recover(sessionId: string): HalfAnswerRead {
  const result = read(sessionId);
  if (result.kind !== 'found') return result;
  const session = loadSession(sessionId);
  if (!session) return { kind: 'error', message: 'Could not read the half answer: session history is missing' };
  const { answer } = result;
  if (!answerSaved(sessionId, answer.startedAt) && !session.messages.some(message => message.halfAnswer?.turnId === answer.turnId)) {
    appendMessage(sessionId, { role: 'assistant', content: answer.text || 'Try again', ts: new Date().toISOString(),
      halfAnswer: { turnId: answer.turnId, tools: answer.tools } });
  }
  clear(sessionId);
  return result;
}

/** The person pressed stop while the service stays up: nothing will reload this session, and the next turn would overwrite the snapshot,
 *  so the words already on the screen go into the history now. A turn engine that saved what it had written is left alone. */
export function keepStopped(sessionId: string, startedAt: string): HalfAnswerRead {
  const engineKept = loadSession(sessionId)?.messages.some(m => m.role === 'assistant' && m.content.trim() !== '' && !m.halfAnswer
    && typeof m.ts === 'string' && m.ts >= startedAt) === true;
  const result = read(sessionId);
  if (engineKept || (result.kind === 'found' && !result.answer.text.trim())) { clear(sessionId); return { kind: 'missing' }; }
  return result.kind === 'found' ? recover(sessionId) : result;
}

export function read(sessionId: string): HalfAnswerRead {
  try {
    const answer: unknown = JSON.parse(readFileSync(halfAnswerPath(sessionId), 'utf8'));
    if (!answer || typeof answer !== 'object') throw new Error('invalid record');
    const a = answer as HalfAnswer;
    if (a.sessionId !== sessionId || typeof a.turnId !== 'string' || typeof a.text !== 'string' || !Array.isArray(a.tools)
      || (a.startedAt !== undefined && typeof a.startedAt !== 'string')
      || !a.tools.every(t => t && typeof t.id === 'string' && typeof t.name === 'string' && typeof t.state === 'string')) throw new Error('invalid record');
    return { kind: 'found', answer: a };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'error', message: `Could not read the half answer: ${err instanceof Error ? err.message : String(err)}` };
  }
}
