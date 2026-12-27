/**
 * ADMIN-ELANOUS-AI-HQ-NEXUS (0.4.12 P0):
 * Operator-only default-deny host guard for the pinned HQ Nexus origin (`admin.elanous.ai`).
 *
 * Contract:
 *  - HQ operator Nexus is pinned to `admin.elanous.ai`, strictly separated from member apps (`<handle>.elanous.app`).
 *  - Every path on `admin.elanous.ai` fails closed with HTTP 401 (or 401 operator login screen for browser HTML navigation)
 *    unless the caller presents a web session: a short token that this door's own sign-in made (label `hq-web`).
 *  - Never honors the long-lived owner key or any other short owner token: this address is meant for the open web, and one
 *    leaked key would otherwise pass every check of the sign-in.
 *  - Never honors `noAuth`, `same-origin` shortcuts, member `emt_*` tokens, or setup `elsb_*` tokens on `admin.elanous.ai`.
 *  - Authenticated `GET /` on `admin.elanous.ai` redirects (`302`) to `/app`.
 */

import { matchTempToken } from '../../auth/temp-tokens.js';
import { jsonResponse } from './json-response.js';
import type { MetaApiOpts } from './meta-api-opts.js';

export const ADMIN_NEXUS_HOST = 'admin.elanous.ai';
/** Every token of the web sign-in carries it: `eln token revoke --label hq-web` ends them all at once. */
export const HQ_WEB_TOKEN_LABEL = 'hq-web';
export const ADMIN_NEXUS_APP_ENTRY = '/app';
export const ADMIN_NEXUS_CSP = "default-src 'self'; connect-src 'self' wss://admin.elanous.ai; frame-ancestors 'none'";

function normalizeHostValue(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[\s,]/u.test(trimmed)) return null;
  if (trimmed.startsWith('[')) return null;
  const colonAt = trimmed.indexOf(':');
  return colonAt >= 0 ? trimmed.slice(0, colonAt) : trimmed;
}

function requestUrlHostname(req: Request): string | null {
  try {
    return new URL(req.url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when either the request URL hostname or Host header targets `admin.elanous.ai`. */
export function isAdminNexusHostRequest(req: Request): boolean {
  const urlHost = requestUrlHostname(req);
  const headerHost = normalizeHostValue(req.headers.get('host'));
  return urlHost === ADMIN_NEXUS_HOST || headerHost === ADMIN_NEXUS_HOST;
}

function wantsHtmlLoginScreen(req: Request, pathname: string): boolean {
  if (req.method !== 'GET') return false;
  if (pathname !== '/' && pathname !== ADMIN_NEXUS_APP_ENTRY && !pathname.startsWith(`${ADMIN_NEXUS_APP_ENTRY}/`)) {
    return false;
  }
  const accept = (req.headers.get('accept') ?? '').toLowerCase();
  return accept.includes('text/html');
}

function adminLoginGateHtml(): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Operator Sign-In — admin.elanous.ai</title>',
    '<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#0f172a}main{border:1px solid #cbd5e1;border-radius:12px;padding:1.5rem}h1{font-size:1.25rem;margin:0 0 .75rem}p{color:#475569;line-height:1.5}</style>',
    '</head>',
    '<body>',
    '<main>',
    '<h1>Operator Sign-In Required</h1>',
    '<p>admin.elanous.ai is restricted to authenticated HQ operators. Open it from the HQ web sign-in.</p>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function unauthorizedAdminResponse(req: Request, pathname: string, reason: string): Response {
  const baseHeaders: Record<string, string> = {
    'cache-control': 'no-store',
    'www-authenticate': `Bearer realm="${ADMIN_NEXUS_HOST}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': ADMIN_NEXUS_CSP,
  };
  if (wantsHtmlLoginScreen(req, pathname)) {
    return new Response(adminLoginGateHtml(), {
      status: 401,
      headers: {
        ...baseHeaders,
        'content-type': 'text/html; charset=utf-8',
      },
    });
  }
  const resp = jsonResponse({ error: 'unauthorized', host: ADMIN_NEXUS_HOST, reason }, 401);
  for (const [k, v] of Object.entries(baseHeaders)) resp.headers.set(k, v);
  return resp;
}

/**
 * Default-deny operator guard for `admin.elanous.ai`.
 * Returns a `Response` when the request must be denied (`401`) or redirected (`302 -> /app`),
 * or `undefined` when the request is NOT for `admin.elanous.ai` OR is operator-authenticated
 * for a route under `/app` or `/v1`.
 */
export function guardAdminNexusHostRequest(req: Request, metaApi?: MetaApiOpts): Response | undefined {
  if (!isAdminNexusHostRequest(req)) return undefined;

  let pathname = '/';
  try {
    pathname = new URL(req.url).pathname || '/';
  } catch {
    return unauthorizedAdminResponse(req, '/', 'invalid-request-url');
  }

  // Reject spoofed/mismatched Host headers when the request URL itself targets admin.elanous.ai.
  const rawHostHeader = req.headers.get('host');
  if (rawHostHeader !== null) {
    const normalizedHeader = normalizeHostValue(rawHostHeader);
    if (normalizedHeader !== ADMIN_NEXUS_HOST) {
      return unauthorizedAdminResponse(req, pathname, 'admin-host-mismatch');
    }
  }

  if (!metaApi || !metaApi.bearerToken) {
    return unauthorizedAdminResponse(req, pathname, 'operator-auth-not-configured');
  }

  // The owner key, `eln token issue` tokens, noAuth, same-origin, member emt_* and setup elsb_* tokens all stop here.
  const offered = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
  const session = matchTempToken(offered);
  if (!session || (session.label !== HQ_WEB_TOKEN_LABEL && !session.label.startsWith(`${HQ_WEB_TOKEN_LABEL}.`))) {
    return unauthorizedAdminResponse(req, pathname, 'operator-login-required');
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/') {
    return new Response(null, {
      status: 302,
      headers: {
        location: ADMIN_NEXUS_APP_ENTRY,
        'cache-control': 'no-store',
        'content-security-policy': ADMIN_NEXUS_CSP,
        'x-content-type-options': 'nosniff',
      },
    });
  }

  return undefined;
}
