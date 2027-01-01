/** Desktop member transport. Secrets stay in the main process and are never logged. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface MemberSafeStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export class MemberSessionStore {
  private memory: string | null = null;
  private readonly path: string;
  constructor(userData: string, private readonly storage: MemberSafeStorage) {
    this.path = join(userData, 'member-session.enc');
  }
  save(token: string): boolean {
    if (!/^eds_[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid member session');
    this.memory = token;
    if (!this.available()) { this.removeFile(); return false; }
    // Never leave an older account on disk if encryption or the new write fails.
    this.removeFile();
    const encrypted: Buffer = this.storage.encryptString(token);
    const temporary: string = `${this.path}.${randomBytes(12).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      chmodSync(temporary, 0o600);
      // On the disk before it takes the name: a hard switch-off right after signing in must not leave an empty sign-in.
      try { const fd = openSync(temporary, 'r+'); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* this file system cannot flush */ }
      renameSync(temporary, this.path);
    } finally { try { unlinkSync(temporary); } catch { /* already renamed */ } }
    return true;
  }
  read(): string | null {
    if (this.memory) return this.memory;
    if (!this.available() || !existsSync(this.path)) return null;
    try {
      const token: string = this.storage.decryptString(readFileSync(this.path));
      if (!/^eds_[A-Za-z0-9_-]+$/.test(token)) return null;
      this.memory = token;
      return token;
    } catch { return null; }
  }
  clear(): void { this.memory = null; this.removeFile(); }
  private available(): boolean {
    try { return this.storage.isEncryptionAvailable() && this.storage.getSelectedStorageBackend?.() !== 'basic_text'; }
    catch { return false; }
  }
  private removeFile(): void { try { unlinkSync(this.path); } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  } }
}

export interface MemberAttempt {
  readonly state: string;
  readonly verifier: string;
  readonly challenge: string;
}
export function createMemberAttempt(randomBytesCount: number): MemberAttempt {
  if (!Number.isSafeInteger(randomBytesCount) || randomBytesCount < 32 || randomBytesCount > 96) throw new Error('Invalid PKCE configuration');
  const verifier: string = randomBytes(randomBytesCount).toString('base64url');
  return { state: randomBytes(randomBytesCount).toString('base64url'), verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url') };
}
export type MemberReturn = { readonly code: string } | { readonly error: string };
export interface MemberListener {
  readonly redirectUri: string;
  readonly result: Promise<MemberReturn | null>;
  close(): void;
}
export type MemberServerFactory = (handler: (request: IncomingMessage, response: ServerResponse) => void) => Server;

/** The same card as the member server's sign-in pages (signin-ended-page.ts). */
const RETURN_STYLE = `:root{color-scheme:light dark;--bg:#f6f8f7;--card:#fff;--ink:#16241f;--soft:#54645d;--line:#d9e3de}
@media(prefers-color-scheme:dark){:root{--bg:#101614;--card:#18211e;--ink:#eef4f1;--soft:#a5b5ae;--line:#2b3834}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,"Segoe UI","Malgun Gothic",sans-serif;word-break:keep-all}
main{box-sizing:border-box;width:min(440px,calc(100% - 32px));padding:32px;border:1px solid var(--line);border-radius:16px;background:var(--card)}
b{font-size:15px;color:var(--soft)}h1{margin:12px 0 8px;font-size:24px;line-height:1.35}p{margin:0;color:var(--soft)}`;

/** Exactly one matching answer is accepted. Other requests leave the attempt untouched. */
export async function listenForMemberReturn(state: string, timeoutMs: number, locale: string, callbackPath: string,
  minPort: number, maxPort: number, serverFactory: MemberServerFactory = createServer): Promise<MemberListener> {
  if (callbackPath !== '/member-return') throw new Error('Invalid member callback path');
  if (!Number.isSafeInteger(minPort) || !Number.isSafeInteger(maxPort) || minPort < 1024 || maxPort > 65535 || minPort > maxPort)
    throw new Error('Invalid member callback port range');
  let finish: (value: MemberReturn | null) => void = () => {};
  const result: Promise<MemberReturn | null> = new Promise((resolve: (value: MemberReturn | null) => void) => { finish = resolve; });
  let done: boolean = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = (value: MemberReturn | null = null): void => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    server.close();
    finish(value);
  };
  const server: Server = serverFactory((request: IncomingMessage, response: ServerResponse) => {
    let parsed: URL;
    try { parsed = new URL(request.url ?? '/', 'http://127.0.0.1'); }
    catch { response.writeHead(404, { 'cache-control': 'no-store' }); response.end(); return; }
    const received: string | null = parsed.searchParams.get('state');
    const expectedBytes: Buffer = Buffer.from(state);
    const receivedBytes: Buffer = Buffer.from(received ?? '');
    const validState: boolean = expectedBytes.length === receivedBytes.length && timingSafeEqual(expectedBytes, receivedBytes);
    const codes: string[] = parsed.searchParams.getAll('code');
    const errors: string[] = parsed.searchParams.getAll('error');
    const address: ReturnType<Server['address']> = server.address();
    const expectedHost: string = address && typeof address !== 'string' ? `127.0.0.1:${address.port}` : '';
    const valid: boolean = !done && request.method === 'GET' && parsed.origin === 'http://127.0.0.1'
      && request.headers.host === expectedHost && parsed.pathname === callbackPath
      && parsed.searchParams.getAll('state').length === 1 && validState
      && [...parsed.searchParams.keys()].every((key: string) => key === 'state' || key === 'code' || key === 'error')
      && ((codes.length === 1 && !!codes[0] && errors.length === 0) || (errors.length === 1 && !!errors[0] && codes.length === 0));
    if (!valid) { response.writeHead(404, { 'cache-control': 'no-store' }); response.end(); return; }
    const korean: boolean = locale.toLowerCase().startsWith('ko');
    const title: string = korean ? (codes.length ? 'Google 확인이 끝났어요' : '로그인하지 않았어요') : codes.length ? 'Google has confirmed it is you' : 'You are not signed in';
    const message: string = korean ? 'Elanous로 돌아가도 됩니다. 이 창은 닫아도 돼요.' : 'You can go back to Elanous. You can close this window.';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" });
    response.end(`<!doctype html><html lang="${korean ? 'ko' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Elanous</title><script>history.replaceState(null,'','/member-return')</script><style>${RETURN_STYLE}</style><main><b>elanous</b><h1>${title}</h1><p>${message}</p></main></html>`);
    close(codes.length ? { code: codes[0]! } : { error: errors[0]! });
  });
  await new Promise<void>((resolve: () => void, reject: (error: Error) => void) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address: ReturnType<Server['address']> = server.address();
  if (!address || typeof address === 'string' || address.port < minPort || address.port > maxPort) { server.close(); throw new Error('Member listener unavailable'); }
  timer = setTimeout(() => close(), timeoutMs);
  return { redirectUri: `http://127.0.0.1:${address.port}${callbackPath}`, result, close: () => close() };
}

export type MemberMethod = 'email' | 'google';
export interface MemberConsents { readonly privacy: string; readonly terms: string }
export interface MemberStart {
  readonly method: MemberMethod;
  readonly email?: string;
  readonly redirectUri?: string;
  readonly state: string;
  readonly codeChallenge: string;
  readonly consents: MemberConsents;
  readonly locale: string;
}
export interface MemberSession {
  readonly sessionToken: string;
  readonly tokenType: string;
  readonly expiresAt: string;
  readonly memberId: string;
  readonly handle: string | null;
}
export interface MemberResponse { readonly status: number; readonly body: Record<string, unknown> }
export interface MemberApiPaths { readonly start: string; readonly verify: string; readonly exchange: string; readonly profile: string;
  readonly handleCheck: string; readonly handle: string; readonly logout: string; readonly webLogout: string }
export type MemberError = 'google-unavailable' | 'google-failed' | 'wrong' | 'expired' | 'too-many' | 'send-too-often' | 'rate-limited' | 'mail-unavailable' | 'unavailable' | 'offline' | 'server';
const MEMBER_ERRORS: Readonly<Record<string, MemberError>> = {
  'code-wrong': 'wrong', 'code-expired': 'expired', 'too-many-tries': 'too-many',
  'send-too-often': 'send-too-often', 'rate-limited': 'rate-limited', 'mail-unavailable': 'mail-unavailable', 'google-unavailable': 'google-unavailable',
};
export function memberError(response: MemberResponse): MemberError {
  if (response.status === 404) return 'unavailable';
  if (response.status === 429 && typeof response.body.error !== 'string') return 'rate-limited';
  return typeof response.body.error === 'string' ? MEMBER_ERRORS[response.body.error] ?? 'server' : 'server';
}

/** Transport only: callers own presentation and keep the session out of view snapshots. */
export class MemberApi {
  constructor(private readonly baseUrl: string, private readonly timeoutMs: number, private readonly paths: MemberApiPaths,
    private readonly cookieName: string, private readonly transport: typeof fetch = fetch) {
    if (Object.values(paths).some((path: string) => !/^\/v1\/members(?:\/[a-z-]+)*$/.test(path))) throw new Error('Invalid member API path');
    if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) throw new Error('Invalid member cookie name');
  }
  private async request(path: string, method: 'GET' | 'POST' | 'PUT', body?: object, token?: string, cookie?: string): Promise<MemberResponse> {
    const controller: AbortController = new AbortController();
    const timeout: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response: Response = await this.transport(new URL(path, this.baseUrl), {
        method, signal: controller.signal, redirect: 'error',
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(cookie ? { cookie: `${this.cookieName}=${encodeURIComponent(cookie)}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const value: unknown = await response.json().catch(() => null);
      return { status: response.status, body: value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} };
    } finally { clearTimeout(timeout); }
  }
  /** A sign-in page is https. Only a member server on this very computer (a test one) may send the browser to a plain page of its own. */
  maySignInAt(address: string): boolean {
    const page: URL = new URL(address), base: URL = new URL(this.baseUrl);
    return page.protocol === 'https:' || (page.protocol === 'http:' && page.origin === base.origin && page.hostname === '127.0.0.1');
  }
  start(input: MemberStart): Promise<MemberResponse> { return this.request(this.paths.start, 'POST', input); }
  verify(binding: string, code: string, codeVerifier: string, state: string): Promise<MemberResponse> {
    return this.request(this.paths.verify, 'POST', { binding, code, codeVerifier, state });
  }
  exchange(code: string, codeVerifier: string, state: string, deviceLabel: string): Promise<MemberResponse> {
    return this.request(this.paths.exchange, 'POST', { code, codeVerifier, state, ...(deviceLabel ? { deviceLabel } : {}) });
  }
  private authenticated(path: string, method: 'GET' | 'POST' | 'PUT', session: string, body?: object): Promise<MemberResponse> {
    return session.startsWith('eds_') ? this.request(path, method, body, session) : this.request(path, method, body, undefined, session);
  }
  profile(token: string): Promise<MemberResponse> { return this.authenticated(this.paths.profile, 'GET', token); }
  organizations(token: string): Promise<MemberResponse> { return this.authenticated('/v1/members/org-code', 'GET', token); }
  /** The person agreed on the screen that the company's administrator sees their name and e-mail address: the server requires it. */
  joinCompany(token: string, code: string): Promise<MemberResponse> { return this.authenticated('/v1/members/org-code', 'POST', token, { code, consentAdminVisibility: true }); }
  /** A one-minute, one-use paper for the headquarters: the sign-in itself never goes there. */
  hqTicket(token: string, orgId: string): Promise<MemberResponse> { return this.authenticated('/v1/members/hq-ticket', 'POST', token, { orgId }); }
  checkHandle(token: string, handle: string): Promise<MemberResponse> {
    return this.authenticated(`${this.paths.handleCheck}?handle=${encodeURIComponent(handle)}`, 'GET', token);
  }
  suggestedHandle(token: string): Promise<MemberResponse> { return this.authenticated(this.paths.handleCheck, 'GET', token); }
  saveHandle(token: string, handle: string): Promise<MemberResponse> {
    return this.authenticated(this.paths.handle, 'PUT', token, { handle });
  }
  logout(token: string): Promise<MemberResponse> { return this.authenticated(this.paths.logout, 'POST', token, {}); }
  logoutLegacy(cookie: string): Promise<MemberResponse> { return this.request(this.paths.webLogout, 'POST', {}, undefined, cookie); }
}

export interface MemberFlowView {
  readonly phase: 'ask' | 'code' | 'waiting' | 'handle';
  readonly busy?: boolean;
  readonly error?: MemberError | 'session-expired' | 'expired-wait' | 'consent' | 'invalid-email' | 'cancelled' | 'handle-taken' | 'handle-race' | 'handle-reserved' | 'handle-invalid' | 'handle-locked';
  /** With `handle-locked`: the ISO date the next change opens. */
  readonly availableAt?: string;
  readonly maskedEmail?: string;
  readonly retrySeconds?: number;
  readonly attemptsLeft?: number;
  readonly codeDigits?: number;
  /** Google stands first unless its door is missing. */
  readonly googleFirst?: boolean;
  readonly handle?: string;
  /** The server chose this handle at a sign-up on the web: the person keeps it or picks another, once, at no cost. */
  readonly handleAutomatic?: boolean;
  readonly handleStatus?: string;
  readonly suggestions?: readonly string[];
  readonly memoryOnly?: boolean;
}
export type MemberFlowAction =
  | { readonly kind: 'email'; readonly email: string; readonly agreed: boolean }
  | { readonly kind: 'google'; readonly agreed: boolean }
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'another' | 'resend' | 'cancel' | 'later' | 'open-again' | 'privacy' | 'terms' }
  | { readonly kind: 'handle-check' | 'handle-save'; readonly handle: string }
  | { readonly kind: 'company-code'; readonly code: string; readonly agreed: boolean };
export interface MemberFlowDependencies {
  readonly api: MemberApi;
  readonly store: MemberSessionStore;
  readonly locale: string;
  /** What this computer is called in the person's own list of signed-in devices. */
  readonly deviceLabel: string;
  readonly timeoutMs: number;
  readonly debounceMs: number;
  readonly resendSeconds: number;
  readonly codeDigits: number;
  readonly handleMinLength: number;
  readonly handleMaxLength: number;
  readonly randomBytesCount: number;
  readonly callbackPath: string;
  readonly callbackMinPort: number;
  readonly callbackMaxPort: number;
  readonly privacyVersion: string;
  readonly termsVersion: string;
  readonly privacyUrl: string;
  readonly termsUrl: string;
  readonly openExternal: (url: string) => Promise<void>;
  readonly openBuiltIn: (url: string) => void;
  readonly openAuthBuiltIn: (url: string) => (() => void) | null;
  readonly bringToFront: () => void;
  readonly online: () => boolean;
  readonly changed: (view: MemberFlowView) => void;
  readonly expired?: boolean;
  readonly resumeToken?: string;
}
export type MemberFlowResult = { readonly kind: 'signed-in'; readonly session: string; readonly memoryOnly: boolean } | { readonly kind: 'later' } | { readonly kind: 'legacy' };

/** A single account interaction; every async answer is fenced by its attempt generation. */
export class DesktopMemberFlow {
  private view: MemberFlowView = { phase: 'ask' };
  private email: string = '';
  /** The server's sealed half of the e-mail attempt: the code is worth nothing without it. */
  private binding: string = '';
  private token: string | null = null;
  private memoryOnly: boolean = false;
  private attempt: MemberAttempt | null = null;
  private listener: MemberListener | null = null;
  private authorizationUrl: string | null = null;
  private closeAuthBuiltIn: (() => void) | null = null;
  private generation: number = 0;
  private checkGeneration: number = 0;
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private resendTimer: ReturnType<typeof setInterval> | undefined;
  private resendUntil: number = 0;
  private missing: Set<MemberMethod> = new Set();
  private finish: ((result: MemberFlowResult) => void) | null = null;
  constructor(private readonly deps: MemberFlowDependencies) {}
  run(): Promise<MemberFlowResult> {
    return new Promise<MemberFlowResult>((resolve: (result: MemberFlowResult) => void) => {
      this.finish = resolve;
      this.show({ phase: 'ask', ...(this.deps.expired ? { error: 'session-expired' as const } : {}) });
      if (this.deps.resumeToken) {
        this.token = this.deps.resumeToken;
        void this.loadProfile(this.deps.resumeToken, ++this.generation, true).catch(() => this.failure(this.deps.online() ? 'server' : 'offline'));
      }
    });
  }
  private show(view: MemberFlowView): void { this.view = view; this.deps.changed(view); }
  private update(patch: Partial<MemberFlowView>): void { this.show({ ...this.view, ...patch }); }
  private closeAuth(): void { const close: (() => void) | null = this.closeAuthBuiltIn; this.closeAuthBuiltIn = null; close?.(); }
  private stopTimers(): void {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    if (this.resendTimer) clearInterval(this.resendTimer);
    this.checkTimer = undefined;
    this.resendTimer = undefined;
  }
  private end(result: MemberFlowResult): void {
    this.generation += 1;
    this.checkGeneration += 1;
    this.listener?.close();
    this.listener = null;
    this.closeAuth();
    this.stopTimers();
    const finish: ((result: MemberFlowResult) => void) | null = this.finish;
    this.finish = null;
    finish?.(result);
  }
  dispose(): void { this.end({ kind: 'later' }); }
  private failure(error: MemberError, response?: MemberResponse): void {
    const left: unknown = response?.body.triesLeft ?? response?.body.remainingTries ?? response?.body.attemptsRemaining;
    if (this.view.phase === 'waiting') { this.show({ phase: 'ask', error }); if (error === 'rate-limited') this.countdown(response?.body.retryAfterSeconds); return; }
    this.update({ busy: false, error, ...(Number.isSafeInteger(left) && (left as number) >= 0 ? { attemptsLeft: left as number } : {}),
      ...(error === 'mail-unavailable' ? { googleFirst: true } : {}) });
    if (error === 'send-too-often' || error === 'rate-limited') this.countdown(response?.body.retryAfterSeconds);
  }
  private doorMissing(method: MemberMethod): void {
    this.listener?.close(); this.listener = null;
    this.closeAuth();
    this.stopTimers();
    this.missing.add(method);
    if (this.missing.size === 2) this.end({ kind: 'legacy' });
    else this.show({ phase: 'ask', error: 'unavailable', googleFirst: method === 'email' });
  }
  private countdown(seconds: unknown): void {
    const value: number = typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? seconds : this.deps.resendSeconds;
    this.resendUntil = Date.now() + value * 1000;
    if (this.resendTimer) clearInterval(this.resendTimer);
    const tick = (): void => {
      const remaining: number = Math.max(0, Math.ceil((this.resendUntil - Date.now()) / 1000));
      this.update({ retrySeconds: remaining });
      if (!remaining && this.resendTimer) { clearInterval(this.resendTimer); this.resendTimer = undefined; }
    };
    tick();
    this.resendTimer = setInterval(tick, 1000);
  }
  private async start(method: MemberMethod): Promise<void> {
    const generation: number = ++this.generation;
    this.listener?.close(); this.listener = null;
    this.closeAuth();
    this.attempt = createMemberAttempt(this.deps.randomBytesCount);
    const attempt: MemberAttempt = this.attempt;
    this.update({ busy: true, error: undefined, attemptsLeft: undefined });
    try {
      if (method === 'google') {
        const listener: MemberListener = await listenForMemberReturn(attempt.state, this.deps.timeoutMs, this.deps.locale,
          this.deps.callbackPath, this.deps.callbackMinPort, this.deps.callbackMaxPort);
        if (generation !== this.generation) { listener.close(); return; }
        this.listener = listener;
      }
      const input: MemberStart = { method, ...(method === 'email' ? { email: this.email } : { redirectUri: this.listener!.redirectUri }),
        state: attempt.state, codeChallenge: attempt.challenge,
        consents: { privacy: this.deps.privacyVersion, terms: this.deps.termsVersion }, locale: this.deps.locale.toLowerCase().startsWith('ko') ? 'ko' : 'en' };
      const response: MemberResponse = await this.deps.api.start(input);
      if (generation !== this.generation) return;
      if (response.status === 404) {
        this.doorMissing(method); return;
      }
      if (response.status < 200 || response.status >= 300) { this.listener?.close(); this.listener = null; this.failure(memberError(response), response); return; }
      if (method === 'email') {
        if (typeof response.body.binding !== 'string' || !response.body.binding) { this.failure('server'); return; }
        this.binding = response.body.binding;
        const parts: string[] = this.email.split('@');
        this.show({ phase: 'code', maskedEmail: `${parts[0]!.slice(0, 1)}…@${parts[1]}`, googleFirst: this.view.googleFirst, codeDigits: this.deps.codeDigits });
        this.countdown(response.body.retryAfterSeconds ?? response.body.resendAfterSeconds);
        return;
      }
      const address: unknown = response.body.authorizationUrl;
      if (typeof address !== 'string' || !this.deps.api.maySignInAt(address)) throw new Error('Invalid authorization URL');
      this.authorizationUrl = address;
      this.show({ phase: 'waiting' });
      await this.openBrowser(address);
      const answer: MemberReturn | null = await this.listener!.result;
      if (generation !== this.generation) return;
      this.listener = null;
      this.closeAuth();
      this.deps.bringToFront();
      // Only «access_denied» is the person's own no; every other answer is a failure and says so.
      if (!answer || 'error' in answer) { this.show({ phase: 'ask', error: !answer ? 'expired-wait' : answer.error === 'access_denied' ? 'cancelled' : 'google-failed' }); return; }
      this.update({ busy: true });
      await this.finishExchange(await this.deps.api.exchange(answer.code, attempt.verifier, attempt.state, this.deps.deviceLabel), generation, 'google');
    } catch {
      if (generation !== this.generation) return;
      this.listener?.close(); this.listener = null;
      this.closeAuth();
      this.failure(this.deps.online() ? 'server' : 'offline');
    }
  }
  private async openBrowser(url: string): Promise<void> {
    const generation: number = this.generation;
    this.closeAuth();
    try { await this.deps.openExternal(url); } catch {
      if (generation === this.generation) {
        this.closeAuthBuiltIn = this.deps.openAuthBuiltIn(url);
        if (!this.closeAuthBuiltIn) throw new Error('Browser unavailable');
      }
    }
  }
  private async finishExchange(response: MemberResponse, generation: number, method: MemberMethod): Promise<void> {
    if (generation !== this.generation) return;
    if (response.status === 404) { this.doorMissing(method); return; }
    if (response.status < 200 || response.status >= 300) { this.failure(memberError(response), response); return; }
    const token: unknown = response.body.sessionToken;
    if (typeof token !== 'string' || !/^eds_[A-Za-z0-9_-]+$/.test(token)
      || typeof response.body.tokenType !== 'string' || response.body.tokenType.toLowerCase() !== 'bearer'
      || typeof response.body.expiresAt !== 'string' || !Number.isFinite(Date.parse(response.body.expiresAt))
      || typeof response.body.memberId !== 'string' || !response.body.memberId
      || (response.body.handle !== null && typeof response.body.handle !== 'string')) { this.failure('server'); return; }
    if (Date.parse(response.body.expiresAt) <= Date.now()) { this.update({ busy: false, error: 'session-expired' }); return; }
    await this.loadProfile(token, generation, false);
  }
  private async loadProfile(token: string, generation: number, persisted: boolean): Promise<void> {
    const profile: MemberResponse = await this.deps.api.profile(token);
    if (generation !== this.generation) return;
    if (profile.status < 200 || profile.status >= 300) {
      if (profile.status === 401) {
        if (this.view.phase === 'waiting') this.show({ phase: 'ask', error: 'session-expired' });
        else this.update({ busy: false, error: 'session-expired' });
      } else this.failure('server');
      return;
    }
    const member: Record<string, unknown> = profile.body.member && typeof profile.body.member === 'object' && !Array.isArray(profile.body.member)
      ? profile.body.member as Record<string, unknown> : profile.body;
    if (member.handle !== null && typeof member.handle !== 'string') { this.failure('server'); return; }
    let suggestion: unknown = member.suggestedHandle ?? profile.body.suggestedHandle;
    if (member.handle === null) {
      if (typeof suggestion !== 'string') {
        try { suggestion = (await this.deps.api.suggestedHandle(token)).body.suggestion; } catch { /* Allow the person to type. */ }
        if (generation !== this.generation) return;
      }
    }
    this.token = token;
    if (this.resendTimer) { clearInterval(this.resendTimer); this.resendTimer = undefined; }
    if (!persisted) { try { persisted = this.deps.store.save(token); } catch { persisted = false; } }
    this.memoryOnly = !persisted;
    if (member.handle === null) {
      this.show({ phase: 'handle', handle: typeof suggestion === 'string' ? suggestion : '', memoryOnly: !persisted });
      return;
    }
    if (member.handleAutomatic === true) { this.show({ phase: 'handle', handle: member.handle, handleAutomatic: true, memoryOnly: !persisted }); return; }
    this.end({ kind: 'signed-in', session: token, memoryOnly: this.memoryOnly });
  }
  async action(action: MemberFlowAction): Promise<void> {
    if (!this.finish) return;
    if (action.kind === 'privacy' || action.kind === 'terms') { this.deps.openBuiltIn(action.kind === 'privacy' ? this.deps.privacyUrl : this.deps.termsUrl); return; }
    if (action.kind === 'cancel') {
      this.generation += 1; this.listener?.close(); this.listener = null;
      this.closeAuth();
      this.stopTimers();
      this.show({ phase: 'ask', googleFirst: this.view.googleFirst }); return;
    }
    if (action.kind === 'later') { this.end(this.view.phase === 'handle' && this.token ? { kind: 'signed-in', session: this.token, memoryOnly: this.memoryOnly } : { kind: 'later' }); return; }
    if (action.kind === 'open-again') { if (this.view.phase === 'waiting' && this.authorizationUrl) await this.openBrowser(this.authorizationUrl); return; }
    if (action.kind === 'another') { this.generation += 1; this.stopTimers(); this.show({ phase: 'ask', googleFirst: this.view.googleFirst }); return; }
    if (action.kind === 'email' || action.kind === 'google') {
      if (this.view.busy || this.view.phase !== 'ask') return;
      if (!action.agreed) { this.update({ error: 'consent' }); return; }
      if (action.kind === 'email') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(action.email)) { this.update({ error: 'invalid-email' }); return; }
        this.email = action.email;
      }
      await this.start(action.kind); return;
    }
    if (action.kind === 'resend') { if (this.view.phase === 'code' && !this.view.busy && Date.now() >= this.resendUntil) await this.start('email'); return; }
    if (action.kind === 'code') {
      if (this.view.phase !== 'code' || this.view.busy || !/^\d+$/.test(action.code) || action.code.length !== this.deps.codeDigits || !this.attempt) return;
      const generation: number = this.generation;
      this.update({ busy: true, error: undefined });
      try { await this.finishExchange(await this.deps.api.verify(this.binding, action.code, this.attempt.verifier, this.attempt.state), generation, 'email'); }
      catch { if (generation === this.generation) this.failure(this.deps.online() ? 'server' : 'offline'); }
      return;
    }
    if (action.kind === 'handle-check' && this.view.phase === 'handle' && this.token && !this.view.busy) {
      const generation: number = ++this.checkGeneration;
      if (this.checkTimer) clearTimeout(this.checkTimer);
      if (!this.validHandle(action.handle)) this.update({ handleStatus: 'invalid', suggestions: [] });
      const token: string = this.token;
      this.checkTimer = setTimeout(() => { void this.deps.api.checkHandle(token, action.handle).then((response: MemberResponse) => {
        if (generation !== this.checkGeneration || this.view.phase !== 'handle') return;
        if (response.status === 401) { this.token = null; this.show({ phase: 'ask', error: 'session-expired' }); return; }
        this.update({ handleStatus: typeof response.body.status === 'string' ? response.body.status : 'server',
          suggestions: Array.isArray(response.body.alternatives) ? response.body.alternatives.filter((value: unknown): value is string => typeof value === 'string') : [] });
      }).catch(() => { if (generation === this.checkGeneration) this.update({ handleStatus: 'server' }); }); }, this.deps.debounceMs);
      return;
    }
    if (action.kind === 'handle-save' && this.view.phase === 'handle' && this.token && !this.view.busy) {
      if (!this.validHandle(action.handle)) {
        this.update({ error: 'handle-invalid' });
        const generation: number = ++this.checkGeneration;
        try {
          const response: MemberResponse = await this.deps.api.checkHandle(this.token, action.handle);
          if (generation === this.checkGeneration && this.view.phase === 'handle' && Array.isArray(response.body.alternatives))
            this.update({ suggestions: response.body.alternatives.filter((value: unknown): value is string => typeof value === 'string') });
        } catch { /* The explanation remains visible. */ }
        return;
      }
      const generation: number = this.generation;
      const saveCheck: number = ++this.checkGeneration;
      this.update({ busy: true, error: undefined });
      try {
        const response: MemberResponse = await this.deps.api.saveHandle(this.token, action.handle);
        if (generation !== this.generation) return;
        if (response.status === 200) { this.end({ kind: 'signed-in', session: this.token, memoryOnly: this.memoryOnly }); return; }
        // An ended sign-in or a server in trouble is not a badly spelled handle.
        if (response.status === 401) { this.token = null; this.show({ phase: 'ask', error: 'session-expired' }); return; }
        if (response.status === 429) { this.failure('rate-limited', response); return; }
        if (response.status === 408 || response.status >= 500) { this.failure('server'); return; }
        // The days between two changes are not over: no other name would be taken either.
        if (response.status === 409 && response.body.error === 'member-id-locked') {
          this.update({ busy: false, error: 'handle-locked', suggestions: [],
            ...(typeof response.body.availableAt === 'string' ? { availableAt: response.body.availableAt } : {}) });
          return;
        }
        this.update({ busy: false, error: response.status === 409 ? 'handle-race' : response.status === 403 ? 'handle-reserved' : 'handle-invalid',
          suggestions: Array.isArray(response.body.alternatives) ? response.body.alternatives.filter((value: unknown): value is string => typeof value === 'string') : [] });
        if (!this.view.suggestions?.length) {
          try {
            const alternatives: MemberResponse = await this.deps.api.checkHandle(this.token, action.handle);
            if (generation === this.generation && saveCheck === this.checkGeneration && this.view.phase === 'handle' && Array.isArray(alternatives.body.alternatives))
              this.update({ suggestions: alternatives.body.alternatives.filter((value: unknown): value is string => typeof value === 'string') });
          } catch { /* The collision explanation remains visible. */ }
        }
      } catch { if (generation === this.generation) this.failure(this.deps.online() ? 'server' : 'offline'); }
    }
  }
  private validHandle(handle: string): boolean {
    return handle.length >= this.deps.handleMinLength && handle.length <= this.deps.handleMaxLength && /^[a-z][a-z0-9]*$/.test(handle);
  }
}

export type CompanyRefusal = 'consent' | 'invalid' | 'inactive' | 'exhausted' | 'google' | 'expired' | 'server' | 'offline';
/** `login` = this sign-in is the company's own (its Google domain), so the company's vault opens. */
export type CompanyJoin = { readonly ok: true; readonly name: string; readonly login: boolean } | { readonly ok: false; readonly reason: CompanyRefusal };

/** A company code entered once makes this member one of the company's people. The code itself is never kept or logged. */
export async function joinCompanyWithCode(api: MemberApi, token: string, code: string, agreed: boolean, online: () => boolean): Promise<CompanyJoin> {
  if (!agreed) return { ok: false, reason: 'consent' };
  if (!code.trim() || code.trim().length > 80) return { ok: false, reason: 'invalid' };
  try {
    const answer: MemberResponse = await api.joinCompany(token, code.trim());
    if (answer.status === 401) return { ok: false, reason: 'expired' };
    if (answer.status === 403) return { ok: false, reason: 'google' };
    if (answer.status !== 200) {
      const reasons: Readonly<Record<string, CompanyRefusal>> = { 'invalid-org-code': 'invalid', 'org-code-inactive': 'inactive', 'org-code-exhausted': 'exhausted', 'consent-required': 'consent' };
      return { ok: false, reason: reasons[String(answer.body.error)] ?? 'server' };
    }
    const joined: { orgId?: unknown } = answer.body.membership && typeof answer.body.membership === 'object' ? answer.body.membership as { orgId?: unknown } : {};
    const spaces: MemberResponse = await api.organizations(token);
    const row: unknown = Array.isArray(spaces.body.memberships)
      ? spaces.body.memberships.find((entry: unknown) => !!entry && typeof entry === 'object' && (entry as { orgId?: unknown }).orgId === joined.orgId) : undefined;
    const space = (row ?? {}) as { displayName?: unknown; companyLogin?: unknown };
    return { ok: true, name: typeof space.displayName === 'string' ? space.displayName : '', login: space.companyLogin === true };
  } catch { return { ok: false, reason: online() ? 'server' : 'offline' }; }
}

/** Only expected setup messages cross the preload boundary. */
export function parseMemberFlowAction(value: unknown): MemberFlowAction | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input: Record<string, unknown> = value as Record<string, unknown>;
  switch (input.kind) {
    case 'email': return typeof input.email === 'string' && typeof input.agreed === 'boolean'
      ? { kind: 'email', email: input.email, agreed: input.agreed } : null;
    case 'google': return typeof input.agreed === 'boolean' ? { kind: 'google', agreed: input.agreed } : null;
    case 'code': return typeof input.code === 'string' ? { kind: 'code', code: input.code } : null;
    case 'company-code': return typeof input.code === 'string' && typeof input.agreed === 'boolean' ? { kind: 'company-code', code: input.code, agreed: input.agreed } : null;
    case 'handle-check': case 'handle-save': return typeof input.handle === 'string' ? { kind: input.kind, handle: input.handle } : null;
    case 'another': case 'resend': case 'cancel': case 'later': case 'open-again': case 'privacy': case 'terms': return { kind: input.kind };
    default: return null;
  }
}
