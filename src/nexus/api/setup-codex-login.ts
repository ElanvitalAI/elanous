import { debug } from '../../debug/log.js';
import { assistCodexBrowserLogin } from '../../oauth/codex-browser-login.js';
import { oauthCredentialHealthOptions } from '../setup-status.js';
import { loadSubscriptionSignInPolicy } from '../../onboarding/subscription-sign-in.js';
import type { CredentialHealthStatus } from '../config/secrets/cred-health.js';
import {
  CODEX_DEVICE_LOGIN_URL,
  exchangeDeviceAuthCode,
  pollDeviceCode,
  requestDeviceCode,
} from '../../oauth/codex.js';
import { expiresAtFromSeconds, saveTokens } from '../../oauth/store.js';
import { getUserConfig, reloadUserConfig, saveUserConfig } from '../../user-config.js';

type Mode = 'browser' | 'device' | 'paste';
type PasteBack = NonNullable<import('../../oauth/codex-browser-login.js').CodexBrowserLoginOpts['preparePasteBack']>;
type CodexLoginStatus =
  | { state: 'idle' }
  | { state: 'pending'; mode: Mode; authorizeUrl?: string; userCode?: string; verificationUrl?: string }
  | { state: 'ok'; mode: Mode }
  | { state: 'skipped'; mode: Mode; healthStatus: CredentialHealthStatus }
  | { state: 'error'; mode: Mode; error: string };

const TIMEOUT_MS = 5 * 60_000;
const SAFE_ERRORS = [
  'timeout', 'authorization-denied', 'browser-unavailable', 'port-unavailable',
  'token-exchange', 'device-code-failed', 'device-poll-failed', 'config-save-failed',
] as const;

type Failure = typeof SAFE_ERRORS[number];
function reason(error: unknown, mode: Mode): Failure {
  const message = error instanceof Error ? error.message : '';
  for (const value of SAFE_ERRORS) if (message === value || message === `codex browser login failed: ${value}`) return value;
  return mode === 'device' ? 'device-poll-failed' : 'browser-unavailable';
}

interface LoginDeps {
  browser: (openBrowser: (url: string) => boolean, signal: AbortSignal, preparePasteBack?: PasteBack) => Promise<unknown>;
  device: (ready: (userCode: string, verificationUrl: string) => void, signal: AbortSignal) => Promise<unknown>;
  saveProvider: () => void;
  observe: (event: 'started' | 'ok' | 'error', mode: Mode) => void;
}

async function deviceLogin(ready: (userCode: string, verificationUrl: string) => void, cancelled: AbortSignal): Promise<void> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  const signal = AbortSignal.any([cancelled, timeout.signal]);
  const fetchImpl = ((input, init) => fetch(input, { ...init, signal })) as typeof fetch;
  try {
    let code: Awaited<ReturnType<typeof requestDeviceCode>>;
    // A computer that cannot reach the sign-in says so soon, instead of «preparing the code» for the whole time.
    const soon = AbortSignal.any([signal, AbortSignal.timeout(loadSubscriptionSignInPolicy().timeouts.status)]);
    try { code = await requestDeviceCode({ fetchImpl: ((input, init) => fetch(input, { ...init, signal: soon })) as typeof fetch }); }
    catch { throw new Error('device-code-failed'); }
    if (signal.aborted) throw new Error('timeout');
    ready(code.user_code, code.verification_uri || CODEX_DEVICE_LOGIN_URL);
    const interval = Math.max(3000, (code.interval ?? 0) * 1000);
    const deadline = Date.now() + TIMEOUT_MS;
    while (!signal.aborted && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(interval, Math.max(0, deadline - Date.now()))));
      if (signal.aborted || Date.now() >= deadline) break;
      let result: Awaited<ReturnType<typeof pollDeviceCode>>;
      try { result = await pollDeviceCode(code.device_auth_id, code.user_code, { fetchImpl }); }
      catch { throw new Error('device-poll-failed'); }
      if (!result) continue;
      let token: Awaited<ReturnType<typeof exchangeDeviceAuthCode>>;
      try { token = await exchangeDeviceAuthCode(result.authorization_code, result.code_verifier, { fetchImpl }); }
      catch { throw new Error('token-exchange'); }
      if (signal.aborted) break;
      saveTokens('openai-codex', {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        ...(token.id_token ? { idToken: token.id_token } : {}),
        expiresAt: expiresAtFromSeconds(token.expires_in),
        scope: token.scope,
        tokenType: token.token_type ?? 'Bearer',
      }, { authMode: 'chatgpt' });
      return;
    }
    throw new Error('timeout');
  } catch (error) {
    if (signal.aborted) throw new Error('timeout');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function saveCodexProvider(): void {
  const cur = getUserConfig();
  saveUserConfig({ ...cur, llm: { ...cur.llm, provider: 'openai-codex', apiKey: undefined, baseUrl: undefined, model: undefined } });
  reloadUserConfig();
}

const defaultDeps: LoginDeps = {
  browser: async (openBrowser, signal, preparePasteBack) => {
    const status = oauthCredentialHealthOptions().find((row) => row.provider === 'openai-codex')?.healthStatus ?? 'missing';
    const assisted = await assistCodexBrowserLogin(status, { openBrowser, signal, preparePasteBack, timeoutMs: TIMEOUT_MS });
    return assisted;
  },
  device: deviceLogin,
  saveProvider: saveCodexProvider,
  observe: (event, mode) => { debug.log('setup.codex-login', event, { mode }); },
};

function json(body: CodexLoginStatus | { error: string }, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
  });
}

/** One in-process login survives leaving or reloading the setup page. */
export function createCodexLoginHandlers(deps: LoginDeps = defaultDeps) {
  let status: CodexLoginStatus = { state: 'idle' };
  let preparing: Promise<void> | undefined;
  let generation = 0;
  let controller: AbortController | undefined;
  let submitPasteBack: Parameters<PasteBack>[0] | undefined;

  const get = (): Response => json(status);

  const post = async (req: Request): Promise<Response> => {
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
    if (body && typeof body === 'object' && 'callbackUrl' in body) {
      if (status.state !== 'pending' || status.mode !== 'paste' || !submitPasteBack?.(body.callbackUrl)) {
        return json({ error: 'invalid-callback' }, 400);
      }
      return json(status, 202);
    }
    const mode = body && typeof body === 'object' && 'mode' in body ? body.mode : undefined;
    if (mode !== 'browser' && mode !== 'device' && mode !== 'paste') return json({ error: 'invalid-mode' }, 400);
    // Same method again → the login already in flight. A different method → start over; the older
    // attempt's result is ignored (generation). Browser → device is the recovery path when a popup
    // was blocked; device needs no local port, so it never collides with the browser's callback server.
    if (status.state === 'pending' && status.mode === mode) {
      if (preparing) await preparing;
      return json(status);
    }

    controller?.abort();
    const attemptController = new AbortController();
    controller = attemptController;
    submitPasteBack = undefined;
    status = { state: 'pending', mode };
    const attempt = ++generation;
    deps.observe('started', mode);
    let resolveReady!: () => void;
    preparing = new Promise<void>((resolve) => { resolveReady = resolve; });
    const ready = (fields: Pick<Extract<CodexLoginStatus, { state: 'pending' }>, 'authorizeUrl' | 'userCode' | 'verificationUrl'>) => {
      if (generation === attempt && status.state === 'pending' && status.mode === mode) {
        status = { ...status, ...fields };
        resolveReady();
      }
    };
    void (async () => {
      try {
        if (mode !== 'device') {
          const result = await deps.browser(
            (url) => { ready({ authorizeUrl: url }); return true; },
            attemptController.signal,
            mode === 'paste' ? submit => { if (generation === attempt) submitPasteBack = submit; } : undefined,
          );
          if (result && typeof result === 'object' && 'kind' in result && result.kind === 'skipped' &&
              'healthStatus' in result && typeof result.healthStatus === 'string') {
            if (generation === attempt) status = { state: 'skipped', mode, healthStatus: result.healthStatus as CredentialHealthStatus };
            return;
          }
        } else {
          await deps.device((userCode, verificationUrl) => ready({ userCode, verificationUrl }), attemptController.signal);
        }
        if (generation !== attempt) return;
        try { deps.saveProvider(); } catch { throw new Error('config-save-failed'); }
        status = { state: 'ok', mode };
        deps.observe('ok', mode);
      } catch (error) {
        if (generation !== attempt) return;
        status = { state: 'error', mode, error: reason(error, mode) };
        deps.observe('error', mode);
      } finally {
        resolveReady();
        if (generation === attempt) {
          preparing = undefined;
          submitPasteBack = undefined;
        }
      }
    })();
    await preparing;
    return json(status);
  };
  return { get, post };
}

const login = createCodexLoginHandlers();
export const handleSetupCodexLoginGet = login.get;
export const handleSetupCodexLoginPost = login.post;
