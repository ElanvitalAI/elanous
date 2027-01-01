import { createHash, randomBytes } from 'node:crypto';
import { deleteSecretAsync, getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const LIFE_MS = 10 * 60_000; // not-policy: an unfinished authorization expires after ten minutes
const TIMEOUT_MS = 15_000; // not-policy: an unresponsive provider must not hold the owner request

/** Owner-initiated authorization. The existing local app page is the loopback redirect; no listener is opened. */
export function createGmailConnect(deps: { forget?: (id: string) => Promise<unknown>; get?: (id: string) => Promise<string | undefined>; set?: (id: string, value: string) => Promise<void>; fetch?: (url: string, init?: RequestInit) => Promise<Response>; now?: () => number } = {}) {
  const get = deps.get ?? getSecretAsync, set = deps.set ?? setSecretAsync, request = deps.fetch ?? fetch, now = deps.now ?? Date.now;
  const pending = new Map<string, { verifier: string; redirect: string; client: string; secret: string; until: number }>();
  let there: { is: Promise<boolean>; until: number } | undefined;
  return {
    /** This computer has a client of Google's, so joining can work at all. */
    ready(): Promise<boolean> {
      if (!there || there.until <= now()) there = { until: now() + 60_000, is: Promise.all([get('GOOGLE_OAUTH_CLIENT_ID'), get('GOOGLE_OAUTH_CLIENT_SECRET')]).then((both) => both.every(Boolean), () => false) }; // not-policy: the page asks often, the vault is asked once a minute
      return there.is;
    },
    /** A key nobody uses any more does not stay in the vault. */
    async forget(id: string): Promise<void> { if (/^gmail:[0-9a-f]{32}$/u.test(id)) await (deps.forget ?? deleteSecretAsync)(id); },
    async start(origin: string): Promise<string> {
      let url: URL;
      try { url = new URL(origin); } catch { throw new Error('local browser required'); }
      if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.port || url.username || url.password) throw new Error('local browser required');
      const [client, secret] = await Promise.all([get('GOOGLE_OAUTH_CLIENT_ID'), get('GOOGLE_OAUTH_CLIENT_SECRET')]);
      if (!client || !secret) throw new Error('Google OAuth client not configured');
      for (const [state, value] of pending) if (value.until <= now()) pending.delete(state);
      const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url');
      const redirect = `${url.origin}/app/automations/`;
      pending.set(state, { verifier, redirect, client, secret, until: now() + LIFE_MS });
      const auth = new URL(AUTHORIZE);
      for (const [key, value] of Object.entries({ client_id: client, redirect_uri: redirect, response_type: 'code', scope: SCOPE, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent' })) auth.searchParams.set(key, value);
      return auth.toString();
    },
    async complete(callback: string): Promise<string> {
      let url: URL;
      try { url = new URL(callback); } catch { throw new Error('authorization refused'); }
      const state = url.searchParams.get('state') ?? '', code = url.searchParams.get('code') ?? '', saved = pending.get(state);
      if (!saved || saved.until <= now() || url.origin + url.pathname !== saved.redirect || !code || code.length > 4096 || url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('state').length !== 1) throw new Error('authorization refused');
      pending.delete(state); // one use, including failed exchanges
      const response = await request(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: saved.client, client_secret: saved.secret, redirect_uri: saved.redirect, code_verifier: saved.verifier }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error('authorization refused');
      const token: unknown = await response.json();
      if (!token || typeof token !== 'object' || typeof (token as { refresh_token?: unknown }).refresh_token !== 'string' || !(token as { refresh_token: string }).refresh_token) throw new Error('authorization refused');
      const scope = (token as { scope?: unknown }).scope;
      if (typeof scope !== 'string' || scope.trim() !== SCOPE) throw new Error('authorization refused');
      const id = `gmail:${randomBytes(16).toString('hex')}`;
      await set(id, JSON.stringify({ type: 'gmail-oauth-refresh', client_id: saved.client, client_secret: saved.secret, refresh_token: (token as { refresh_token: string }).refresh_token }));
      return id;
    },
  };
}
