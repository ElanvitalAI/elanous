import type { ChatMessage } from './chat-message-types';

const STORAGE_KEY = 'elanous.pwa.pendingSideAnswers';

interface PendingSideAnswer {
  id: string;
  sessionId: string;
  text: string;
  timestamp: number;
}

function readPending(): PendingSideAnswer[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((row): row is PendingSideAnswer => row !== null && typeof row === 'object'
      && typeof row.id === 'string' && typeof row.sessionId === 'string'
      && typeof row.text === 'string' && row.text.trim() !== ''
      && typeof row.timestamp === 'number' && Number.isFinite(row.timestamp));
  } catch { return []; }
}

function writePending(rows: readonly PendingSideAnswer[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (rows.length === 0) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch { /* session storage is only a reload handoff; the server remains authoritative. */ }
}

export function rememberPendingSideAnswer(sessionId: string, answer: ChatMessage): void {
  const rows = readPending().filter((row) => !(row.sessionId === sessionId && row.text === answer.text));
  rows.push({ id: answer.id, sessionId, text: answer.text, timestamp: answer.timestamp });
  writePending(rows);
}

export function forgetPendingSideAnswer(sessionId: string, text: string): void {
  writePending(readPending().filter((row) => !(row.sessionId === sessionId && row.text === text)));
}

export function restorePendingSideAnswers(sessionId: string, persisted: readonly string[], now = Date.now()): ChatMessage[] {
  const stored = new Set(persisted);
  const rows = readPending();
  writePending(rows.filter((row) => row.sessionId !== sessionId || !stored.has(row.text)));
  return rows.filter((row) => row.sessionId === sessionId && !stored.has(row.text))
    .map((row) => ({ id: row.id, role: 'assistant' as const, text: row.text, timestamp: row.timestamp || now }));
}
