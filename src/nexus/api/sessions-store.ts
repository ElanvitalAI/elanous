/**
 * `GET    /v1/sessions/store`           — on-disk 세션 목록(CLI + 텔레그램 실화).
 * `GET    /v1/sessions/store/:id`       — 세션 transcript(내용 보기).
 * `POST   /v1/sessions/store/:id/fork`  — 히스토리 복사 새 세션(codex fork 방식).
 * `DELETE /v1/sessions/store/:id`       — on-disk 세션 삭제(파괴적·index+jsonl 제거).
 *
 * 라이브 세션 관리(2026-07-09). 기존 `/v1/sessions*`(in-memory DaemonSessionHistory·
 * 텔레그램 미등록으로 빈 화면)와 달리, **on-disk 단일 진실원**(`src/session/index.ts`
 * index.json + <id>.jsonl)을 직접 읽어 대화중 세션까지 노출한다. 읽기 위주 + fork 는
 * 새 세션 생성만(원본 불변). 설계: 내부 문서 `DESIGN-live-session-management-2026-07-09`.
 */
import {
  findMissingChats,
  listSessions,
  loadSession,
  forkSessionById,
  deleteSession,
  restoreMissingChats,
  isHarnessSessionOrigin,
  type SessionMeta,
} from '../../session/index.js';
import { getProject, ProjectStore } from '../../project/project-store.js';
import { loadProjectContextPolicy, type ProjectContextPolicy } from '../../project/project-context.js';
import { sessionRoot, updateSessionMeta } from '../../session/index.js';
import { defaultSessionStore } from '../../session/session-store.js';
import { debug } from '../../debug/log.js';
import { turnRunsIn, turnWaitsIn } from '../../acp/running-turns.js';
import { listedTitle, toolRow } from '../../session/chat-title.js';
import { systemChat } from '../../session/whose-chat.js';
import { inShort, offeredAsk, readShared } from '../../share/shared-thing.js';
import { keptShelf, madeIn } from '../../boot/attachment-keep.js';
import { forAnotherDevice, transcriptForAnotherDevice } from '../../session/leaves-the-computer.js';

const deviceText = (content: string): string => forAnotherDevice({ role: 'user', ts: '', content }).content;
import { checkAuth, relayHostSessionReadRouteAllowed, relayHostSessionWriteRouteAllowed, relayHostWebChatMember } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';
import { deleteMemberSession, isMemberSessionId, renameMemberSession, sessionOwnedByMember } from './webchat-session-owner.js';
import { chatIsHere, lastLooked, readDraft, readPlace, writeDraft, writePlace } from '../../session/continuity.js';
import { parseDraft, type DraftAnswer } from '../../maturity/draft-follows.js';
import { parsePlace } from '../../maturity/read-place.js';
import lastOpens from '../../../graphs/policies/chat-last-opens.yaml';
import { jsonResponse } from './json-response.js';
import { defaultChatEventBus } from './chat-event-bus.js';
import { endKept } from '../../win-powershell/kept.js';
import { abortActiveChatTurns } from './chat-turn-lifecycle.js';

/** active(대화중) 판정 임계 — updatedAt 이 10분 내면 최근 대화중으로 표시. */
const ACTIVE_MS = 10 * 60_000;

export interface SessionStoreCard {
  id: string;
  title: string;
  source: string;
  /** 세밀 origin(cli/pwa/tg/dc/harness) — PWA 챗 write-through 세션 구분.
   *  `harness` = 하니스 자식이 만든 세션. 기본 목록에서 숨기고 includeHarness=1 로 포함. */
  origin?: string;
  sourceKind?: string;
  projectId?: string;
  chatPersonaId?: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  forkedFromId?: string;
  /** The bot whose answer is the last one; none when Elanous itself answered last. */
  answeredBy?: string;
  /** The chat began with a thing shared without a word of the person's own: its kind, the name it came with, its picture in the attachment store, and the offered question that was asked about it. */
  shared?: { kind: string; title: string; picture?: string; size?: number; asked?: string };
  /** An Automation of the person began it. */
  automation?: true;
  /** The computer's own work, not a chat of the person: given only when it is asked for. */
  system?: true;
  /** 마지막 user/assistant 메시지 요약(≤120자). */
  preview: string;
  /** An answer is being written in this process now, whichever device asked; after a new start nobody writes. */
  turn: 'running' | 'waiting-for-you' | null;
  /** updatedAt 이 최근(<10m) — "대화중" 뱃지. */
  active: boolean;
}

type Said = Pick<SessionStoreCard, 'preview' | 'answeredBy' | 'shared'> & { asked: readonly string[] };

function toCard(m: SessionMeta, { preview, answeredBy, shared, asked }: Said, nowMs: number): SessionStoreCard {
  const ageMs = Math.max(0, nowMs - Date.parse(m.updatedAt));
  return {
    id: m.id,
    title: listedTitle(m.title, asked),
    source: m.source,
    ...(m.origin ? { origin: m.origin } : {}),
    ...(m.sourceKind ? { sourceKind: m.sourceKind } : {}),
    ...(m.projectId !== undefined ? { projectId: m.projectId } : {}),
    ...(m.chatPersonaId ? { chatPersonaId: m.chatPersonaId } : {}),
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    messageCount: m.messageCount,
    ...(m.forkedFromId ? { forkedFromId: m.forkedFromId } : {}),
    ...(answeredBy ? { answeredBy } : {}),
    ...(shared ? { shared } : {}),
    ...(m.begunBy === 'automation' ? { automation: true as const } : {}),
    ...(systemChat(m) ? { system: true as const } : {}),
    turn: turnWaitsIn(m.id) ? 'waiting-for-you' : turnRunsIn(m.id) || defaultChatEventBus().isTurnActive?.(m.id) ? 'running' : null,
    preview,
    active: Number.isFinite(ageMs) && ageMs <= ACTIVE_MS,
  };
}

/** The first line of a chat, when it is a shared thing without own words of the person. */
function beganWith([first, next]: readonly unknown[]): SessionStoreCard['shared'] {
  const read = typeof first === 'string' ? readShared(first) : null, thing = read?.things[0];
  if (!thing || (read.said && !offeredAsk(read.said))) return undefined;
  const asked = read.said || (typeof next === 'string' && offeredAsk(next) ? next.trim() : '');
  const picture = thing.file?.type.startsWith('image/') ? thing.file : undefined;
  return { kind: thing.kind, title: thing.title, ...(picture ? { picture: picture.id, size: picture.size } : {}), ...(asked ? { asked } : {}) };
}

const FIRST_ROWS = 6; // not-policy: a name is among the first things said, or nowhere

function lastSaid(id: string): Said {
  try {
    const loaded = loadSession(id);
    if (!loaded) return { preview: '', asked: [] };
    const messages = transcriptForAnotherDevice(loaded.messages);
    const last = messages
      .filter((x) => x.role === 'assistant' || (x.role === 'user' && !toolRow(x.content)))
      .slice(-1)[0];
    const answer = messages.filter((x) => x.role === 'assistant').at(-1);
    const asked = messages.filter((x) => x.role === 'user').slice(0, FIRST_ROWS).map((x) => x.content);
    const shared = beganWith(asked.slice(0, 2));
    return { asked, ...(shared ? { shared } : {}), preview: inShort(last?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), ...(answer?.botTurnOwner ? { answeredBy: answer.botTurnOwner } : {}) };
  } catch {
    return { preview: '', asked: [] };
  }
}

/** GET /v1/sessions/store — on-disk 세션 목록(newest-first·기본 빈 세션 제외). */
/**
 * WEBCHAT-SESSION-HISTORY-PERSIST — 소유자(데몬) 자격이 아니면, 릴레이 신뢰채널 회원 웹채팅의
 * memberId(읽기 2경로 한정). 둘 다 아니면 null(→ 401). 소유자 자격 = 'owner'(전체 · 불변).
 */
function sessionReadScope(req: Request, opts: MetaApiOpts): 'owner' | { memberId: string } | null {
  if (checkAuth(req, opts)) return 'owner';
  if (!relayHostSessionReadRouteAllowed(req)) return null;
  const memberId = relayHostWebChatMember(req, opts);
  return memberId ? { memberId } : null;
}

function sessionWriteScope(req: Request, opts: MetaApiOpts): 'owner' | { memberId: string } | null {
  if (checkAuth(req, opts)) return 'owner';
  if (!relayHostSessionWriteRouteAllowed(req)) return null;
  const memberId = relayHostWebChatMember(req, opts);
  return memberId ? { memberId } : null;
}

const MEMBER_TITLE_BODY_MAX_BYTES = 1_024;

async function readMemberTitleBody(req: Request): Promise<{ text: string } | { error: 'body_too_large' | 'body_timeout' }> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MEMBER_TITLE_BODY_MAX_BYTES) return { error: 'body_too_large' };
  const reader = req.body?.getReader();
  if (!reader) return { text: '' };
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, 5_000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (timedOut) return { error: 'body_timeout' };
      if (done) break;
      length += value.byteLength;
      if (length > MEMBER_TITLE_BODY_MAX_BYTES) {
        await reader.cancel();
        return { error: 'body_too_large' };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}

export function handleSessionsStoreList(req: Request, opts: MetaApiOpts): Response {
  const scope = sessionReadScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  const url = new URL(req.url);
  const includeEmpty = url.searchParams.get('includeEmpty') === '1';
  // 운영 크론 실행(sourceKind:'scheduled')은 기본 숨김 — includeOperational=1 로 포함.
  const includeOperational = url.searchParams.get('includeOperational') === '1';
  // 하니스 자식 세션(origin:'harness')은 기본 숨김 — includeHarness=1 로 포함.
  // 신분이 없는 옛 세션은 사람 대화로 본다(숨기지 않음). 제목 문면으로 판정하지 않는다.
  const includeHarness = url.searchParams.get('includeHarness') === '1';
  // CHAT-LIST-ONLY-MINE — the computer's own work is counted (`system`) and given only when it is asked for: `system=only`, or `system=all` with the rest.
  const kept = includeOperational || includeHarness ? 'all' : url.searchParams.get('system');
  // One conversation, whosever it is: the head of an open chat names it with the words of the list.
  const only = url.searchParams.get('id');
  const projectId = url.searchParams.get('projectId');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 300);
  const nowMs = Date.now();

  let metas = listSessions(projectId !== null ? { projectId } : {}); // 이미 updatedAt DESC
  // The owner's own question (`system`, `id`, the count) sees every record; a member, or who names one of the two kinds, does not see the other.
  if (scope !== 'owner' || includeOperational || includeHarness) {
    metas = metas.filter((m) => (includeOperational || m.sourceKind !== 'scheduled') && (includeHarness || !isHarnessSessionOrigin(m.origin)));
  }
  if (!includeEmpty) metas = metas.filter((m) => m.messageCount > 0);
  // CHATS-LAST-CHAT-OPENS — what a page asks that is opened from the start: only the name of one chat, or none.
  if (scope === 'owner' && url.searchParams.get('last') === '1') {
    const mine = new Set(metas.filter((m) => !systemChat(m)).map((m) => m.id));
    return jsonResponse({ ok: true, last: lastLooked(sessionRoot(), nowMs - lastOpens.recent_ms, (id) => mine.has(id)) }, 200);
  }
  // 회원 스코프: 자기 소유 세션만(소유자 기록 없는 옛 세션 제외 · fail-closed).
  if (scope !== 'owner') metas = metas.filter((m) => sessionOwnedByMember(m, scope.memberId));
  let system = 0;
  if (scope === 'owner' && only !== null) metas = metas.filter((m) => m.id === only);
  else if (scope === 'owner') {
    const mine = metas.filter((m) => !systemChat(m));
    system = metas.length - mine.length;
    if (kept !== 'all') metas = kept === 'only' ? metas.filter(systemChat) : mine;
  }
  metas = metas.slice(0, limit);

  const sessions = metas.map((m) => {
    const card = toCard(m, lastSaid(m.id), nowMs);
    return { ...card, title: deviceText(card.title), preview: deviceText(card.preview),
      ...(card.shared ? { shared: { ...card.shared, title: deviceText(card.shared.title), ...(card.shared.asked ? { asked: deviceText(card.shared.asked) } : {}) } } : {}) };
  });
  return jsonResponse({ ok: true, sessions, total: sessions.length, ...(system ? { system } : {}), ts: new Date(nowMs).toISOString() }, 200);
}

/** GET /v1/sessions/store/:id — 세션 transcript(meta + messages). */
export function handleSessionsStoreGet(req: Request, id: string, opts: MetaApiOpts): Response {
  const scope = sessionReadScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  // JUD #39431 필수(경로 탈출) — 회원 스코프는 생성 규칙 밖 id 를 파일·색인 조회 전에 400 으로 돌려보낸다.
  if (scope !== 'owner' && !isMemberSessionId(id)) return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  const found = loadSession(id);
  // 회원 스코프: 남의 세션 · 소유자 없는 옛 세션은 «없음» 과 같은 답(존재 여부도 새지 않는다).
  const loaded = found && (scope === 'owner' || sessionOwnedByMember(found.meta, scope.memberId)) ? found : null;
  if (!loaded) {
    // `?ifExists=1` — «있으면 복원»하는 호출자(PWA 챗·터미널 독: 새 세션은 아직 저장소에 없다)용.
    // 없음을 오류가 아니라 값으로 돌려준다 — 404 가 매 새 세션마다 콘솔에 빨간 줄을 남겼다(탭 트리아지 P0).
    // ⛔ 기본은 404 그대로(다른 호출자 계약 불변).
    if (new URL(req.url).searchParams.get('ifExists') === '1') return jsonResponse({ ok: true, exists: false, messages: [] }, 200);
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
  // CHATS-READ-PLACE-FOLLOWS: with the messages, so that the chat opens there at once and does not move under the reader's eyes.
  const place = scope === 'owner' ? readPlace(sessionRoot(), id) : null;
  return jsonResponse({ ok: true, exists: true, meta: { ...loaded.meta, title: deviceText(loaded.meta.title) }, messages: transcriptForAnotherDevice(loaded.messages, (picture) => madeIn(keptShelf(sessionRoot()), `chat:${id}`, picture)), ...(place && { place }) }, 200);
}

/** POST /v1/sessions/store/:id/fork — 히스토리 복사 새 세션(원본 불변·forkedFromId 링크).
 *
 *  S3 타임트래블(PWA 파리티 P2 · 2026-07-12): JSON body `{ beforeUser?: N }` 로
 *  N번째(1-based) 사용자 발화 직전으로 절단해 분기 — CLI `--before-user` ·
 *  tg `/fork before:N` 과 의미론 동일(`forkSessionById` 단일 경로). body 없으면
 *  현행 풀카피(하위호환). `deps.fork` 는 테스트 주입점(세션 store 는 실 ~/.elanous
 *  고정이라 spy 격리 — memory: 세션 저장소 테스트 격리). */
export async function handleSessionsStoreFork(
  req: Request,
  id: string,
  opts: MetaApiOpts,
  deps: { fork: typeof forkSessionById } = { fork: forkSessionById },
): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);

  let beforeUser: number | undefined;
  try {
    const raw = (await req.text()).trim();
    if (raw) {
      const body = JSON.parse(raw) as { beforeUser?: unknown };
      if (body.beforeUser !== undefined) {
        const n = Number(body.beforeUser);
        if (!Number.isInteger(n) || n < 1) {
          return jsonResponse({ ok: false, error: 'invalid_before_user' }, 400);
        }
        beforeUser = n;
      }
    }
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }

  const forked = deps.fork(id, beforeUser !== undefined ? { beforeUser } : {});
  if (!forked) return jsonResponse({ ok: false, error: 'not_found' }, 404);
  return jsonResponse(
    {
      ok: true,
      id: forked.meta.id,
      meta: { ...forked.meta, title: deviceText(forked.meta.title) },
      ...(forked.draft !== undefined ? { draft: typeof forked.draft === 'string' ? deviceText(forked.draft) : forked.draft } : {}),
      ...(beforeUser !== undefined ? { beforeUser } : {}),
      ...(forked.changedFiles?.length ? { changedFiles: forked.changedFiles } : {}),
    },
    200,
  );
}

/** GET /v1/sessions/store/:id/place — «이 대화의 자리» 한 칸 (CHAT-PLACE-PANEL · 0.4.27).
 *
 *  세션이 도는 자리를 줄로 모은다: 어디서(instance·origin) · 폴더 · 지침 · 기억 ·
 *  결과 · 진행 중. 각 줄은 패널에서 그것을 열거나 바꾼다. 폴더 없는 대화는 그 줄을
 *  비운 값으로 돌려준다 — 오류가 아니다. `deps` 는 테스트 주입점(load 세션 store ·
 *  configRoot 프로젝트 store · policy 지침/기억 파일). */
export async function handleSessionsStorePlace(
  req: Request,
  id: string,
  opts: MetaApiOpts,
  deps: {
    load?: (id: string) => ReturnType<typeof loadSession>;
    configRoot?: string;
    policy?: Pick<ProjectContextPolicy, 'instructionFiles' | 'contextFolder'>;
  } = {},
): Promise<Response> {
  const scope = sessionReadScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  // JUD #39431 경로 탈출 — 회원 스코프는 파일·색인 조회 전에 400 으로 돌려보낸다.
  if (scope !== 'owner' && !isMemberSessionId(id)) return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  const loaded = (deps.load ?? loadSession)(id);
  // 회원 스코프: 남의 세션은 «없음» 과 같은 답(존재 여부도 새지 않는다).
  const session = loaded && (scope === 'owner' || sessionOwnedByMember(loaded.meta, scope.memberId)) ? loaded : null;
  if (!session) return jsonResponse({ ok: false, error: 'not_found' }, 404);
  const projects = new ProjectStore(deps.configRoot);
  const policy = deps.policy ?? loadProjectContextPolicy();
  const project = session.meta.projectId ? projects.get(session.meta.projectId) : null;
  const folder = project?.primaryFolder ?? '';
  const ageMs = Math.max(0, Date.now() - Date.parse(session.meta.updatedAt));
  return jsonResponse({
    ok: true,
    id: session.meta.id,
    place: {
      instance: session.meta.originInstance ?? '',
      origin: session.meta.origin ?? '',
      folder,
      instructions: folder ? policy.instructionFiles.join(', ') : '',
      memory: folder ? policy.contextFolder : '',
      results: session.meta.messageCount,
      running: Number.isFinite(ageMs) && ageMs <= ACTIVE_MS,
    },
  }, 200);
}

/** GET · PUT /v1/sessions/store/:id/continuity — CHATS-DRAFT-FOLLOWS: the words the person has not sent yet, for their next device; a PUT with
 *  `place` says where they stopped reading (CHATS-READ-PLACE-FOLLOWS). The owner only. */
export async function handleSessionsStoreContinuity(req: Request, id: string, opts: MetaApiOpts): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  const root = sessionRoot(), here = chatIsHere(root, id);
  const say = (kept: boolean): Response => {
    const draft = here ? readDraft(root, id) : null;
    return jsonResponse({ here, kept, draft: draft ? { ...draft, text: deviceText(draft.text) } : null } satisfies DraftAnswer, 200);
  };
  if (req.method === 'GET') return say(false);
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ ok: false, error: 'invalid_json' }, 400); }
  if (body !== null && typeof body === 'object' && 'place' in body) {
    const place = parsePlace(body.place);
    if (!place) return jsonResponse({ ok: false, error: 'invalid_place' }, 400);
    if (here) writePlace(root, id, place);
    return say(here);
  }
  const draft = parseDraft(body, Date.now());
  if (!draft) return jsonResponse({ ok: false, error: 'invalid_draft' }, 400);
  return say(here && writeDraft(root, id, draft) !== null);
}

/** PATCH /v1/sessions/store/:id — project membership and/or session title; leave transcript and other meta untouched. */
export async function handleSessionsStorePatch(req: Request, id: string, opts: MetaApiOpts): Promise<Response> {
  const scope = sessionWriteScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  if (scope !== 'owner' && !isMemberSessionId(id)) return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) {
    return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  }
  let body: unknown;
  if (scope === 'owner') {
    try { body = await req.json(); }
    catch { return jsonResponse({ ok: false, error: 'invalid_json' }, 400); }
  } else {
    let read: Awaited<ReturnType<typeof readMemberTitleBody>>;
    try { read = await readMemberTitleBody(req); }
    catch { return jsonResponse({ ok: false, error: 'body_read_failed' }, 503); }
    if ('error' in read) return jsonResponse({ ok: false, error: read.error }, read.error === 'body_timeout' ? 408 : 413);
    try { body = JSON.parse(read.text); }
    catch { return jsonResponse({ ok: false, error: 'invalid_json' }, 400); }
  }
  if (scope !== 'owner') {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).length !== 1 || typeof (body as { title?: unknown }).title !== 'string') {
      return jsonResponse({ ok: false, error: 'invalid_title' }, 400);
    }
    const title = (body as { title: string }).title.trim();
    if (!title || title.length > 120 || /[\x00-\x1f\x7f]/.test(title)) {
      return jsonResponse({ ok: false, error: 'invalid_title' }, 400);
    }
    const meta = renameMemberSession(id, scope.memberId, title);
    return meta ? jsonResponse({ ok: true, meta }, 200) : jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'invalid_patch_body' }, 400);
  }
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => key !== 'projectId' && key !== 'title')) {
    return jsonResponse({ ok: false, error: 'invalid_patch_field' }, 400);
  }
  const hasProjectId = Object.hasOwn(body, 'projectId');
  const hasTitle = Object.hasOwn(body, 'title');

  let projectId: string | null | undefined;
  if (hasProjectId) {
    const rawProjectId = (body as { projectId: unknown }).projectId;
    if (rawProjectId !== null && typeof rawProjectId !== 'string') {
      return jsonResponse({ ok: false, error: 'invalid_project_id' }, 400);
    }
    // 모양은 맞는데 없는 프로젝트 = 찾을 수 없음(404) — 요청 형식 오류(400)와 가른다(IA1b).
    if (rawProjectId !== null && !getProject(rawProjectId)) {
      return jsonResponse({ ok: false, error: 'project-not-found' }, 404);
    }
    projectId = rawProjectId;
  }

  let nextTitle: string | undefined;
  if (hasTitle) {
    const rawTitle = (body as { title: unknown }).title;
    if (typeof rawTitle !== 'string') {
      return jsonResponse({ ok: false, error: 'invalid_title' }, 400);
    }
    const trimmed = rawTitle.trim();
    if (!trimmed || trimmed.length > 120 || /[\x00-\x1f\x7f]/.test(trimmed)) {
      return jsonResponse({ ok: false, error: 'invalid_title' }, 400);
    }
    nextTitle = trimmed;
  }

  let previousProject: string | null = null;
  let previousTitle: string | undefined;
  // 잠금 안에서 최신 목록 위에 고친다 — 동시 appendMessage 가 이 projectId·title 을 덮지 않는다.
  const meta = updateSessionMeta(id, (m) => {
    if (hasProjectId) {
      previousProject = m.projectId ?? null;
      if (projectId === null) delete m.projectId;
      else if (projectId !== undefined) m.projectId = projectId;
    }
    if (hasTitle && nextTitle !== undefined) {
      previousTitle = m.title;
      m.title = nextTitle;
    }
  }, sessionRoot());
  if (!meta) return jsonResponse({ ok: false, error: 'not_found' }, 404);
  if (hasProjectId) debug.log('project', 'assign', { sessionId: id, projectId, previous: previousProject });
  if (hasTitle) debug.log('session', 'rename', { sessionId: id, title: nextTitle, previous: previousTitle ?? null });
  return jsonResponse({ ok: true, meta }, 200);
}

/** DELETE /v1/sessions/store/:id — on-disk 세션 삭제(index.json + <id>.jsonl 제거).
 *  파괴적·복구불가. in-flight turn abort + in-memory history forget 도 fail-soft 로 동반. */
export function handleSessionsStoreDelete(req: Request, id: string, opts: MetaApiOpts): Response {
  const scope = sessionWriteScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  if (scope !== 'owner' && !isMemberSessionId(id)) return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) {
    return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  }
  if (scope !== 'owner') {
    let deleted: boolean;
    try {
      deleted = deleteMemberSession(
        id, scope.memberId, sessionRoot(),
        () => {
          abortActiveChatTurns(id);
          opts.abortSession?.(id);
        },
        () => {
          endKept(id);
          defaultChatEventBus().closeSession(id);
          try { opts.history?.forget(id); } catch { /* fail-soft observer cleanup */ }
        },
      );
    } catch {
      return jsonResponse({ ok: false, error: 'session_delete_failed' }, 503);
    }
    if (!deleted) return jsonResponse({ ok: false, error: 'not_found' }, 404);
    return jsonResponse({ ok: true, id, deleted: true }, 200);
  }
  // in-flight turn 중단 + in-memory 기록 제거(있으면) — on-disk 삭제 전에.
  try { opts.abortSession?.(id); } catch { /* fail-soft */ }
  try { opts.history?.forget(id); } catch { /* fail-soft */ }
  const deleted = deleteSession(id); // on-disk(index+jsonl) 제거
  if (deleted) { endKept(id); defaultChatEventBus().closeSession(id); }
  return jsonResponse({ ok: true, id, deleted }, 200);
}

/** POST /v1/sessions/store/:id/messages — append one user/assistant message (e.g. inserted side answer). */
export async function handleSessionsStoreAppend(req: Request, id: string, opts: MetaApiOpts): Promise<Response> {
  const scope = sessionWriteScope(req, opts);
  if (!scope) return jsonResponse({ error: 'unauthorized' }, 401);
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) {
    return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
  }
  if (scope !== 'owner') {
    if (!isMemberSessionId(id)) return jsonResponse({ ok: false, error: 'invalid_session_id' }, 400);
    const found = loadSession(id);
    if (!found || !sessionOwnedByMember(found.meta, scope.memberId)) {
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }
  }
  let body: unknown;
  try { body = await req.json(); }
  catch { return jsonResponse({ ok: false, error: 'invalid_json' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'invalid_message' }, 400);
  }
  const rawRole = (body as { role?: unknown }).role;
  const role: 'user' | 'assistant' = rawRole === 'user' ? 'user' : 'assistant';
  const content = typeof (body as { content?: unknown }).content === 'string' ? (body as { content: string }).content : '';
  if (!content.trim()) return jsonResponse({ ok: false, error: 'invalid_message' }, 400);
  const save = (): void => {
    if (opts.history) opts.history.append(id, [{ role, content }]);
    else defaultSessionStore.appendById(id, { role, content, ts: new Date().toISOString() }, { source: 'pwa', origin: 'pwa' });
  };
  // SIDE-ANSWER-KEEPS-ITS-PLACE: a question and its answer are saved when the answer is over. A line added while it is written would stand before
  // both after a restart, although the screen showed it below them. It waits for that end; a service that stops first saves it on its way out.
  const ends = opts.answerEnds?.(id);
  if (!ends) { save(); return jsonResponse({ ok: true }, 200); }
  let saved = false;
  const once = (): void => {
    if (saved) return;
    saved = true; process.off('exit', once);
    try { save(); } catch (e) { debug.log('sessions.store', 'append-after-answer-failed', { id, error: String(e) }); }
  };
  process.once('exit', once);
  void ends.then(once, once);
  return jsonResponse({ ok: true, waits: true }, 200);
}

/** GET /v1/sessions/store/missing — count omitted chat files without modifying the list.
 *  POST /v1/sessions/store/missing — restore omitted non-program chat files into index.json. */
export function handleSessionsStoreMissing(req: Request, opts: MetaApiOpts, root?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  if (req.method === 'GET') {
    const res = findMissingChats(root);
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, 500);
    return jsonResponse({ ok: true, count: res.count }, 200);
  }
  if (req.method === 'POST') {
    const res = restoreMissingChats(root);
    if (!res.ok) return jsonResponse({ ok: false, error: res.error }, 500);
    return jsonResponse({ ok: true, restored: res.restored, count: res.count }, 200);
  }
  return jsonResponse({ error: 'method-not-allowed' }, 405);
}
