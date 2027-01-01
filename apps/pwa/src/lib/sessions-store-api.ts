// ── 라이브 세션 관리 API 클라이언트 (S2 · 2026-07-09) ──────────────────────
// on-disk 세션 표면(/v1/sessions/store) 소비. 목록·transcript·fork.
// 백엔드: src/nexus/api/sessions-store.ts.

import type { DaemonClient } from './daemon-client';
import { prepareFinger, withFinger } from './hq-outside-finger';

export interface SessionStoreCard {
  id: string;
  title: string;
  source: string;          // 'cli' | 'telegram'
  origin?: string;         // 'cli' | 'pwa' | 'tg' | 'dc' — 세밀 라벨(PWA 챗 구분)
  sourceKind?: string;
  projectId?: string;
  chatPersonaId?: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  forkedFromId?: string;
  answeredBy?: string;     // the bot of the last answer
  shared?: { kind: string; title: string; picture?: string; size?: number; asked?: string }; // a chat that began with a shared thing and no word
  automation?: true; // an Automation of the person began it
  /** The computer's own work, not a chat of the person. */
  system?: true;
  turn?: 'running' | 'waiting-for-you' | null; // absent only from an older server
  preview: string;
  active: boolean;         // updatedAt < 10m
}

export interface SessionTranscriptMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  ts: string;
  toolName?: string;
}

export interface SessionTranscript {
  ok: boolean;
  meta: SessionStoreCard & Record<string, unknown>;
  messages: SessionTranscriptMessage[];
}

/** «이 대화의 자리» 뷰(CHAT-PLACE-PANEL · 0.4.27) — 각 줄은 그것을 연다. */
export interface ChatPlaceView {
  instance: string;      // 어디서 도는지(elanous instance)
  origin: string;        // 'cli' | 'pwa' | 'tg' | 'dc' — 세밀 라벨
  folder: string;        // 프로젝트 폴더 — 폴더 없는 대화는 '' (빈 줄 · 오류 아님)
  instructions: string;  // 지침 파일(policy instruction files · ', ' 결합)
  memory: string;        // 기억 폴더(policy context folder · 상대 이름)
  results: number;       // 결과 줄 수(session message count)
  running: boolean;      // 진행 중 여부(updatedAt < 10m)
}

const FILE_CHANGE_TOOL_NAMES = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'ApplyPatch',
  'write_file',
  'edit_file',
]);

function extractToolChangedFile(toolName: unknown, toolArgs: unknown, failed: boolean): string | null {
  if (failed) return null;
  if (typeof toolName !== 'string' || !toolName.trim()) return null;
  const normalized = toolName.trim().replace(/^functions\./, '');
  if (!FILE_CHANGE_TOOL_NAMES.has(normalized)) return null;
  let args: Record<string, unknown> | null = null;
  if (typeof toolArgs === 'string') {
    try {
      const parsed = JSON.parse(toolArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs)) {
    args = toolArgs as Record<string, unknown>;
  }
  if (!args) return null;
  const raw = args.file_path ?? args.path ?? args.filePath ?? args.target_file ?? args.notebook_path;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export function changedFilesSinceMessage(
  storedMessages: readonly { role: string; content: unknown; toolName?: unknown; toolArgs?: unknown; toolFailure?: unknown }[],
  beforeUser: number,
  shownTail?: readonly { blocks?: readonly { kind: string; name?: unknown; args?: unknown; status?: unknown }[] }[],
): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  const push = (path: string | null) => {
    if (path && !seen.has(path)) {
      seen.add(path);
      files.push(path);
    }
  };
  if (Number.isInteger(beforeUser) && beforeUser >= 1) {
    let userCount = 0;
    let boundary = -1;
    for (let i = 0; i < storedMessages.length; i++) {
      const m = storedMessages[i]!;
      if (m.role === 'user' && typeof m.content === 'string' && m.content.trim()) {
        userCount++;
        if (userCount === beforeUser) {
          boundary = i;
          break;
        }
      }
    }
    if (boundary >= 0) {
      for (let i = boundary; i < storedMessages.length; i++) {
        const m = storedMessages[i]!;
        push(extractToolChangedFile(m.toolName, m.toolArgs, Boolean(m.toolFailure)));
      }
    }
  }
  if (shownTail) {
    for (const msg of shownTail) {
      for (const block of msg.blocks ?? []) {
        if (block.kind === 'tool_use') {
          push(extractToolChangedFile(block.name, block.args, block.status === 'error'));
        }
      }
    }
  }
  return files;
}

export class SessionsStoreApi {
  constructor(private client: DaemonClient) {}

  /** on-disk 세션 목록(newest-first). includeEmpty=빈 세션 포함. */
  async list(includeEmpty = false): Promise<{ ok: boolean; sessions: SessionStoreCard[]; total: number; ts: string }> {
    const q = includeEmpty ? '?includeEmpty=1' : '';
    return this.client.fetchJson(`/v1/sessions/store${q}`);
  }

  /** 세션 transcript(내용 보기). */
  async transcript(id: string): Promise<SessionTranscript> {
    return this.client.fetchJson(`/v1/sessions/store/${encodeURIComponent(id)}`);
  }

  /** 히스토리 복사 새 세션(fork) → 새 세션 id.
   *  S3 타임트래블(P2): `beforeUser=N` 이면 N번째(1-based) 사용자 발화 직전으로
   *  절단해 분기 — CLI `--before-user` 와 의미론 동일. 생략 시 풀카피. */
  async fork(
    id: string,
    opts: { beforeUser?: number } = {},
  ): Promise<{ ok: boolean; id?: string; meta?: SessionStoreCard; draft?: string; changedFiles?: string[]; error?: string }> {
    return this.client.fetchJson(`/v1/sessions/store/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      ...(opts.beforeUser !== undefined
        ? {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ beforeUser: opts.beforeUser }),
          }
        : {}),
    });
  }

  /** «이 대화의 자리» 뷰 — 폴더 없는 대화는 빈 줄 값으로 ok 로 돌아온다(오류 아님). */
  async place(id: string): Promise<{ ok: boolean; id?: string; place?: ChatPlaceView; error?: string }> {
    return this.client.fetchJson(`/v1/sessions/store/${encodeURIComponent(id)}/place`);
  }

  /** Behind the outside door a delete needs the finger: the question is fetched when the card «delete?» opens, before the press. */
  async prepareDelete(id: string): Promise<void> { await prepareFinger('DELETE', `/v1/sessions/store/${encodeURIComponent(id)}`); }

  /** on-disk 세션 삭제(파괴적·복구불가·index+jsonl 제거). */
  async delete(id: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }> {
    const path = `/v1/sessions/store/${encodeURIComponent(id)}`, headers = await withFinger('DELETE', path);
    return this.client.fetchJson(path, { method: 'DELETE', headers });
  }

  /** Rename one stored conversation. The server checks the verified member's ownership. */
  async rename(id: string, title: string): Promise<{ ok: boolean; meta: { id: string; title: string } }> {
    return this.client.fetchJson(`/v1/sessions/store/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
    });
  }
}

/** id prefix resolve (P3 · 2026-07-12) — 디스코드 `!attach <prefix>` 동형.
 *  유일 일치만 attach 허용 · 대소문자 무시 · 모호하면 개수 반환(더 긴 입력 유도). */
export function resolveSessionPrefix(
  sessions: readonly Pick<SessionStoreCard, 'id'>[],
  prefix: string,
): { kind: 'one'; id: string } | { kind: 'none' } | { kind: 'ambiguous'; count: number } {
  const q = prefix.trim().toLowerCase();
  if (!q) return { kind: 'none' };
  const matches = sessions.filter((s) => s.id.toLowerCase().startsWith(q));
  if (matches.length === 1) return { kind: 'one', id: matches[0]!.id };
  if (matches.length === 0) return { kind: 'none' };
  return { kind: 'ambiguous', count: matches.length };
}

/** ISO 시각 → 상대 표기(방금·N분 전·N시간 전·N일 전). */
export function relativeTime(iso: string, nowMs = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (s < 30) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
