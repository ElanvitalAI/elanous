import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import policy from '../../graphs/policies/chat-half-answer.yaml';
import { debug, redactSecretText } from '../debug/log.js';
import { answerFailureWords } from './turn-failure-words.js';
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

/** An answer that does not come over ACP (the first message of a new chat): what is written is kept while it is being written, so that a
 *  service that ends in the middle leaves it. The turn engine keeps the rest: `end` takes the snapshot away however the turn ended. */
export function keepWhileWriting(sessionId: string): { wrote(delta: string): void; failed(kind: string): void; end(): void } {
  const turnId = randomUUID(), startedAt = new Date().toISOString();
  let text = '', saved = '', known = false;
  const save = () => {
    if (text === saved) return;
    try {
      known ||= loadSession(sessionId) !== null; // without its history nothing could take the words back
      if (known) { write(sessionId, turnId, { startedAt, text, tools: [] }); saved = text; }
    } catch (error) { debug.log('acp.session', 'half-answer-write-failed', { sessionId, error: redactSecretText(String(error)) }, { level: 'error' }); }
  };
  const timer = setInterval(save, Number(policy.interval_ms));
  timer.unref?.();
  return {
    wrote(delta) { const first = !text; text += delta; if (first) save(); },
    failed(kind) { save(); keepFailed(sessionId, startedAt, kind); saved = ''; },
    end() { clearInterval(timer); if (saved) try { clear(sessionId); } catch { /* the next load decides */ } },
  };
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
export function recover(sessionId: string, failure?: string): HalfAnswerRead {
  const result = read(sessionId);
  if (result.kind !== 'found') return result;
  const session = loadSession(sessionId);
  if (!session) return { kind: 'error', message: 'Could not read the half answer: session history is missing' };
  const { answer } = result;
  if (!answerSaved(sessionId, answer.startedAt) && !session.messages.some(message => message.halfAnswer?.turnId === answer.turnId)) {
    appendMessage(sessionId, { role: 'assistant', content: answer.text || 'Try again', ts: new Date().toISOString(),
      halfAnswer: { turnId: answer.turnId, tools: answer.tools }, ...(failure ? { answerFailure: failure } : {}) });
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

/** FAILED-ANSWER-STAYS — a turn that failed while the service stays up. Nothing would say so when the conversation is read again: only the
 *  question stood there. The words already written stay as a half answer; without any, one line says that the answer did not come and why. */
export function keepFailed(sessionId: string, startedAt: string, kind: string): void {
  try {
    const result = read(sessionId);
    const turn = (loadSession(sessionId)?.messages ?? []).filter(m => typeof m.ts === 'string' && m.ts >= startedAt);
    const engineKept = turn.some(m => m.role === 'assistant' && m.content.trim() !== '' && !m.goalInterim);
    if (result.kind === 'found' && result.answer.text.trim() && !engineKept) { recover(sessionId, kind); return; }
    if (result.kind !== 'missing') clear(sessionId);
    if (!turn.some(m => m.role === 'user') || turn.some(m => m.answerFailure !== undefined || m.replyFailure || m.replyFinal === true)) return;
    appendMessage(sessionId, { role: 'assistant', content: answerFailureWords(kind, false), ts: new Date().toISOString(), replyFinal: false, replyFailure: true, answerFailure: kind });
  } catch (error) { debug.log('acp.session', 'failed-answer-keep-failed', { sessionId, error: redactSecretText(String(error)) }, { level: 'error' }); }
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
