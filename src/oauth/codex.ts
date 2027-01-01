// ── OpenAI Codex OAuth (RFC 8628 device-code flow) ──
//
// Codex uses the OAuth 2.0 Device Authorization Grant — the same flow
// the official Codex CLI ships. Implementation borrowed directly from
// hermes-agent's hermes_cli/auth.py `_codex_device_code_login()`. Three
// HTTP endpoints:
//
//   POST auth.openai.com/api/accounts/deviceauth/usercode
//     → { user_code, device_auth_id, interval }
//   POST auth.openai.com/api/accounts/deviceauth/token
//     → 200 { authorization_code, code_verifier, expires_in }    (ready)
//     → 403/404                                                    (wait)
//   POST auth.openai.com/oauth/token                 (exchange + refresh)
//     grant_type=authorization_code | refresh_token
//
// The device flow has no localhost callback: the user opens
// https://auth.openai.com/codex/device in ANY browser (their phone works),
// types the short user_code, and the CLI polls the token endpoint until
// the server flips to 200.
//
// Refresh tokens are SINGLE-USE — the server rotates them on every
// refresh call, so we always persist both access+refresh after every
// round trip, and the oauth-store layer mirrors them to ~/.codex so
// the official CLI stays in sync.

import { HQ_UNCONFIRMED } from './headquarters-refusal.js';
import { CodexDeviceCodeExpiredError } from './codex-login-assist.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import { createHash } from 'node:crypto';
import { DEFAULT_CODEX_ACCOUNT, codexStoreKey, isValidAccountName, effectiveCodexHome, type CodexAccountResolution } from './codex-account.js';
import { importCodexAccountFromHome, resolveCodexAccountForRun } from './codex-account-store.js';
import { effectiveCodexAccountName } from './codex-account-override.js';
import { CodexAccountRefusedError } from '../kit/resource-facts/codex-account-refusal.js';
import { decodeJWTPayload, extractChatGPTClaims } from './jwt.js';
import { authStorePath, isUnderTestRunner } from './store.js';
import { codexAccountReadStorePath, codexHomeAccessState, codexOwnerMirrorAuthPath, derivedCodexOwnerStorePath, explicitlySelectedUniverse, shouldPreferHostCodexMirror, shouldUseCodexOwnerMirror, readCodexOwnerAccessMirror } from './codex-owner-mirror.js';
import { resolveCodexCredentialOwnerHost } from '../nexus/config/secrets/cred-owner.js';
import { codexHealthCredential, recordCodexUnauthorized } from './codex-account-health.js';
import { getUserConfig } from '../user-config.js';
import { debug } from '../debug/log.js';
import { logWhenChanged } from '../debug/log-change.js';
import { canBeSavedBeside } from '../storage/can-save-beside.js';
import { assertCodexLeaseUsable, isCodexLeaseEntry } from '../secret/codex-lease-guard.js';
import { platform, release, arch } from 'node:os';
import {
  saveTokens, loadTokens, expiresAtFromSeconds,
  isExpiringSoon, reconcileCodexTokensFromMirror,
  type OAuthTokens, type ProviderAuthState,
} from './store.js';

export const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_DEVICE_USERCODE_URL = 'https://auth.openai.com/api/accounts/deviceauth/usercode';
export const CODEX_DEVICE_TOKEN_URL = 'https://auth.openai.com/api/accounts/deviceauth/token';
export const CODEX_OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_DEVICE_LOGIN_URL = 'https://auth.openai.com/codex/device';
export const CODEX_REDIRECT_URI = 'https://auth.openai.com/deviceauth/callback';
export const CODEX_API_BASE_URL = 'https://chatgpt.com/backend-api/codex';

/** Refresh expiry buffer — mirror hermes's 120s. */
export const CODEX_REFRESH_BUFFER_MS = 120 * 1000;
const DEFAULT_MAX_WAIT_MS = 15 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 3_000;

// ── Codex client User-Agent (model-gating header) ─────────────────────
//
// OpenAI's Codex Responses backend gates model access (e.g. `gpt-5.5`) on
// the Codex client VERSION, which it parses from the `User-Agent` header the
// official CLI sends:
//
//   codex_cli_rs/<version> (<os> <os_ver>; <arch>) <terminal>
//
// (ref: codex-rs/login/src/auth/default_client.rs `get_codex_user_agent`).
// elanous's Responses provider historically sent only the `originator` header
// with NO User-Agent, so the backend treated elanous as an unknown/old Codex
// and rejected newer models with "The '<model>' model requires a newer
// version of Codex. Please upgrade to the latest app or CLI" — even though
// the user's own `codex` binary supports them (verified: `codex --yolo`
// runs gpt-5.5 on the same machine where elanous's Responses path 400s).
//
// We advertise the version of the ACTUAL `codex` binary on PATH (the same
// one the codex-app-server backend spawns), so elanous tracks the user's
// upgrades automatically. Detection is memoized; when no `codex` is found we
// fall back to a recent known-good constant.
const CODEX_ORIGINATOR = 'codex_cli_rs';
/** Last-resort version when no `codex` binary is on PATH. Bump as OpenAI
 *  raises the version floor for new models. */
const FALLBACK_CODEX_VERSION = '0.137.0';

let cachedCodexVersion: string | null = null;
function detectCodexVersion(): string {
  if (cachedCodexVersion) return cachedCodexVersion;
  try {
    // Same binary the codex-app-server backend spawns (`codex` on PATH).
    const out = execFileSync('codex', ['--version'], {
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const m = out.match(/(\d+\.\d+\.\d+)/);
    if (m) {
      cachedCodexVersion = m[1];
      return cachedCodexVersion;
    }
  } catch {
    /* `codex` not on PATH (API-key-only host etc.) — use the fallback. */
  }
  cachedCodexVersion = FALLBACK_CODEX_VERSION;
  return cachedCodexVersion;
}

let cachedCodexUserAgent: string | null = null;
/** Codex-style User-Agent the OpenAI backend parses for model gating.
 *  Mirrors codex-rs `get_codex_user_agent`'s prefix. Memoized. */
export function getCodexUserAgent(): string {
  if (cachedCodexUserAgent) return cachedCodexUserAgent;
  const osType = platform() === 'darwin' ? 'Mac OS'
    : platform() === 'win32' ? 'Windows'
    : platform() === 'linux' ? 'Linux'
    : platform();
  cachedCodexUserAgent =
    `${CODEX_ORIGINATOR}/${detectCodexVersion()} (${osType} ${release()}; ${arch()})`;
  return cachedCodexUserAgent;
}

/** Test seam — clear memoized version/User-Agent. */
export function resetCodexUserAgentCacheForTesting(): void {
  cachedCodexVersion = null;
  cachedCodexUserAgent = null;
}

// ── HTTP shapes ──────────────────────────────────────────────────────

interface UserCodeResponse {
  user_code: string;
  device_auth_id: string;
  interval?: number;
  expires_in?: number;
  verification_uri_complete?: string;
  verification_uri?: string;
}

interface PollSuccessResponse {
  authorization_code: string;
  code_verifier: string;
  expires_in?: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

export interface CodexLoginProgress {
  type: 'user_code' | 'polling' | 'exchanging' | 'saved';
  userCode?: string;
  loginUrl?: string;
  /** Poll attempt number (1-indexed) for 'polling' events. */
  pollAttempt?: number;
}

export interface CodexLoginOpts {
  fetchImpl?: typeof fetch;
  /** Sleep fn — tests inject a pass-through / fast stub. Default uses setTimeout. */
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Observer for stage transitions (user_code shown, polling, etc.). */
  onProgress?: (p: CodexLoginProgress) => void;
  /** Override polling cap (ms). */
  maxWaitMs?: number;
  /** Override initial poll interval (ms). Server's `interval` still wins when larger. */
  pollIntervalMs?: number;
  /** For tests — skip the Codex CLI dual-write. */
  mirrorCodex?: boolean;
  /** Abort the interactive device-code flow (for example, Ctrl-C in first-run setup). */
  signal?: AbortSignal;
}

// ── Helpers ──────────────────────────────────────────────────────────

async function postJson<T>(fetchImpl: typeof fetch, url: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; body: T | null }> {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  let parsed: T | null = null;
  try { parsed = await res.json() as T; } catch { parsed = null; }
  return { status: res.status, body: parsed };
}

async function postForm<T>(fetchImpl: typeof fetch, url: string, fields: Record<string, string>, signal?: AbortSignal): Promise<{ status: number; body: T | null }> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.append(k, v);
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: params.toString(),
    ...(signal ? { signal } : {}),
  });
  let parsed: T | null = null;
  try { parsed = await res.json() as T; } catch { parsed = null; }
  return { status: res.status, body: parsed };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  const activeSignal = signal;
  if (!activeSignal) return new Promise(resolve => setTimeout(resolve, ms));
  const requiredSignal = activeSignal;
  requiredSignal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      requiredSignal.removeEventListener('abort', abort);
      reject(requiredSignal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    function done() {
      requiredSignal.removeEventListener('abort', abort);
      resolve();
    }
    requiredSignal.addEventListener('abort', abort, { once: true });
  });
}

function withAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
    );
  });
}

// ── Primitives (exported for tests + custom flows) ───────────────────

export async function requestDeviceCode(opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}): Promise<UserCodeResponse> {
  const f = opts.fetchImpl ?? fetch;
  const { status, body } = await postJson<UserCodeResponse>(f, CODEX_DEVICE_USERCODE_URL, {
    client_id: CODEX_OAUTH_CLIENT_ID,
  }, opts.signal);
  if (status !== 200 || !body || !body.device_auth_id || !body.user_code) {
    throw new Error(`codex deviceauth/usercode failed: status=${status}`);
  }
  return body;
}

/** Poll the device-code endpoint once. Returns null when the server
 *  says "not ready" (403/404) and the caller should keep polling. */
export async function pollDeviceCode(
  deviceAuthId: string,
  userCode: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<PollSuccessResponse | null> {
  const f = opts.fetchImpl ?? fetch;
  const { status, body } = await postJson<PollSuccessResponse>(f, CODEX_DEVICE_TOKEN_URL, {
    device_auth_id: deviceAuthId,
    user_code: userCode,
  }, opts.signal);
  if (status === 200 && body && body.authorization_code && body.code_verifier) return body;
  // 403 / 404 mean "pending" per hermes's observed behaviour; any
  // other unexpected code is an error.
  if (status === 403 || status === 404) return null;
  // Some deployments return 400 with { error: 'authorization_pending' } —
  // tolerate as pending.
  const err = (body as any)?.error;
  if (err === 'authorization_pending' || err === 'slow_down') return null;
  if (err === 'expired_token') throw new CodexDeviceCodeExpiredError(`codex deviceauth poll failed: status=${status} error=expired_token`);
  throw new Error(`codex deviceauth poll failed: status=${status} error=${err ?? 'n/a'}`);
}

export async function exchangeDeviceAuthCode(
  authorizationCode: string,
  codeVerifier: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<TokenResponse> {
  const f = opts.fetchImpl ?? fetch;
  const { status, body } = await postForm<TokenResponse>(f, CODEX_OAUTH_TOKEN_URL, {
    grant_type: 'authorization_code',
    code: authorizationCode,
    redirect_uri: CODEX_REDIRECT_URI,
    client_id: CODEX_OAUTH_CLIENT_ID,
    code_verifier: codeVerifier,
  }, opts.signal);
  if (status !== 200 || !body || !body.access_token || !body.refresh_token) {
    throw new Error(`codex oauth/token exchange failed: status=${status}`);
  }
  return body;
}

export async function refreshCodexTokens(
  refreshToken: string,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<TokenResponse> {
  const f = opts.fetchImpl ?? fetch;
  const { status, body } = await postForm<TokenResponse>(f, CODEX_OAUTH_TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: CODEX_OAUTH_CLIENT_ID,
  });
  if (status !== 200 || !body || !body.access_token || !body.refresh_token) {
    throw new Error(`codex refresh failed: status=${status}`);
  }
  return body;
}

// ── Orchestrator ─────────────────────────────────────────────────────

/** Run the full device-code flow: request user_code → poll until the
 *  user completes login → exchange auth code → persist tokens.
 *  Returns the final ProviderAuthState. Throws on timeout, cancellation,
 *  or any non-recoverable HTTP error. */
export async function loginWithCodex(opts: CodexLoginOpts = {}): Promise<ProviderAuthState> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleepImpl ?? defaultSleep;
  const maxWait = opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const reportedInterval = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const onProgress = opts.onProgress ?? (() => {});

  // 1) Request user_code.
  opts.signal?.throwIfAborted();
  const userCode = await requestDeviceCode({ fetchImpl, signal: opts.signal });
  const serverInterval = typeof userCode.interval === 'number' ? userCode.interval * 1000 : 0;
  const pollInterval = Math.max(reportedInterval, serverInterval || 0);
  onProgress({ type: 'user_code', userCode: userCode.user_code,
    loginUrl: userCode.verification_uri_complete || userCode.verification_uri || CODEX_DEVICE_LOGIN_URL });

  // 2) Poll until ready or timeout.
  const startedAt = Date.now();
  let pollResp: PollSuccessResponse | null = null;
  let attempt = 0;
  while (Date.now() - startedAt < maxWait) {
    attempt++;
    await withAbort(sleep(pollInterval, opts.signal), opts.signal);
    opts.signal?.throwIfAborted();
    onProgress({ type: 'polling', pollAttempt: attempt });
    pollResp = await pollDeviceCode(userCode.device_auth_id, userCode.user_code, { fetchImpl, signal: opts.signal });
    opts.signal?.throwIfAborted();
    if (pollResp) break;
  }
  if (!pollResp) {
    throw new CodexDeviceCodeExpiredError(`codex login timed out after ${Math.round((Date.now() - startedAt) / 1000)}s — user did not complete sign-in`);
  }

  // 3) Exchange auth code + verifier.
  onProgress({ type: 'exchanging' });
  const tokenResp = await exchangeDeviceAuthCode(pollResp.authorization_code, pollResp.code_verifier, { fetchImpl, signal: opts.signal });
  opts.signal?.throwIfAborted();

  // 4) Persist.
  const tokens: OAuthTokens = {
    accessToken: tokenResp.access_token,
    refreshToken: tokenResp.refresh_token,
    ...(tokenResp.id_token ? { idToken: tokenResp.id_token } : {}),
    expiresAt: expiresAtFromSeconds(tokenResp.expires_in),
    scope: tokenResp.scope,
    tokenType: tokenResp.token_type ?? 'Bearer',
  };
  const state = saveTokens('openai-codex', tokens, {
    authMode: 'chatgpt',
    mirrorCodex: opts.mirrorCodex,
  });
  onProgress({ type: 'saved' });
  return state;
}

/**
 * Codex auth resolver — the SINGLE entry every codex token consumer should
 * use. Treats `~/.codex/auth.json` (shared with the official `codex` CLI) as
 * a co-equal source of truth rather than a one-way mirror:
 *
 *   1. Reconcile with the `~/.codex` mirror → adopt whichever store holds the
 *      fresher access token. The official CLI may have rotated tokens since
 *      elanous last wrote, so elanous's own copy can be stale (and its refresh
 *      token already revoked).
 *   2. Within validity → return as-is (no refresh).
 *   3. Otherwise refresh; rotating tokens persist to BOTH stores (saveTokens
 *      mirrors to `~/.codex`).
 *   4. If the refresh is REJECTED — the other consumer rotated our refresh
 *      token out from under us between (1) and now, the concurrent-refresh
 *      race — reconcile ONCE more and use the freshest token on file. Only
 *      when BOTH stores are dead do we surface an actionable re-login error.
 *
 * Returns null when no codex tokens exist. `apikey`-mode states with no
 * expiry pass straight through (no OAuth refresh).
 */
/** 이 계정의 미러 경로. ⛔ 기본 계정만 종전 규칙(CODEX_HOME || ~/.codex)이고,
 *  이름 계정은 «기록에 저장된 홈»만 쓴다. 모르면 undefined — 어느 미러도 안 본다.
 *  ⭐ 홈 판정 자체는 `effectiveCodexHome()` «하나»가 낸다 — 표면(`account list`)이 같은 자를 쓴다(4R must-fix). */
function codexMirrorPathFor(
  account: CodexAccountResolution,
  stored: { codexHome?: string } | null,
): string | undefined {
  const { home } = effectiveCodexHome(account, stored);
  return home ? join(home, 'auth.json') : undefined;
}

/** 자격 갱신 경로의 관측 — ⛔ **토큰·리프레시 토큰은 «절대» 싣지 않는다**(이름·판정·수명만).
 *
 *  ⛔⭐ 왜 이것이 필요한가 (2026-08-18 실측): 이 파일의 갱신 경로에 관측이 «0건»이었다.
 *  코드로는 「배선됐다」를 말할 수 있는데 ***「돌았나 · 성공했나 · 몇 번 갱신했나」를 못 쟀다.***
 *  107차 codex 유료 크레딧 사건이 늦게 잡힌 것과 같은 축이다 — 과금 경로가 바뀌는 사건은 «항상» 남긴다.
 *  ⚠️ deferred require — oauth ↔ debug 모듈 경계를 보존한다(이 파일의 다른 관용구와 동형). */
export type CodexAuthObserver = (event: string, data: Record<string, unknown>) => void;

/** ⛔⭐ 테스트 심 — 3라운드 리뷰 must-fix: 관측을 «넣었는데 무는 테스트가 없었다».
 *  이 저장소가 반복해서 당한 병(형태만 있고 실행 경로에 없다)이라 주입 가능하게 연다.
 *  ⚠️ 기본은 종전과 «같다»(debug.log). 심은 테스트만 준다. */
let codexAuthObserver: CodexAuthObserver | null = null;

export function _setCodexAuthObserverForTesting(observer: CodexAuthObserver | null): void {
  codexAuthObserver = observer;
}

/** 관측 이벤트 «고정 어휘» — 테스트가 이 목록으로 분기 커버를 잰다. */
export const CODEX_AUTH_EVENTS = [
  'no-credential', 'fresh', 'refresh-start', 'refreshed',
  'refresh-lost-race-recovered', 'refresh-rejected-rotating', 'refresh-failed-relogin-required', 'refresh-failed-using-stale',
] as const;

/** One decision per rejected grant; a replacement grant must be able to raise a new card. */
function raiseRejectedDefaultCard(credential: string): void {
  if (!credential) return;
  const ref = `codex-default-relogin:${createHash('sha256').update(credential).digest('hex')}`;
  try {
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    new DecisionLedger().raiseOnce({
      title: 'Codex default 인증 갱신 거부 — 재로그인 필요', category: 'secret',
      scqa: {
        s: 'openai-codex default 저장소의 갱신 요청이 401로 거부됐다.',
        c: '해당 자격은 회전 후보에서 제외되며 다른 정상 계정이 있으면 사용한다.',
        q: 'default 인증을 어떻게 복구하나?',
        a: '자격 소유 호스트에서 elanous login openai-codex로 다시 로그인하고 인증 상태를 확인한다. 토큰을 복사하거나 공유하지 않는다.',
      },
      options: [{ key: 'a', label: '재로그인', consequence: '새 자격으로 default를 복구한다' }, { key: 'b', label: 'default 사용 중지', consequence: '다른 정상 계정으로 계속한다' }],
      recommendation: { option: 'a', why: '거부된 자격은 다시 로그인해야 복구된다' },
      raisedBy: { agent: 'codex-oauth' }, refs: [ref],
    }, ref);
  } catch { debug.log('llm.oauth-refresh', 'default-relogin-card-failed', { provider: 'openai-codex' }, { level: 'warn' }); }
}

function observeCodexAuth(event: string, data: Record<string, unknown>): void {
  const payload = { provider: 'openai-codex', ...data };
  if (codexAuthObserver) { codexAuthObserver(event, payload); return; }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
    debug.log('llm.oauth-refresh', event, payload);
  } catch { /* fail-open — 관측 실패가 인증을 막지 않는다 */ }
}

/** 실패를 «분류»한다 — ⛔⭐ 원문(예외 메시지·응답 본문)은 «싣지 않는다».
 *
 *  🪞 1라운드에 나는 정규식으로 «지우고» 실었다가 2라운드 리뷰에 잡혔다. 그 지적이 옳다:
 *  ***휴리스틱 정화는 「토큰 절대 미포함」을 «보장»하지 못한다*** — 짧거나 특수문자를 낀 토큰이
 *  그물을 빠져나간다. ⇒ 「지우고 싣는다」가 아니라 ***「애초에 안 싣는다」***로 간다.
 *  ⚠️ 디버깅 손실은 인정한다 — 대신 «어느 종류의 실패인가»와 «길이»는 남아 재현 방향을 준다.
 *  ⛔ 새 분류를 더할 때도 «원문 조각을 넣지 마라». 이 함수의 산출은 고정 어휘여야 한다. */
export type CodexAuthErrorKind = 'network' | 'unauthorized' | 'rate-limited' | 'server' | 'timeout' | 'other';

/** 관측에 실을 수 있는 예외 «클래스» 어휘 — ⛔ whitelist 다.
 *  🪞 3라운드 리뷰 must-fix: `err.constructor.name` 을 그대로 실으면 의존성·사용자가 만든
 *  클래스명이 «자유 문자열»로 새어 나간다. ⇒ 아는 이름만 통과시키고 나머지는 'Other' 로 접는다. */
const KNOWN_ERROR_NAMES = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'EvalError', 'URIError', 'AggregateError', 'DOMException', 'AbortError',
]);

export function classifyAuthError(err: unknown): { errorKind: CodexAuthErrorKind; errorName: string; messageLength: number } {
  const rawName = err instanceof Error ? err.constructor.name : typeof err;
  // ⛔ 모르는 이름은 «내보내지 않는다» — 고정 어휘만 나간다.
  const errorName = KNOWN_ERROR_NAMES.has(rawName) || ['string', 'number', 'object', 'undefined', 'boolean', 'symbol', 'function', 'bigint'].includes(rawName)
    ? rawName : 'Other';
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  // ⛔ 아래 판정은 «원문을 읽되 원문을 내보내지 않는다» — 산출은 고정 어휘뿐이다.
  const errorKind: CodexAuthErrorKind =
    /\b(401|403|invalid_grant|unauthorized|forbidden)\b/.test(lower) ? 'unauthorized'
    : /\b(429|rate.?limit|too many requests)\b/.test(lower) ? 'rate-limited'
    : /\b(5\d\d|internal server|bad gateway|service unavailable)\b/.test(lower) ? 'server'
    : /\b(timeout|timed out|etimedout|abort)\b/.test(lower) ? 'timeout'
    : /\b(econnrefused|enotfound|econnreset|network|fetch failed|dns)\b/.test(lower) ? 'network'
    : 'other';
  return { errorKind, errorName, messageLength: raw.length };
}

/** 남은 수명(초). ⛔ 모르면 0 이 아니라 null — 「안 쟀다」와 「만료됐다」는 다른 값이다. */
function remainingSeconds(state: ProviderAuthState | null): number | null {
  const exp = state?.tokens.expiresAt;
  if (exp == null) return null;
  return Math.round((exp - Date.now()) / 1000);
}

/** The owner child borrows fresh access from the host store without reconciling or writing either store. */
function readDerivedOwnerCodexForRun(storePath: string, probe = false) {
  const account = resolveCodexAccountForRun(process.env, { storePath, observeOnly: probe });
  const { storeKey } = account;
  const readOwned = <T>(path: string, read: () => T): T | null => {
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && !stat.isSymbolicLink() && (!process.getuid || stat.uid === process.getuid())) return read();
    } catch { /* classified below */ }
    return null;
  };
  let state = readOwned(storePath, () => loadTokens(storeKey, storePath));
  const fresh = (entry: ProviderAuthState | null): boolean => {
    const expiry = entry?.tokens?.expiresAt;
    return entry?.authMode === 'chatgpt' && Boolean(entry.tokens?.accessToken)
      && typeof expiry === 'number' && Number.isFinite(expiry) && expiry > Date.now() + CODEX_REFRESH_BUFFER_MS;
  };
  let source = 'owner-store';
  if (state && isCodexLeaseEntry(state)) {
    assertCodexLeaseUsable(state, { storeKey });
  } else if (state?.authMode === 'chatgpt' && state.source !== 'mirror' && !fresh(state)) {
    // The CLI can refresh its authoritative home while the elanous row still carries an old or absent expiry.
    const path = codexMirrorPathFor(account, state);
    const home = path ? readOwned(path, () => codexHomeAccessState(JSON.parse(readFileSync(path, 'utf8')))) : null;
    if (home && fresh(home)) {
      const identity = state.chatGPT?.accountId ?? state.accountUuid;
      const claims = extractChatGPTClaims(home.tokens.accessToken);
      if ((!identity || identity === (claims?.accountId ?? home.accountUuid))
        && (!claims?.accountId || !home.accountUuid || claims.accountId === home.accountUuid)) {
        state = { ...state, ...home, ...(claims ? { chatGPT: claims } : {}) };
        source = 'owner-cli-home';
      }
    }
  }
  if (!state || !fresh(state) || (state.chatGPT?.accountId && state.accountUuid && state.chatGPT.accountId !== state.accountUuid)) {
    if (!probe) observeCodexAuth('no-credential', { storeKey, source });
    throw new Error(`Codex owner store has no fresh access (storeKey=${storeKey})`);
  }
  const { accessToken, expiresAt, tokenType } = state.tokens;
  if (!probe) observeCodexAuth('fresh', { storeKey, source, remainingSeconds: remainingSeconds(state), refreshed: false });
  return { state: { ...state, tokens: { accessToken, expiresAt, tokenType, refreshToken: '' } }, storeKey, storePath };
}

/** Shared remote consumer for availability probes and every Codex provider request.
 *  `storePath` is the file that supplied `state` (config-dir, default-root, or the mirror). */
export function readCodexOwnerMirrorForRun(ownerMirrorPath?: string): { state: ProviderAuthState; storeKey: string; storePath: string } {
  return readCodexOwnerMirror(ownerMirrorPath, false);
}

/** Availability is observational: do not rotate, pin, notify or spend reset allowances. */
export function probeCodexOwnerMirror(): boolean {
  try { readCodexOwnerMirror(undefined, true); return true; } catch { return false; }
}

function readCodexOwnerMirror(ownerMirrorPath: string | undefined, probe: boolean): { state: ProviderAuthState; storeKey: string; storePath: string } {
  const derivedOwnerStore = ownerMirrorPath ? undefined : derivedCodexOwnerStorePath();
  if (derivedOwnerStore) return readDerivedOwnerCodexForRun(derivedOwnerStore, probe);
  const mirrorPath = ownerMirrorPath ?? codexOwnerMirrorAuthPath();
  const storePath = (shouldPreferHostCodexMirror() || ownerMirrorPath || process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH)
    ? mirrorPath : codexAccountReadStorePath(authStorePath());
  const account = resolveCodexAccountForRun(process.env, { storePath, observeOnly: probe });
  // On a fleet nonowner, an isolated store can contain an expired credential
  // with refresh authority. Select the host access mirror before reading it.
  if (!ownerMirrorPath && !shouldPreferHostCodexMirror()) {
    // ⛔⭐ `codexAccountReadStorePath` 와 같은 계약 — 명시적으로 선택된 비운영 우주는
    //   default-root 사다리로 호스트 스토어를 밟지 않는다(2026-11-22 · #126554 실측:
    //   호스트 auth.json 에 실제 `openai-codex:third` 항목이 있어 격리 fixture 를 이겼다).
    const explicitUniverse = explicitlySelectedUniverse();
    for (const [source, path] of [
      ['config-dir', authStorePath()],
      ...(explicitUniverse ? [] : [['default-root', join(prodInstanceRoot(), 'auth.json')]] as const),
    ] as const) {
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) continue;
      } catch { continue; }
      // HQ-VAULT V2: a leased config dir is authoritative for this universe — before expiry it is used, at/after
      // expiry the guard throws «expired». It never falls through to the host mirror or the default root.
      const leased = source === 'config-dir' ? loadTokens(account.storeKey, path) ?? loadTokens('openai-codex', path) : null;
      if (leased && isCodexLeaseEntry(leased)) {
        assertCodexLeaseUsable(leased, { storeKey: account.storeKey });
        if (!probe) observeCodexAuth('fresh', { storeKey: account.storeKey, source: 'lease', remainingSeconds: remainingSeconds(leased), refreshed: false });
        return { state: leased, storeKey: account.storeKey, storePath: path };
      }
      const state = loadTokens(account.storeKey, path);
      if (!state?.tokens.accessToken || typeof state.tokens.expiresAt !== 'number'
        || state.tokens.expiresAt <= Date.now() + CODEX_REFRESH_BUFFER_MS) continue;
      if (state.authMode !== 'chatgpt' || (source === 'default-root' && !(state.chatGPT?.accountId || state.accountUuid))) continue;
      if (state.chatGPT?.accountId && state.accountUuid && state.chatGPT.accountId !== state.accountUuid) continue;
      if (!probe) observeCodexAuth('fresh', { storeKey: account.storeKey, source,
        rootSha256: createHash('sha256').update(dirname(path)).digest('hex').slice(0, 16) });
      return { state, storeKey: account.storeKey, storePath: path };
    }
  }
  const state = readCodexOwnerAccessMirror(account.storeKey, { path: mirrorPath });
  if (!probe) observeCodexAuth('fresh', { storeKey: account.storeKey, source: 'owner-mirror',
    rootSha256: createHash('sha256').update(dirname(mirrorPath)).digest('hex').slice(0, 16) });
  return { state, storeKey: account.storeKey, storePath: mirrorPath };
}

/** The fence said no: this computer is not, or could not be confirmed as, headquarters. One sentence for the person who asked. */
export class CodexHeadquartersUnconfirmedError extends Error {
  readonly code = HQ_UNCONFIRMED;
  constructor(readonly reason: string, holder?: string) {
    super(reason === 'not-holder' && holder ? `Another computer (${holder}) is headquarters now, so this one does not use the Codex subscription.`
      : `This computer could not confirm that it is headquarters (${reason}), so it does not use the Codex subscription for now. It asks again within a minute.`);
    this.name = 'CodexHeadquartersUnconfirmedError';
  }
}

export async function loadFreshCodexAuthState(
  opts: { fetchImpl?: typeof fetch; mirrorCodex?: boolean; ownerMirrorPath?: string;
    onSelectedAccount?: (storeKey: string, storePath: string) => void } = {},
): Promise<ProviderAuthState | null> {
  const derivedOwnerStore = opts.ownerMirrorPath ? undefined : derivedCodexOwnerStorePath();
  if (derivedOwnerStore) {
    const { state, storeKey, storePath } = readDerivedOwnerCodexForRun(derivedOwnerStore);
    opts.onSelectedAccount?.(storeKey, storePath);
    return state;
  }
  const accessOnly = process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1';
  const ownerConfig = getUserConfig();
  const testRunner = isUnderTestRunner();
  // A standalone install has no fleet owner to supply a mirror. Its local login is authoritative.
  const standalone = !accessOnly && !resolveCodexCredentialOwnerHost(ownerConfig);
  let tokenOwnerHost = !shouldUseCodexOwnerMirror(ownerConfig);
  if (tokenOwnerHost && !testRunner && !standalone) {
    const { hqFenceAnswer } = await import('../hq/fence-answer.js');
    const { hqConfigured } = await import('../hq/tick-gate.js');
    const fence = await hqFenceAnswer().decide('ledger-cli'); // never the waiting way: this stands before every request, in the server too
    // Two headquarters must never use one login: refused = no login at all, also not one in this host's store that has not ended yet.
    if (!fence.run && hqConfigured(ownerConfig.hq) && !opts.ownerMirrorPath) throw new CodexHeadquartersUnconfirmedError(fence.reason, fence.holder);
    tokenOwnerHost = fence.run;
  }
  if (!tokenOwnerHost) {
    // A non-owner host reads only the HQ-pushed access snapshot. It never
    // reconciles ~/.codex or reaches the refresh endpoint with local credentials.
    const { state, storeKey, storePath } = readCodexOwnerMirrorForRun(opts.ownerMirrorPath);
    opts.onSelectedAccount?.(storeKey, storePath);
    observeCodexAuth('fresh', { storeKey, remainingSeconds: remainingSeconds(state), refreshed: false, source: 'owner-cli-mirror' });
    return state;
  }
  // ⭐ 어느 «계정»의 토큰인가 — 기본 계정이면 종전과 동일한 키(`openai-codex`)다.
  //   ⛔ 이름 계정이면 그 계정의 스토어 키와 «그 계정의 홈» 미러를 쓴다(A 가 B 를 덮지 않게).
  // ⭐⭐ 그리고 «리밋에 걸렸으면 다른 계정으로 넘긴다»(S4 · 대표 결정).
  //   ⛔ 사람이 명시한 계정은 안 넘긴다 · 「모른다」로도 안 넘긴다 — 판정은 순수 함수가 한다.
  // ⛔⭐ 설정을 «여기서 다시 읽지 않는다» — 해석기 안에 한 자리만 둔다(리뷰 must-fix).
  //   호출자마다 읽으면 「설정 읽기는 한 자리」라는 배선을 호출자가 스스로 깬다.
  let account: ReturnType<typeof resolveCodexAccountForRun>;
  try { account = resolveCodexAccountForRun(); } catch (error) {
    // CODEX-UNNAMED-NEVER-DEFAULT: the named account has no usable login here and default does not stand in for it: no login.
    const named = effectiveCodexAccountName(process.env);
    if (error instanceof CodexAccountRefusedError && error.account === 'default' && named && named !== 'default') return null;
    throw error;
  }
  return loadFreshCodexAccount(opts, account, new Set());
}

/** The HQ-pushed snapshot has a usable token for this very account. */
function ownerMirrorFresh(storeKey: string): boolean {
  const path = codexOwnerMirrorAuthPath();
  try { return !!loadTokens(storeKey, path) && !!readCodexOwnerAccessMirror(storeKey, { path }); } catch { return false; }
}

async function loadFreshCodexAccount(
  opts: { fetchImpl?: typeof fetch; mirrorCodex?: boolean; ownerMirrorPath?: string;
    onSelectedAccount?: (storeKey: string, storePath: string) => void },
  account: ReturnType<typeof resolveCodexAccountForRun>,
  attempted: Set<string>,
): Promise<ProviderAuthState | null> {
  attempted.add(account.storeKey);
  opts.onSelectedAccount?.(account.storeKey, authStorePath());
  const stored = loadTokens(account.storeKey);
  // HQ-VAULT V2 mirror lease: an access-only entry with lease metadata. Use it before expiry; at/after expiry (or once
  // revoked) the guard throws a typed «expired» error and logs `secret.lease.expired`. Never refresh, never fall back.
  const leased = stored;
  if (leased && isCodexLeaseEntry(leased)) {
    assertCodexLeaseUsable(leased, { storeKey: account.storeKey });
    observeCodexAuth('fresh', { storeKey: account.storeKey, source: 'lease', remainingSeconds: remainingSeconds(leased), refreshed: false });
    return leased;
  }
  // ⛔⭐ 기본 루트 낙하는 «기본 계정»만의 사다리다 — 이름 계정이 이 우주 밖 스토어의
  //   같은 키 사본을 주워 오면 아래 미러 바인딩(allowlist 계약)과 어긋나, 실행이
  //   발견이 고르지 않은 사본에 묶인다. 이름 계정의 정본은 선택된 우주 스토어 아니면 소유자 미러다.
  //   ⊕ 명시적으로 선택된 비운영 우주(시험·격리)는 이 사다리로 호스트 스토어를 밟지 않는다
  //   (`codexAccountReadStorePath` · `readCodexOwnerMirrorForRun` 과 같은 계약 · #126554).
  if (!stored && account.storeKey === 'openai-codex' && !explicitlySelectedUniverse()
    && authStorePath() !== join(prodInstanceRoot(), 'auth.json')) {
    const defaultPath = join(prodInstanceRoot(), 'auth.json');
    try {
      const stat = lstatSync(defaultPath);
      if (stat.isFile() && !stat.isSymbolicLink() && (!process.getuid || stat.uid === process.getuid())) {
        const fallback = loadTokens(account.storeKey, defaultPath);
        if (fallback?.authMode === 'chatgpt' && (fallback.chatGPT?.accountId || fallback.accountUuid)
          && fallback.tokens.accessToken && !isExpiringSoon(fallback, CODEX_REFRESH_BUFFER_MS)
          && (!fallback.chatGPT?.accountId || !fallback.accountUuid || fallback.chatGPT.accountId === fallback.accountUuid)) {
          try { logWhenChanged('llm.auth', 'path-found', `run:${defaultPath}`, { source: 'default-root',
            rootSha256: createHash('sha256').update(dirname(defaultPath)).digest('hex').slice(0, 16) }); } catch { /* fail-soft */ }
          opts.onSelectedAccount?.(account.storeKey, defaultPath);
          return fallback;
        }
      }
    } catch { /* continue to owner mirror or local Codex CLI */ }
  }
  if (stored?.source === 'mirror') return readCodexOwnerAccessMirror(account.storeKey, { path: authStorePath() });
  // Discovery can select the owner snapshot; execution must bind the same key.
  // ⛔ The selected account can live in a DIFFERENT store than the one the candidate
  //   builder ranked first — rotation picks the account, the read path only decides
  //   where its entry is. Bind the owner mirror whenever it carries the selected key
  //   (allowlist contract), regardless of which store won the freshness contest.
  // CODEX-STALE-LOGIN-USES-MIRROR — a host with no configured token owner looks standalone, so its old local login won over the live
  //   snapshot HQ pushes (12-22 msb1: a login 42 days past expiry was refreshed, refused, and the turn went on with paid credits).
  const staleHere = stored && isExpiringSoon(stored, 0) && !resolveCodexCredentialOwnerHost(getUserConfig());
  if (!stored || (staleHere && ownerMirrorFresh(account.storeKey))) {
    const mirrorPathForRun = codexOwnerMirrorAuthPath();
    if (loadTokens(account.storeKey, mirrorPathForRun)) {
      // ⛔ 미러에 «그 계정의» 항목이 있는데 못 쓰면(만료·불량) null 로 끝낸다 — 다른 스토어의
      //   다른 계정 자격으로 조용히 넘어가는 것이 이 파일이 막아 온 누출의 정확한 형태다.
      let bound: ProviderAuthState;
      try {
        bound = readCodexOwnerAccessMirror(account.storeKey, { path: mirrorPathForRun });
      } catch {
        observeCodexAuth('no-credential', { storeKey: account.storeKey, mirrorPath: mirrorPathForRun, reason: 'owner-mirror-bind' });
        return null;
      }
      observeCodexAuth('fresh', { storeKey: account.storeKey, source: 'owner-mirror-bind', remainingSeconds: remainingSeconds(bound), refreshed: false });
      opts.onSelectedAccount?.(account.storeKey, mirrorPathForRun);
      return bound;
    }
  }
  // ⛔⭐⭐⭐ 읽기(reconcile) 방향도 «그 계정의 홈»으로만 본다(2R must-fix).
  //   종전엔 기본 미러 경로를 봐서, 이름 계정이 «계정 A 의 미러»를 읽어 정본을 오염시킬 수 있었다.
  //   ⇒ 쓰기만 고치고 읽기를 안 고치면 같은 사고가 «반대 방향»으로 난다.
  const mirrorPath = codexMirrorPathFor(account, stored);
  //   ⛔⭐ 그리고 «채택 결과를 어디에 적나»도 그 계정이다(3R must-fix) — 경로만 계정별로 고르고
  //     영속 키를 기본으로 두면, team 의 미러가 신선할 때 «기본 계정의 정본»이 덮인다.
  const state = mirrorPath
    ? reconcileCodexTokensFromMirror(stored, authStorePath(), mirrorPath, account.storeKey)
    : stored;   // ⛔ 이름 계정인데 홈을 모르면 «어느 미러도» 안 읽는다
  if (!state) {
    observeCodexAuth('no-credential', { storeKey: account.storeKey, mirrorPath: mirrorPath ?? null });
    return null;
  }
  // CODEX-OWNER-SELF-REFRESH — a row with no `tokens` (12-03 gcp1: a test fixture `{ codexHome }`) is «no credential»,
  //   not a crash: the TypeError text («…tokens.expiresAt») was read as «expired» and sent the owner to ask itself for a mirror.
  if (!state.tokens) {
    observeCodexAuth('no-credential', { storeKey: account.storeKey, mirrorPath: mirrorPath ?? null, reason: 'no-tokens' });
    return null;
  }
  if (!isExpiringSoon(state, CODEX_REFRESH_BUFFER_MS)) {
    // ⛔ 「갱신 안 함」도 남긴다 — 안 남기면 「안 돌았다」와 「필요 없었다」가 «같은 침묵»이 된다.
    observeCodexAuth('fresh', {
      storeKey: account.storeKey, remainingSeconds: remainingSeconds(state), refreshed: false,
    });
    return state;
  }
  if (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1') {
    observeCodexAuth('no-credential', { storeKey: account.storeKey, mirrorPath: mirrorPath ?? null, reason: 'access-only-expiring' });
    return null;
  }
  // The server ends the old sign-in as it gives the new one. Where the new one cannot be kept (a write boundary, a full disk) it would be lost.
  if (!canBeSavedBeside(authStorePath())) {
    observeCodexAuth('refresh-skipped-cannot-save', { storeKey: account.storeKey, refreshed: false, remainingSeconds: remainingSeconds(state) });
    if (!isExpiringSoon(state, 0)) return state;
    throw new Error('OpenAI Codex sign-in expired: the sign-in ran out, and it was not renewed because the new one could not be saved here. '
      + 'Send one message in a normal chat, or run `elanous login openai-codex`, then try again.');
  }
  observeCodexAuth('refresh-start', {
    storeKey: account.storeKey, remainingSeconds: remainingSeconds(state),
    mirrorPath: mirrorPath ?? null, bufferMs: CODEX_REFRESH_BUFFER_MS,
  });
  try {
    const fresh = await refreshCodexTokens(state.tokens.refreshToken, { fetchImpl: opts.fetchImpl });
    const updated: OAuthTokens = {
      accessToken: fresh.access_token,
      refreshToken: fresh.refresh_token,
      expiresAt: expiresAtFromSeconds(fresh.expires_in),
      scope: fresh.scope ?? state.tokens.scope,
      tokenType: fresh.token_type ?? state.tokens.tokenType ?? 'Bearer',
    };
    const saved = saveTokens(account.storeKey, updated, {
      authMode: state.authMode,
      ...(opts.mirrorCodex === undefined ? {} : { mirrorCodex: opts.mirrorCodex }),
    });
    observeCodexAuth('refreshed', {
      storeKey: account.storeKey, refreshed: true,
      remainingSeconds: remainingSeconds(saved),
      // ⭐ refresh_token 이 «회전»했나 — 이 값이 미러 다툼 사고의 첫 신호다.
      refreshTokenRotated: updated.refreshToken !== state.tokens.refreshToken,
      mirrorRequested: opts.mirrorCodex !== false,
    });
    return saved;
  } catch (err) {
    // Concurrent-refresh race: re-read both stores — the official codex CLI
    // (or another elanous turn) may have just refreshed, leaving a LIVE token
    // on file even though OUR refresh token got revoked.
    const reconciled = mirrorPath
      ? reconcileCodexTokensFromMirror(loadTokens(account.storeKey), authStorePath(), mirrorPath, account.storeKey)
      : loadTokens(account.storeKey);
    if (reconciled && reconciled.tokens.refreshToken !== state.tokens.refreshToken && !isExpiringSoon(reconciled, 0)) {
      // ⭐ 「내 갱신은 졌지만 남이 이미 갱신해 뒀다」 — 경합의 «정상» 결말이라 실패로 세지 않는다.
      observeCodexAuth('refresh-lost-race-recovered', {
        storeKey: account.storeKey, refreshed: false,
        remainingSeconds: remainingSeconds(reconciled),
        ...classifyAuthError(err),
      });
      return reconciled;
    }
    if (classifyAuthError(err).errorKind === 'unauthorized') {
      try {
        const credential = codexHealthCredential(state.tokens);
        if (recordCodexUnauthorized(authStorePath(), account.storeKey, credential) && account.storeKey === 'openai-codex') {
          raiseRejectedDefaultCard(credential);
        }
      } catch { /* auth failure remains authoritative when health recording fails */ }
      // Let the normal policy select a replacement; explicit accounts and disabled
      // rotation remain pinned. Bound attempts so a broken health store cannot loop.
      const next = resolveCodexAccountForRun();
      if (!attempted.has(next.storeKey)) {
        observeCodexAuth('refresh-rejected-rotating', { storeKey: account.storeKey, nextStoreKey: next.storeKey, refreshed: false });
        return loadFreshCodexAccount(opts, next, attempted);
      }
    }
    // Both stores dead → genuine re-login needed.
    if (isExpiringSoon(state, 0)) {
      observeCodexAuth('refresh-failed-relogin-required', {
        storeKey: account.storeKey, refreshed: false,
        ...classifyAuthError(err),
      });
      throw new Error(
        'OpenAI Codex sign-in expired and token refresh was rejected '
        + `(${err instanceof Error ? err.message : String(err)}). The refresh `
        + 'token was likely rotated by the official `codex` CLI. Re-run '
        + '`elanous login openai-codex` to re-authenticate.',
      );
    }
    // Access token still valid for its last buffer window — proceed with it.
    observeCodexAuth('refresh-failed-using-stale', {
      storeKey: account.storeKey, refreshed: false,
      remainingSeconds: remainingSeconds(reconciled ?? state),
      ...classifyAuthError(err),
    });
    return reconciled ?? state;
  }
}

/** Load + refresh if expiring soon, return a usable OAuthTokens.
 *  Returns null when no tokens are on file. Throws on refresh failure
 *  (caller decides whether to re-prompt `elanous login`).
 *
 *  Thin wrapper over `loadFreshCodexAuthState` (the canonical resolver) so
 *  every consumer follows the shared `~/.codex` source of truth + the
 *  concurrent-refresh race protection. */
export async function getCodexAccessToken(
  opts: { fetchImpl?: typeof fetch; mirrorCodex?: boolean } = {},
): Promise<OAuthTokens | null> {
  const state = await loadFreshCodexAuthState(opts);
  return state ? state.tokens : null;
}

// ── Named-account host refresh (POD-TOKEN-PREREFRESH · 10-06) ─────────
//
// 🩸 10-06 05:3x team · 09:47 third — Pod launches refused a codex account whose access token had
// under 3 h left, and a human refreshed it by hand (refreshCodexTokens → atomic 0600 write → account
// import). This is that path as one function: backup → refresh → atomic write → canonical store via
// the same import path. ⛔ Token values never leave this function — the result carries hours only.

export type CodexAccountRefreshResult =
  | { ok: true; storeKey: string; codexHome: string; beforeH: number | null; afterH: number | null; backupPath: string }
  | { ok: false; kind: 'bad-name' | 'default-refused' | 'unknown-account' | 'unreadable' | 'no-tokens' | 'refresh-failed' | 'write-failed' | 'import-failed'; message: string };

/** Hours left on a JWT access token (one decimal) — null when the token carries no readable `exp`. */
export function codexAccessHoursLeft(accessToken: unknown, now: number = Date.now()): number | null {
  if (typeof accessToken !== 'string') return null;
  const exp = decodeJWTPayload(accessToken)?.exp;
  return typeof exp === 'number' ? Math.round(((exp * 1000 - now) / 3_600_000) * 10) / 10 : null;
}

/** PREREFRESH-LOCK (10-06 · post-review of #24449) — the per-account host refresh lock path.
 *  🩸 Two Pod launches on one host picked the same expiring account at once: both refreshed, the server
 *  rotated the refresh token under the second, its refresh failed and that run dropped the account.
 *  The lock file sits NEXT TO the account's credential state (`<codexHome>/.elanous-prerefresh.lock`) —
 *  ⛔ never inside a token file, and it carries only the holder's pid/nonce. null = no named home to lock. */
export function codexAccountRefreshLockPath(name: string, storePath: string = authStorePath()): string | null {
  if (name === DEFAULT_CODEX_ACCOUNT || !isValidAccountName(name)) return null;
  const codexHome = loadTokens(codexStoreKey(name), storePath)?.codexHome;
  return codexHome ? join(codexHome, '.elanous-prerefresh.lock') : null;
}

/** A refresh (network + rotate + atomic write + import) can take tens of seconds — wait up to ~90 s,
 *  and treat a lock as stale only after 2 min (the async holder heartbeats its mtime meanwhile). */
export const CODEX_REFRESH_LOCK_OPTS = { staleMs: 120_000, retryBusyMs: 100, maxTries: 900 } as const;

/** The refresh lock could not be acquired (timeout · ENOENT · EACCES …) — `fn` never ran, so nothing was refreshed. */
export class CodexRefreshLockUnavailableError extends Error {
  constructor(readonly reason: 'lock-timeout' | 'lock-error', cause: unknown) {
    super(`codex refresh lock unavailable (${reason}): ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'CodexRefreshLockUnavailableError';
  }
}

/** Runs `fn` while holding the account's refresh lock (cross-process · same-process). null path = no lock.
 *  Any failure to acquire the lock throws `CodexRefreshLockUnavailableError` (fn not run); fn's own errors pass through. */
export async function withCodexAccountRefreshLock<T>(lockPath: string | null, fn: () => Promise<T>, opts: { staleMs?: number; retryBusyMs?: number; maxTries?: number } = CODEX_REFRESH_LOCK_OPTS): Promise<T> {
  if (!lockPath) return fn();
  const { acquireLockAsync } = await import('../storage/file-lock.js');
  let handle: Awaited<ReturnType<typeof acquireLockAsync>>;
  try { handle = await acquireLockAsync(lockPath, opts); }
  catch (error) {
    const timedOut = error instanceof Error && error.message.startsWith('acquireLockAsync: timed out');
    throw new CodexRefreshLockUnavailableError(timedOut ? 'lock-timeout' : 'lock-error', error);
  }
  try { return await fn(); }
  finally { handle.release(); }
}

export async function refreshCodexAccountHome(
  name: string,
  opts: {
    /** ⛔ Test isolation seam — default is the canonical store. */
    storePath?: string;
    /** ⛔ Test seam — tests inject a fake refresher; never the network. */
    refresh?: (refreshToken: string) => Promise<TokenResponse>;
    now?: () => number;
  } = {},
): Promise<CodexAccountRefreshResult> {
  if (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1') {
    return { ok: false, kind: 'no-tokens', message: '원격 access 미러는 refresh 권한이 없다' };
  }
  // ⛔ The CEO's default account (~/.codex) is shared with the official CLI — refreshing it here
  //   rotates the refresh token out from under that CLI. Named accounts only.
  if (name === DEFAULT_CODEX_ACCOUNT) {
    return { ok: false, kind: 'default-refused', message: `'${DEFAULT_CODEX_ACCOUNT}'(~/.codex) 는 대표 기본 계정이다 — 여기서 갱신하지 않는다` };
  }
  if (!isValidAccountName(name)) return { ok: false, kind: 'bad-name', message: `계정 이름이 부적격이다: ${name}` };
  const storePath = opts.storePath ?? authStorePath();
  const now = opts.now ?? Date.now;
  const storeKey = codexStoreKey(name);
  const codexHome = loadTokens(storeKey, storePath)?.codexHome;
  if (!codexHome) return { ok: false, kind: 'unknown-account', message: `${storeKey} 계정이 없거나 codexHome 을 모른다 — 먼저 account import` };
  const authPath = join(codexHome, 'auth.json');
  let raw: string;
  let parsed: { tokens?: Record<string, unknown> } & Record<string, unknown>;
  try { raw = readFileSync(authPath, 'utf8'); parsed = JSON.parse(raw); }
  catch (error) { return { ok: false, kind: 'unreadable', message: `${authPath} 를 못 읽었다 (${error instanceof Error ? error.name : 'error'})` }; }
  const refreshToken = parsed.tokens?.refresh_token;
  if (typeof refreshToken !== 'string' || !refreshToken) return { ok: false, kind: 'no-tokens', message: '그 홈에 refresh 토큰이 없다 — 그 홈으로 codex login' };
  const beforeH = codexAccessHoursLeft(parsed.tokens?.access_token, now());
  // Backup first — the server rotates the refresh token, so a failed write after refresh must leave something to recover from.
  const backupPath = `${authPath}.bak-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
  try { writeFileSync(backupPath, raw, { mode: 0o600, flag: 'wx' }); }
  catch (error) { return { ok: false, kind: 'write-failed', message: `백업을 못 썼다 (${error instanceof Error ? error.name : 'error'})` }; }
  let fresh: TokenResponse;
  try { fresh = await (opts.refresh ?? ((token) => refreshCodexTokens(token)))(refreshToken); }
  catch (error) {
    // refreshCodexTokens' message is `codex refresh failed: status=N` — no token. Anything else: a fixed line.
    const message = error instanceof Error && /^codex refresh failed: status=\d+$/.test(error.message) ? error.message : 'codex refresh failed';
    return { ok: false, kind: 'refresh-failed', message };
  }
  const next = {
    ...parsed,
    tokens: { ...parsed.tokens, access_token: fresh.access_token, refresh_token: fresh.refresh_token, ...(fresh.id_token ? { id_token: fresh.id_token } : {}) },
    last_refresh: new Date(now()).toISOString(),
  };
  const tmp = `${authPath}.tmp-${process.pid}-${now()}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, authPath);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    return { ok: false, kind: 'write-failed', message: `${authPath} 원자적 쓰기 실패 (${error instanceof Error ? error.name : 'error'}) — 백업: ${backupPath}` };
  }
  // ⭐ Canonical store through the same path as `account import` — not a second writer.
  const imported = await importCodexAccountFromHome(name, codexHome, storePath);
  if (!imported.ok) return { ok: false, kind: 'import-failed', message: imported.message };
  return { ok: true, storeKey, codexHome, beforeH, afterH: codexAccessHoursLeft(fresh.access_token, now()), backupPath };
}
