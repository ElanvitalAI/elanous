import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { jsonResponse } from './json-response.js';
import { OPS_BOARD_PATH } from './ops-board-route.js';
import type { TailnetAccessPolicy } from './tailnet-auth-contract.js';

const protectedRoutes = new Map<string, readonly string[]>([
  ['/hq/q', ['GET']],
  ['/hq/q/stats', ['GET']],
  ['/hq/mail/stream', ['GET']],
  ['/hq/mail/stream/stats', ['GET']],
  [OPS_BOARD_PATH, ['GET', 'POST']],
  ['/v1/nexus/admin/mcp-reload', ['POST']],
  ['/v1/nexus/admin/pwa-dev-proxy', ['GET', 'POST', 'DELETE']],
]);

export function isTailnetProtectedPath(path: string): boolean {
  return protectedRoutes.has(path);
}

const verifiedRequests = new WeakSet<Request>();

export function isVerifiedTailnetRequest(req: Request): boolean {
  return verifiedRequests.has(req);
}

function isLogin(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s,\x00-\x1f\x7f]+$/u.test(value);
}

export function loadTailnetAccessPolicy(path: string): TailnetAccessPolicy {
  const policy = parse(readFileSync(path, 'utf8')) as TailnetAccessPolicy | null;
  if (typeof policy?.socket !== 'string' || !isAbsolute(policy.socket) ||
      !Array.isArray(policy.routes) || policy.routes.some(grant =>
        !protectedRoutes.get(grant?.path)?.includes(grant?.method) ||
        !Array.isArray(grant.logins) || !grant.logins.length || !grant.logins.every(isLogin))) {
    throw new Error('Invalid Nexus Tailnet access policy');
  }
  return policy;
}

/** Keep this socket in a private, daemon-owned directory. The only proxy with
 * access must be HTTP-mode Tailscale Serve, which strips inbound identity headers.
 */
export function startTailnetAccess(
  policy: TailnetAccessPolicy,
  dispatch: (req: Request) => Promise<Response | undefined>,
) {
  const parent = lstatSync(dirname(policy.socket));
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() ||
      (parent.mode & 0o077) !== 0 || existsSync(policy.socket)) {
    throw new Error('Nexus Tailnet access requires an unused socket in a private daemon-owned directory');
  }
  return Bun.serve({
    unix: policy.socket,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      const login = req.headers.get('tailscale-user-login');
      const allowed = protectedRoutes.get(path)?.includes(req.method) &&
        isLogin(login) &&
        policy.routes.some(grant => grant.path === path && grant.method === req.method && grant.logins.includes(login));
      debug.log('nexus.tailnet-auth', allowed ? 'allowed' : 'denied', {
        method: req.method,
        route: isTailnetProtectedPath(path) ? path : 'unlisted',
        reason: allowed ? 'route-grant' : isLogin(login) ? 'no-route-grant' : 'missing-identity',
      });
      if (!allowed) return jsonResponse({ error: 'forbidden' }, 403);
      if (path === '/hq/mail/stream') server.timeout(req, 0);
      verifiedRequests.add(req);
      return (await dispatch(req)) ?? jsonResponse({ error: 'not-found' }, 404);
    },
  });
}
