import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { MemberStore } from './member-store.js';
import { runKcbTryWithinDeadline } from './kcb-try-deadline.js';
import { debug } from '../../debug/log.js';

const TTL_MS = 2 * 60_000;
// CONNECT-APPROVE-ROBUST / OP48402: bound stalled request bodies independently of challenge TTL.
const BODY_READ_TIMEOUT_MS = 5_000;
const MAX_PENDING = 512;
const MAX_PER_CALLER = 3;
const MAX_START_ATTEMPTS = 8;
const MAX_ATTEMPT_KEYS = 1024;
const MAX_POLL_FAILURES = 8;
const USER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const VALUE = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9_-]{24}$/;

interface Pending {
  readonly state: string;
  readonly challenge: string;
  readonly pollHash: Buffer;
  readonly userCodeHash: Buffer;
  readonly startedAt: number;
  readonly callerKey: string;
  readonly csrf: string;
  readonly expiresAt: number;
  previewMemberId?: string;
  code?: string;
  issuing?: boolean;
  pollFailures?: number;
}

export interface MemberConnectEntryOptions {
  readonly store: Pick<MemberStore, 'activeForAuth' | 'withActiveForAuth' | 'createAppAuthCode' | 'ensureNativeAppSlotForMember'>;
  readonly memberForRequest: (request: Request) => string | null;
  readonly origin: string;
  readonly enabled?: boolean;
  /** Where a browser without a member session signs in (the approve page links here instead of a bare 401). */
  readonly loginUrl?: string;
  /** The signed-in member home that lists this member's bound pending requests. */
  readonly homeUrl?: string;
  readonly now?: () => number;
  /** Internal test seam; production callers use the bounded default. */
  readonly bodyReadTimeoutMs?: number;
}

function response(body: unknown, status: number, responseAtNs?: bigint): Response {
  return Response.json(body, { status, headers: {
    'cache-control': 'private, no-store',
    ...(responseAtNs === undefined ? {} : { 'x-member-connect-response-at-ns': responseAtNs.toString() }),
  } });
}

function busy(retryMs: number): Response {
  return Response.json({ error: 'connect-busy' }, { status: 429, headers: {
    'cache-control': 'private, no-store', 'retry-after': String(Math.max(1, Math.ceil(retryMs / 1000))),
  } });
}

async function readTextBounded(request: Request, maxBytes: number, timeoutMs: number): Promise<string | null> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (!Number.isFinite(length) || length > maxBytes || request.signal.aborted) {
    // Do not leave already-aborted or declared-oversized bodies unconsumed.
    void request.body?.cancel().catch(() => {});
    debug.log('members.connect', 'body-read-refused', {
      reason: request.signal.aborted ? 'request-abort' : 'declared-byte-limit', limitBytes: maxBytes,
    });
    return null;
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  try {
    return await runKcbTryWithinDeadline(async signal => {
      const cancel = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (signal.aborted) return null;
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            debug.log('members.connect', 'body-read-refused', { reason: 'byte-limit', limitBytes: maxBytes });
            cancel(); return null;
          }
          chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks, total).toString('utf8');
      } finally {
        signal.removeEventListener('abort', cancel);
        try { reader.releaseLock(); } catch { /* pending read is being cancelled */ }
      }
    }, timeoutMs, request.signal);
  } catch (error) {
    debug.log('members.connect', 'body-read-refused', {
      reason: request.signal.aborted ? 'request-abort'
        : error instanceof Error && error.message === 'try-timeout' ? 'deadline' : 'read-error',
      limitBytes: maxBytes,
    });
    return null;
  }
}

async function readBody(request: Request, timeoutMs: number): Promise<Record<string, unknown> | null> {
  const text = await readTextBounded(request, 4096, timeoutMs);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** One process holds only short-lived challenges. App auth codes remain in the existing member store. */
/**
 * A pending request the member already opened while signed in — listed on that member's home only.
 * The verification code is never part of it: the member must still type the code shown in their own TUI.
 */
export interface MemberPendingConnectRequest {
  readonly id: string;
  readonly csrf: string;
  readonly startedAt: string;
  /** The connect start records no device label today (the CLI sends none), so this is always null. */
  readonly deviceLabel: null;
  readonly expiresInSeconds: number;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function safeHref(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? escapeHtml(url.toString()) : null;
  } catch { return null; }
}

/** MEMBER-CONNECT-APPROVE-HOME: in-app browsers (Telegram) carry no member cookie — say so instead of a bare 401. */
function noSessionPage(loginUrl: string | undefined, homeUrl: string | undefined): Response {
  const login = safeHref(loginUrl);
  const home = safeHref(homeUrl);
  const links = [
    login ? `<a href="${login}">로그인하기</a>` : '',
    home ? `<a href="${home}">내 엘라누스 열기</a>` : '',
  ].filter(Boolean).join(' · ');
  const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Elanous TUI 연결 승인</title><h1>로그인이 필요합니다</h1><p data-connect-no-session>이 브라우저에는 로그인 세션이 없습니다 — Safari/Chrome 에서 열거나, 내 엘라누스(로그인 후) → 연결 요청 승인 에서 승인하세요.</p><p>텔레그램·메신저 안의 브라우저는 로그인 정보를 공유하지 않습니다. 메뉴의 «브라우저에서 열기» 로 이 링크를 Safari/Chrome 에서 여세요. 요청은 2분 뒤 만료됩니다.</p>${links ? `<p>${links}</p>` : ''}</html>`;
  return new Response(html, { status: 401, headers: { 'content-type': 'text/html; charset=utf-8',
    'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
}

export function createMemberConnectEntry(options: MemberConnectEntryOptions): {
  handle(request: Request, callerKey?: string): Promise<Response | undefined>;
  /** Unexpired, unapproved requests this member opened while signed in (bound by the approve-page GET). */
  pendingForMember(memberId: string): MemberPendingConnectRequest[];
} {
  const pending = new Map<string, Pending>();
  const startAttempts = new Map<string, { count: number; expiresAt: number }>();
  const now = options.now ?? Date.now;
  const bodyReadTimeoutMs = Number.isFinite(options.bodyReadTimeoutMs) && options.bodyReadTimeoutMs! > 0
    ? Math.min(BODY_READ_TIMEOUT_MS, options.bodyReadTimeoutMs!) : BODY_READ_TIMEOUT_MS;
  const prune = () => {
    const at = now();
    for (const [id, item] of pending) if (item.expiresAt <= at) pending.delete(id);
    for (const [key, entry] of startAttempts) if (entry.expiresAt <= at) startAttempts.delete(key);
  };
  return { pendingForMember(memberId) {
    prune();
    const at = now();
    return [...pending.entries()]
      .filter(([, item]) => item.previewMemberId === memberId && !item.code && !item.issuing && item.expiresAt > at)
      .map(([id, item]) => ({ id, csrf: item.csrf, startedAt: new Date(item.startedAt).toISOString(), deviceLabel: null,
        expiresInSeconds: Math.max(1, Math.ceil((item.expiresAt - at) / 1000)) }));
  },
  async handle(request, callerKey = 'unknown') {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!['/v1/members/connect/start', '/v1/members/connect/approve', '/v1/members/connect/poll'].includes(path)) return undefined;
    prune();

    if (path === '/v1/members/connect/start') {
      if (request.method !== 'POST') return response({ error: 'method-not-allowed' }, 405);
      if (options.enabled === false || !options.store.createAppAuthCode) return response({ error: 'issuer-unavailable' }, 503);
      const caller = callerKey.length <= 128 ? callerKey : 'unknown';
      const at = now();
      const budget = startAttempts.get(caller);
      if (budget && budget.count >= MAX_START_ATTEMPTS) return busy(budget.expiresAt - at);
      if (!budget && startAttempts.size >= MAX_ATTEMPT_KEYS) return busy(TTL_MS);
      if (budget) budget.count++;
      else startAttempts.set(caller, { count: 1, expiresAt: at + TTL_MS });
      // Count attempts before reading even malformed or indefinitely streamed bodies.
      const body = await readBody(request, bodyReadTimeoutMs);
      if (!body || Object.keys(body).length !== 3 || typeof body.state !== 'string' || !VALUE.test(body.state)
        || typeof body.codeChallenge !== 'string' || !VALUE.test(body.codeChallenge)
        || typeof body.pollSecret !== 'string' || !VALUE.test(body.pollSecret)) return response({ error: 'invalid-request' }, 400);
      prune();
      const callerLimit = caller === 'unknown' ? 1 : MAX_PER_CALLER;
      const callerPending = [...pending.values()].filter(item => item.callerKey === caller);
      if (callerPending.length >= callerLimit) return busy(Math.min(...callerPending.map(item => item.expiresAt)) - now());
      if (pending.size >= MAX_PENDING) return busy(Math.min(...[...pending.values()].map(item => item.expiresAt)) - now());
      const id = randomBytes(18).toString('base64url');
      const digits = randomBytes(8);
      const userCode = [...digits].map(byte => USER_CODE_ALPHABET[byte & 31]).join('');
      const printedCode = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
      pending.set(id, { state: body.state, challenge: body.codeChallenge,
        pollHash: createHash('sha256').update(body.pollSecret).digest(),
        userCodeHash: createHash('sha256').update(printedCode).digest(), callerKey: caller,
        csrf: randomBytes(18).toString('base64url'), startedAt: now(), expiresAt: now() + TTL_MS });
      return response({ approvalUrl: `${options.origin}/v1/members/connect/approve?id=${id}`, id,
        userCode: printedCode, expiresInSeconds: TTL_MS / 1000 }, 201);
    }

    const id = url.searchParams.get('id');
    if (!id || !ID.test(id) || url.searchParams.getAll('id').length !== 1 || [...url.searchParams.keys()].some(key => key !== 'id')) {
      return response({ error: 'not-found' }, 404);
    }
    const item = pending.get(id);
    if (!item) return response({ error: 'not-found' }, 404);

    if (path === '/v1/members/connect/poll') {
      if (request.method !== 'POST') return response({ error: 'method-not-allowed' }, 405);
      const body = await readBody(request, bodyReadTimeoutMs);
      if (pending.get(id) !== item || item.expiresAt <= now()) return response({ error: 'not-found' }, 404);
      const rejectPoll = () => {
        item.pollFailures = (item.pollFailures ?? 0) + 1;
        if (item.pollFailures >= MAX_POLL_FAILURES) pending.delete(id);
        return response({ error: 'not-found' }, 404);
      };
      if (!body || Object.keys(body).length !== 1 || typeof body.pollSecret !== 'string' || !VALUE.test(body.pollSecret)) {
        return rejectPoll();
      }
      const supplied = createHash('sha256').update(body.pollSecret).digest();
      if (!timingSafeEqual(supplied, item.pollHash)) return rejectPoll();
      if (!item.code) return response({ approved: false }, 202);
      const memberId = item.previewMemberId;
      if (!memberId) {
        pending.delete(id);
        return response({ error: 'unauthorized' }, 401);
      }
      try {
        const decision = options.store.withActiveForAuth(memberId, () => {
          // Stamp the response before COMMIT. A concurrent DELETE stays blocked on this
          // write lock, so its commit-complete marker cannot precede this timestamp.
          const responseAtNs = process.hrtime.bigint();
          if (pending.get(id) !== item || item.expiresAt <= now() || item.previewMemberId !== memberId || !item.code)
            return response({ error: 'not-found' }, 404, responseAtNs);
          const delivered = response({ code: item.code, state: item.state }, 200, responseAtNs);
          pending.delete(id);
          return delivered;
        });
        if (!decision.active) {
          pending.delete(id);
          return response({ error: 'unauthorized' }, 401, process.hrtime.bigint());
        }
        return decision.value;
      } catch { return response({ error: 'member-state-unavailable' }, 503); }
    }

    const memberId = options.memberForRequest(request);
    if (!memberId) return request.method === 'GET' ? noSessionPage(options.loginUrl, options.homeUrl)
      : response({ error: 'unauthorized' }, 401);
    try {
      if (!options.store.activeForAuth(memberId)) return response({ error: 'unauthorized' }, 401);
    } catch { return response({ error: 'member-state-unavailable' }, 503); }
    if (item.previewMemberId && item.previewMemberId !== memberId) return response({ error: 'wrong-member' }, 403);
    if (request.method === 'GET') {
      item.previewMemberId = memberId;
      const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Elanous TUI 연결 승인</title><h1>이 기기의 TUI 연결을 승인하시겠습니까?</h1><p>요청은 2분 뒤 만료됩니다. 본인의 TUI 화면에 표시된 확인 코드를 직접 입력하세요. 코드를 모르면 승인하지 마세요.</p><form method="post" action="/v1/members/connect/approve?id=${id}"><input type="hidden" name="csrf" value="${item.csrf}"><label>확인 코드 <input name="userCode" required maxlength="9" autocomplete="off"></label><button type="submit">이 기기 연결 승인</button></form></html>`;
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-store',
        // Preserve same-origin form POST Origin; keep cross-origin referrers suppressed.
        'referrer-policy': 'same-origin',
        'content-security-policy': "default-src 'none'; style-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } });
    }
    if (request.method !== 'POST') return response({ error: 'method-not-allowed' }, 405);
    if (request.headers.get('origin') !== options.origin || item.code) return response({ error: 'approval-refused' }, 403);
    const text = await readTextBounded(request, 512, bodyReadTimeoutMs);
    if (text === null) return response({ error: 'invalid-request' }, 400);
    const form = new URLSearchParams(text);
    const suppliedCode = form.get('userCode');
    if (form.getAll('csrf').length !== 1 || form.get('csrf') !== item.csrf
      || form.getAll('userCode').length !== 1 || !suppliedCode || !/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(suppliedCode)
      || [...form.keys()].some(key => key !== 'csrf' && key !== 'userCode')
      || !timingSafeEqual(createHash('sha256').update(suppliedCode).digest(), item.userCodeHash)) {
      return response({ error: 'approval-refused' }, 403);
    }
    if (!options.store.createAppAuthCode) return response({ error: 'issuer-unavailable' }, 503);
    // Body reads yield to other approvals and the expiry timer. Claim this item before issuing.
    if (pending.get(id) !== item || item.expiresAt <= now() || item.previewMemberId !== memberId
      || item.code || item.issuing) return response({ error: 'approval-refused' }, 403);
    try {
      if (!options.store.activeForAuth(memberId)) {
        pending.delete(id);
        return response({ error: 'unauthorized' }, 401);
      }
    } catch { return response({ error: 'member-state-unavailable' }, 503); }
    item.issuing = true;
    try {
      const at = new Date(now()).toISOString();
      const slot = options.store.ensureNativeAppSlotForMember(memberId, at);
      if (!slot) {
        pending.delete(id);
        return response({ error: 'app-slot-unavailable' }, 503);
      }
      if (pending.get(id) !== item || item.expiresAt <= now() || item.previewMemberId !== memberId) {
        pending.delete(id);
        return response({ error: 'approval-refused' }, 403);
      }
      const code = randomBytes(32).toString('base64url');
      options.store.createAppAuthCode({ code, state: item.state, codeChallenge: item.challenge,
        memberId, appId: slot.appId, expiresAt: new Date(item.expiresAt).toISOString() }, at);
      item.code = code;
      return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><h1>승인 완료</h1><p>TUI로 돌아가 연결을 마치세요.</p></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store',
          'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'" } });
    } catch {
      pending.delete(id);
      return response({ error: 'approval-unavailable' }, 503);
    }
  } };
}
