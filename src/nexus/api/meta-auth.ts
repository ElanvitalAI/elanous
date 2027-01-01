// CHAIN-CUT-META-API — the NEXUS request auth gate (same-origin · bearer · temp/setup tokens · relay-host member),
// moved verbatim out of meta-api.ts so sibling handlers import the gate without the router. meta-api.ts re-exports it.
import type { Later } from '../../members/later.js';
import { matchTempToken } from '../../auth/temp-tokens.js';
import { matchPhoneKey } from '../../auth/phone-keys.js';
import { requestDevice } from './request-device.js';
import { matchSetupBearer } from '../../auth/setup-link-tokens.js';
import { isSameOriginRequest, isTrustedSameOriginPeer } from '../../boot/check-same-origin.js';
import { record as recordAuthTrace } from './auth-trace.js';
import { jsonResponse } from './json-response.js';
import { cameFromOutside, outsideAllowed } from '../../hq-door/outside.js';
/** The slice of MetaApiOpts the auth gate reads. Structural, so a full MetaApiOpts (meta-api-opts.ts) passes as-is —
 *  and this leaf never imports the option bag, whose field types (session history · tool surface · intake store …)
 *  sit inside the import tangle. */
export interface MetaAuthOpts {
  bearerToken?: string;
  noAuth?: boolean;
  relayHostChannelMember?: (req: Request) => { memberId: string } | null;
  resolveVerifiedOwner?: (req: Request) => Later<{ id: string } | undefined>;
}

type AuthReason =
  | 'noauth'
  | 'same-origin'
  | 'untrusted-same-origin-peer'
  | 'bearer-match'
  | 'temp-token'
  | 'relay-host-member'
  | 'relay-host-webchat-session'
  | 'setup-bearer'
  | 'setup-scope-denied'
  | 'hq-outside'
  | 'hq-outside-denied'
  | 'no-bearer-configured'
  | 'missing-auth-header'
  | 'bearer-length-mismatch'
  | 'bearer-mismatch';

type PublicAuthFailureReason =
  | 'no-bearer-configured'
  | 'missing-auth-header'
  | 'invalid-bearer';

function publicAuthFailureReason(reason: AuthReason): PublicAuthFailureReason {
  switch (reason) {
    case 'no-bearer-configured':
    case 'missing-auth-header':
      return reason;
    case 'untrusted-same-origin-peer':
    case 'bearer-length-mismatch':
    case 'bearer-mismatch':
    case 'hq-outside-denied':
      return 'invalid-bearer';
    default:
      throw new Error(`Cannot create an auth failure response for ${reason}`);
  }
}

const authPeerAddresses = new WeakMap<Request, string | undefined>();

/** Register the transport peer before routing so existing checkAuth callers
 * retain their signature. Undefined is intentionally recorded as unknown and
 * therefore cannot unlock the same-origin bypass. */
export function registerAuthPeerAddress(req: Request, peerAddress: string | undefined): void {
  authPeerAddresses.set(req, peerAddress);
}

/** Transport-only address captured by server.requestIP; never trust Host/forwarded headers. */
export function getAuthPeerAddress(req: Request): string | undefined {
  return authPeerAddresses.get(req);
}

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — bare `<handle>.elanous.app`
 * 회원 채팅 쌍이 릴레이 호스트 신뢰채널로 들어왔음을 새기는 표시. 값은 그 핸들의
 * 핀 소유자 memberId 다. 표시는 오직 릴레이 배선(NEXUS HTTP 서버 안의
 * forwardApi)만 남기므로 공개 인터넷 요청은 결코 표시될 수 없고, 미표시 요청은
 * «신뢰채널 아님»으로 읽힌다 — registerAuthPeerAddress 의 «undefined 도 의도적
 * 기록» 패턴과 같은 폐쇄 원칙이다.
 */
const relayHostChannelRequests = new WeakMap<Request, { memberId: string; webChatMemberId?: string }>();

/** Mark a request as relay-host-channel chat-pair traffic for `pinOwnerMemberId`.
 * `webChatMemberId` (WEBCHAT-SESSION-HANDOFF JUD must ⓑ) is the member a live derived
 * `wcs_` web-chat session cookie on that request resolved to — handle, expiry and revocation
 * already checked by the handoff ledger. Call sites live inside the NEXUS HTTP server's relay
 * wiring only. */
export function registerRelayHostChannelRequest(req: Request, pinOwnerMemberId: string, webChatMemberId?: string): void {
  relayHostChannelRequests.set(req, { memberId: pinOwnerMemberId, ...(webChatMemberId ? { webChatMemberId } : {}) });
}

function setupRouteAllowed(req: Request): boolean {
  const path = new URL(req.url).pathname;
  if (path.startsWith('/v1/setup/')) return true;
  return (req.method === 'POST' && path === '/v1/prompt/stream')
    || (req.method === 'GET' && (
      /^\/v1\/sessions\/store\/[^/]+$/.test(path)
      || path === '/v1/chat/events'
      || path === '/v1/harness/runs'
    ));
}

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 릴레이 신뢰채널 emt_ 갈래가
 * 승인하는 경로는 회원 웹채팅 채팅 쌍뿐이다(setupRouteAllowed 의 채팅 팔과 같은
 * 두 경로). 다른 경로는 표시가 있어도 아래 기존 갈래로 흘러 401 이 된다.
 */
export function relayHostChatRouteAllowed(req: Request): boolean {
  const path = new URL(req.url).pathname;
  return (req.method === 'POST' && path === '/v1/prompt/stream')
    || (req.method === 'GET' && path === '/v1/chat/events');
}

/**
 * WEBCHAT-SESSION-HISTORY-PERSIST — 회원 웹채팅이 자기 대화 목록·내용을 읽는 두 경로
 * (GET /v1/sessions/store · GET /v1/sessions/store/:id). checkAuth 를 넓히지 않는다 —
 * 이 경로의 회원 갈래는 sessions-store 가 회원 스코프(자기 소유 세션만)로 따로 연다.
 */
export function relayHostSessionReadRouteAllowed(req: Request): boolean {
  if (req.method !== 'GET') return false;
  const path = new URL(req.url).pathname;
  return path === '/v1/sessions/store' || /^\/v1\/sessions\/store\/[^/]+$/.test(path);
}

/** Member-scoped management is confined to one stored conversation. */
export function relayHostSessionWriteRouteAllowed(req: Request): boolean {
  const path = new URL(req.url).pathname;
  if (req.method === 'POST') return /^\/v1\/sessions\/store\/[^/]+\/messages$/.test(path);
  if (req.method !== 'PATCH' && req.method !== 'DELETE') return false;
  return /^\/v1\/sessions\/store\/[^/]+$/.test(path);
}

/**
 * WEBCHAT-SESSION-HISTORY-PERSIST — 릴레이 신뢰채널로 들어온 회원 웹채팅 요청의 memberId.
 * decideAuth 의 두 회원 갈래와 같은 증명만 받는다: 릴레이 배선이 새긴 표시 ⊕
 * (살아 있는 emt_ 회원 토큰 · 또는 wcs_ 파생 세션) ⊕ 핀 소유자 일치. 그 밖은 undefined.
 */
export function relayHostWebChatMember(req: Request, opts: MetaAuthOpts): string | undefined {
  const channel = relayHostChannelRequests.get(req);
  if (!channel) return undefined;
  const offered = req.headers.get('authorization');
  if (offered?.startsWith('Bearer emt_')) {
    const member = opts.relayHostChannelMember?.(req);
    if (member && member.memberId === channel.memberId) return member.memberId;
  }
  if (channel.webChatMemberId && channel.webChatMemberId === channel.memberId) return channel.webChatMemberId;
  return undefined;
}

function decideAuth(req: Request, opts: MetaAuthOpts): { ok: boolean; reason: AuthReason } {
  // HQ-OUTSIDE — the key of the headquarters' outside door opens its written list and nothing else, whatever else the request says of itself and
  // also where this computer asks nobody for a key.
  if (cameFromOutside(req)) return outsideAllowed(req) ? { ok: true, reason: 'hq-outside' } : { ok: false, reason: 'hq-outside-denied' };
  if (opts.noAuth) return { ok: true, reason: 'noauth' };
  const offered = req.headers.get('authorization');
  if (offered?.startsWith('Bearer elsb_')) {
    const owner = decideBearer(req, opts);
    if (owner.ok) return owner;
    const bearer = offered.slice('Bearer '.length).trim();
    if (!matchSetupBearer(bearer)) return { ok: false, reason: 'bearer-mismatch' };
    return setupRouteAllowed(req)
      ? { ok: true, reason: 'setup-bearer' }
      : { ok: false, reason: 'setup-scope-denied' };
  }
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — bare 오리진 회원 PWA 가
  // 채팅 쌍에 실어온 emt_ 회원 토큰 갈래. 릴레이 신뢰채널 표시(릴레이 배선만
  // 새김) + 채팅 2경로 + 살아있는 회원 토큰(주입된 검증기) + 핀 소유자 일치가
  // 모두 참일 때만 회원 신원으로 승인한다. 하나라도 어긩나면 아래 기존 갈래로
  // 흘러 401 로 폐쇄된다(공개 인터넷 요청은 표시 자체가 불가능하다).
  if (offered?.startsWith('Bearer emt_')) {
    const channel = relayHostChannelRequests.get(req);
    const verifier = opts.relayHostChannelMember;
    const member = channel && relayHostChatRouteAllowed(req) && verifier
      ? verifier(req)
      : null;
    if (channel && member && member.memberId === channel.memberId) {
      return { ok: true, reason: 'relay-host-member' };
    }
  }
  // WEBCHAT-SESSION-HANDOFF (JUD must ⓑ) — the bare-origin PWA after a handoff carries no emt_,
  // only the derived wcs_ session cookie the exchange set. The relay wiring resolved it against
  // the handoff ledger (same handle · not expired · not revoked); it opens the same two chat
  // routes only, and only for the pin owner. Anything else falls through to the 401 below.
  const webChat = relayHostChannelRequests.get(req);
  if (webChat?.webChatMemberId && relayHostChatRouteAllowed(req) && webChat.webChatMemberId === webChat.memberId) {
    return { ok: true, reason: 'relay-host-webchat-session' };
  }
  const peerAddress = authPeerAddresses.get(req);
  if (isSameOriginRequest(req, peerAddress)) return { ok: true, reason: 'same-origin' };
  const peerRejected = req.headers.get('sec-fetch-site') === 'same-origin'
    && !isTrustedSameOriginPeer(peerAddress);
  return decideBearer(req, opts, peerRejected);
}

function decideBearer(req: Request, opts: MetaAuthOpts, peerRejected = false): { ok: boolean; reason: AuthReason } {
  const token = opts.bearerToken;
  if (!token) return { ok: false, reason: peerRejected ? 'untrusted-same-origin-peer' : 'no-bearer-configured' };
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) {
    return { ok: false, reason: peerRejected ? 'untrusted-same-origin-peer' : 'missing-auth-header' };
  }
  const offered = auth.slice('Bearer '.length).trim();
  // 단기 소유자 토큰(`elanous token issue` · 해시·만료 대조) — 소유자 토큰과 같은 권한 · 수명만 짧다.
  if (offered.startsWith('elt_') && matchTempToken(offered)) return { ok: true, reason: 'temp-token' };
  // A phone of the person: its own key, good for what the person can do here, and ended alone.
  if (matchPhoneKey(offered, { device: requestDevice(req) })) return { ok: true, reason: 'temp-token' };
  if (offered.length !== token.length) return { ok: false, reason: 'bearer-length-mismatch' };
  let diff = 0;
  for (let i = 0; i < offered.length; i += 1) {
    diff |= offered.charCodeAt(i) ^ token.charCodeAt(i);
  }
  return diff === 0
    ? { ok: true, reason: 'bearer-match' }
    : { ok: false, reason: 'bearer-mismatch' };
}

/** Bearer-only credential check that ignores the same-origin shortcut. `checkAuth` returns
 * `same-origin` before it ever looks at the Authorization header, so a paired PWA that sends its
 * token is still reported as same-origin — write paths that must not trust same-origin alone
 * (graph approvals) ask this instead. Returns the credential kind, or undefined if none matched. */
export function bearerCredential(req: Request, opts: MetaAuthOpts): 'noauth' | 'bearer-match' | 'temp-token' | undefined {
  if (cameFromOutside(req)) return undefined;
  if (opts.noAuth) return 'noauth';
  const decision = decideBearer(req, opts);
  return decision.ok && (decision.reason === 'bearer-match' || decision.reason === 'temp-token') ? decision.reason : undefined;
}

// Exported so sibling NEXUS API modules (e.g. T5.G `tasks-scheduler.ts`)
// can reuse the exact same gate — same-origin + constant-time bearer
// check — without duplicating security-sensitive code.
const authDecisions = new WeakMap<Request, { ok: boolean; reason: AuthReason }>();

export function setupBearerScopeDenied(req: Request, opts: MetaAuthOpts): boolean {
  return decideAuth(req, opts).reason === 'setup-scope-denied';
}

export function checkAuth(req: Request, opts: MetaAuthOpts): boolean {
  const decision = decideAuth(req, opts);
  authDecisions.set(req, decision);
  // In-memory ring buffer trace — see `auth-trace.ts`. Sync, no IO.
  // Captures EVERY decision (ok + fail) so the user can see "PWA
  // settings hit /v1/tools and we returned X because Y" without
  // tailing daemon logs. Surfaced via GET /v1/diag/auth-trace.
  let pathname = req.url;
  try { pathname = new URL(req.url).pathname; } catch { /* keep raw */ }
  recordAuthTrace({
    ts: Date.now(),
    method: req.method,
    path: pathname,
    ok: decision.ok,
    reason: decision.reason,
    sfs: req.headers.get('sec-fetch-site'),
    origin: req.headers.get('origin'),
    host: req.headers.get('host'),
    referer: req.headers.get('referer'),
    hasBearer: Boolean(opts.bearerToken),
    peerAddress: authPeerAddresses.get(req),
  });
  return decision.ok;
}

/** RELEASE-HUMAN-PROOF-TRUST-ROOT — did the preceding `checkAuth` pass on the OWNER credential (bearer · short owner token ·
 * same-origin PWA)? Member/setup/noauth passes are not the owner and never get a release approval proof. */
export function ownerCredentialAuth(req: Request): boolean {
  const reason = authDecisions.get(req)?.reason;
  return reason === 'bearer-match' || reason === 'temp-token' || reason === 'same-origin';
}

/** Did the preceding `checkAuth` pass on a KEY of the owner (bearer · short owner token)? A page that only comes from
 *  this origin does not count: a made app's page in the same browser comes from it too. */
export function ownerKeyAuth(req: Request): boolean {
  const reason = authDecisions.get(req)?.reason;
  return reason === 'bearer-match' || reason === 'temp-token';
}

/** Return the safe public reason for a preceding failed `checkAuth` call.
 * Internal auth diagnostics stay in the trace; bearer mismatch variants
 * intentionally collapse here to avoid exposing token-length information. */
export function authFailureResponse(req: Request, opts: MetaAuthOpts): Response {
  const decision = authDecisions.get(req) ?? decideAuth(req, opts);
  if (decision.reason === 'setup-scope-denied') return jsonResponse({ error: 'forbidden' }, 403);
  return jsonResponse({ error: 'unauthorized', reason: publicAuthFailureReason(decision.reason) }, 401);
}

/** Relay-host channel mark registered for this request (relay wiring only) — read-only view for the prompt route. */
export function relayHostChannelRequest(req: Request): { memberId: string; webChatMemberId?: string } | undefined {
  return relayHostChannelRequests.get(req);
}

export async function promptVerifiedOwner(req: Request, opts: MetaAuthOpts): Promise<{ id: string } | undefined> {
  const owner = await opts.resolveVerifiedOwner?.(req);
  return typeof owner?.id === 'string' && owner.id.trim() ? { id: owner.id.trim() } : undefined;
}
