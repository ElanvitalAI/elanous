/**
 * sessionId management — localStorage default + URL ?session= override.
 * Mirrors PR #1555 sticky REPL semantics: stable per browser, with explicit
 * fork (:fork meta-command) producing a fresh id.
 */

import { chatChosen, noteStart } from './chat-start';

const STORAGE_KEY = 'elanous.daemon.sessionId';

// 출처: #39459 JUD HOLD #123572(OP #123577) · OP 결정 #123699 — 폴백 난수 원천. 이 id 는
// seat-ask 응답 조회·ack 분리 키(x-seat-ask-client) 겸 회원 session owner 로도 쓰여 추측
// 가능하면 안 된다. 예전 Math.random 8자는 추측 가능이라 폐기 — crypto.getRandomValues 는
// 비보안(insecure) 원점에도 있으므로 64bit(8바이트 hex 16자)를 쓴다(#123699) — 기존 정책
// 정규식 {1,16}(회원 sessionId · SEAT_ASK_CLIENT_ID)을 그대로 통과한다(서버 변경 0).
// Math.random 은 0번(#123699): crypto 부재(SSR 모양)면 throw — 상위 렌더는
// ChatErrorBoundary(#39459)가 잡는다.
function fallbackRandomHex64(): string {
  const bytes = new Uint8Array(8); // 64bit → hex 16자(OP #123699)
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateSessionId(): string {
  // crypto.randomUUID exists in modern browsers + Node 20+.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback(insecure 원점 등): s-<ts36>-<hex64> — 64bit crypto 난수(HOLD #123572 · OP #123699).
  return `s-${Date.now().toString(36)}-${fallbackRandomHex64()}`;
}

export function loadSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  // URL override wins (e.g. ?session=abc-123 in href).
  const fromUrl = new URLSearchParams(window.location.search).get('session');
  if (fromUrl) {
    chatChosen(localStorage);
    localStorage.setItem(STORAGE_KEY, fromUrl);
    return fromUrl;
  }
  return localStorage.getItem(STORAGE_KEY);
}

// DESKTOP-PROJECT-CHAT-BIND — `/chat?project=<id>` talks in a conversation of its own per project, remembered here,
// so opening a project's chat never re-binds the person's current general conversation to that project.
const PROJECT_SESSION_KEY_PREFIX = 'elanous.daemon.projectSession.';

/** DESKTOP-PROJECT-CHATS — where the open conversation of a project (or, without one, the general slot) is remembered. */
export function sessionSlotKey(projectId?: string | null): string {
  return projectId ? PROJECT_SESSION_KEY_PREFIX + projectId : STORAGE_KEY;
}

/** The project this chat page belongs to (`?project=<id>`), unless an explicit `?session=` names the conversation. */
export function chatProjectId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const params = new URLSearchParams(window.location.search);
  if (params.get('session')) return undefined;
  const id = params.get('project')?.trim();
  return id ? id : undefined;
}

/** The conversation dedicated to `projectId` — a fresh id the first time, the same one afterwards. */
export function projectSessionId(projectId: string): string {
  const key = PROJECT_SESSION_KEY_PREFIX + projectId;
  const existing = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  if (existing) return existing;
  const fresh = generateSessionId();
  if (typeof localStorage !== 'undefined') localStorage.setItem(key, fresh);
  return fresh;
}

/** Remember the active conversation where this page keeps it: per project on a project chat, else the general slot. `starts`: the page only opened
 *  with it, nobody chose it, so the other pages stay where they are. */
export function rememberSessionId(id: string, starts = false): void {
  if (typeof window === 'undefined') return;
  const project = chatProjectId();
  if (starts) noteStart(id); else chatChosen(localStorage);
  localStorage.setItem(project ? PROJECT_SESSION_KEY_PREFIX + project : STORAGE_KEY, id);
}

/** A chat is chosen for a page that loads next. */
export function chooseForNextPage(storage: Pick<Storage, 'getItem' | 'setItem'>, slotKey: string, id: string): void {
  chatChosen(storage);
  storage.setItem(slotKey, id);
}

/** The service gave the conversation another id: an address that names the old one follows, or a reload opens an empty conversation. */
export function followSessionInAddress(from: string, to: string): void {
  if (typeof window === 'undefined' || !window.location || typeof window.history?.replaceState !== 'function') return;
  const query = new URLSearchParams(window.location.search);
  if (query.get('session') !== from) return;
  query.set('session', to);
  window.history.replaceState(window.history.state, '', `${window.location.pathname}?${query}${window.location.hash}`);
}

export function ensureSessionId(): string {
  const project = chatProjectId();
  if (project) return projectSessionId(project);
  const existing = loadSessionId();
  if (existing) return existing;
  const fresh = generateSessionId();
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, fresh);
  }
  return fresh;
}

export function forkSession(): string {
  const fresh = generateSessionId();
  rememberSessionId(fresh);
  return fresh;
}

export function clearSession(): void {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
}
