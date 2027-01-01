import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { jsonResponse } from './json-response.js';
import { phoneAtGate } from './phone-claim.js';
import { OPS_BOARD_PATH } from './ops-board-route.js';
import { handleHqOperatorSession, isHqOperatorPath, type HqOperatorPorts } from './hq-operator-session.js';
import { HQ_OPERATOR_SESSION_PATH, type TailnetAccessPolicy } from './tailnet-auth-contract.js';

const protectedRoutes = new Map<string, readonly string[]>([
  ['/hq/q', ['GET']],
  ['/hq/q/stats', ['GET']],
  ['/hq/mail/stream', ['GET']],
  ['/hq/mail/stream/stats', ['GET']],
  [HQ_OPERATOR_SESSION_PATH, ['POST', 'DELETE']],
  [OPS_BOARD_PATH, ['GET', 'POST']],
  ['/v1/nexus/admin/mcp-reload', ['POST']],
  ['/v1/nexus/admin/pwa-dev-proxy', ['GET', 'POST', 'DELETE']],
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);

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

function isLoopbackListen(value: unknown): value is { host: string; port: number; passThrough?: boolean } {
  const listen = value as { host?: unknown; port?: unknown; passThrough?: unknown } | null;
  return typeof listen?.host === 'string' && LOOPBACK_HOSTS.has(listen.host) &&
    Number.isInteger(listen.port) && (listen.port as number) > 0 && (listen.port as number) < 65536 &&
    (listen.passThrough === undefined || typeof listen.passThrough === 'boolean');
}

export function loadTailnetAccessPolicy(path: string): TailnetAccessPolicy {
  const policy = parse(readFileSync(path, 'utf8')) as TailnetAccessPolicy | null;
  const hasSocket = policy?.socket !== undefined;
  const hasListen = policy?.listen !== undefined;
  if (!policy || (!hasSocket && !hasListen) ||
      (hasSocket && (typeof policy.socket !== 'string' || !isAbsolute(policy.socket))) ||
      (hasListen && !isLoopbackListen(policy.listen)) ||
      !Array.isArray(policy.routes) || policy.routes.some(grant =>
        !protectedRoutes.get(grant?.path)?.includes(grant?.method) ||
        !Array.isArray(grant.logins) || !grant.logins.length || !grant.logins.every(isLogin))) {
    throw new Error('Invalid Nexus Tailnet access policy');
  }
  return policy;
}

const keepsMainListenerByPath = new Map<string, boolean>();

/** NEXUS-TAILNET-LOOPBACK-GATE — does the configured policy bind a loopback `listen` gate?
 * Then Tailnet traffic reaches Nexus through that gate, and the main listener stays the local door:
 * its admin routes stay bearer-only (HQ-local `mcp-reload` · `pwa-dev-proxy` keep working), while
 * `/hq/*` and the ops board still need a verified request everywhere. A socket-only policy keeps the
 * main listener strict. Read once per policy path (policy changes need a restart); an unreadable
 * policy counts as socket-only (fail closed). */
export function tailnetPolicyHasLoopbackGate(path = process.env.ELANOUS_NEXUS_TAILNET_POLICY): boolean {
  if (!path) return false;
  const cached = keepsMainListenerByPath.get(path);
  if (cached !== undefined) return cached;
  let keeps = false;
  try { keeps = loadTailnetAccessPolicy(path).listen !== undefined; } catch { keeps = false; }
  keepsMainListenerByPath.set(path, keeps);
  return keeps;
}

/** In-process tests that rewrite a policy file at the same path call this between servers. */
export function resetTailnetPolicyCache(): void {
  keepsMainListenerByPath.clear();
}

/** Whether the main listener must refuse this protected path unless the request was verified. */
export function mainListenerRequiresTailnetIdentity(path: string): boolean {
  if (!isTailnetProtectedPath(path)) return false;
  if (path.startsWith('/hq/') || path === OPS_BOARD_PATH) return true;
  const policyPath = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
  return Boolean(policyPath) && !tailnetPolicyHasLoopbackGate(policyPath);
}

type GateServer = { timeout(req: Request, seconds: number): void };
type GateDispatch = (req: Request, server?: GateServer) => Promise<Response | undefined>;

function tailnetFetch(
  policy: TailnetAccessPolicy,
  dispatch: GateDispatch,
  passThrough?: (req: Request, server: GateServer) => Promise<Response | undefined>,
  operatorPorts?: HqOperatorPorts,
) {
  // undefined only from passThrough after a WebSocket upgrade — Bun takes the upgraded socket as the answer.
  return async (req: Request, server: GateServer): Promise<Response | undefined> => {
    const path = new URL(req.url).pathname;
    if (passThrough && !isTailnetProtectedPath(path)) return (await phoneAtGate(req, path, policy, operatorPorts)) ?? passThrough(req, server);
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
    // Answered here and nowhere else: only the gate knows the granted login and the policy's devices.
    if (isHqOperatorPath(path)) return handleHqOperatorSession(req, login!, policy, operatorPorts);
    verifiedRequests.add(req);
    return (await dispatch(req, server)) ?? jsonResponse({ error: 'not-found' }, 404);
  };
}

/** The ordinary Nexus handler a `passThrough` gate hands unlisted routes to (same server options). */
export interface TailnetGateFrontDoor {
  fetch(req: Request, server: unknown): Promise<Response | undefined>;
  websocket?: unknown;
  idleTimeout?: number;
  maxRequestBodySize?: number;
}

export interface TailnetAccessListener {
  readonly port?: number;
  stop(closeActiveConnections?: boolean): void;
}

/** Keep a socket in a private, daemon-owned directory; bind `listen` on loopback only.
 * The only proxy in front of either must be HTTP-mode Tailscale Serve, which strips
 * inbound identity headers and sets its own. A loopback port can be reached by any local
 * process — on HQ those already run `eln` with full authority (OP 12-11 A안).
 */
export function startTailnetAccess(
  policy: TailnetAccessPolicy,
  dispatch: GateDispatch,
  frontDoor?: TailnetGateFrontDoor,
  operatorPorts?: HqOperatorPorts,
): TailnetAccessListener {
  if (policy.socket) {
    const parent = lstatSync(dirname(policy.socket));
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() ||
        (parent.mode & 0o077) !== 0 || existsSync(policy.socket)) {
      throw new Error('Nexus Tailnet access requires an unused socket in a private daemon-owned directory');
    }
  }
  if (policy.listen && !isLoopbackListen(policy.listen)) {
    throw new Error('Nexus Tailnet access listen must be a loopback host and port');
  }
  if (policy.listen?.passThrough && !frontDoor) {
    throw new Error('Nexus Tailnet access passThrough needs the Nexus front-door handler');
  }
  const servers: Array<ReturnType<typeof Bun.serve>> = [];
  try {
    const gateOnly = tailnetFetch(policy, dispatch, undefined, operatorPorts) as (req: Request, server: GateServer) => Promise<Response>;
    if (policy.socket) servers.push(Bun.serve({ unix: policy.socket, fetch: gateOnly }));
    if (policy.listen?.passThrough && frontDoor) {
      // Front door: unlisted routes (and WebSocket upgrades) take the ordinary handler; undefined = upgraded.
      const fetch = tailnetFetch(policy, dispatch, (req, server) => frontDoor.fetch(req, server), operatorPorts);
      servers.push(Bun.serve({
        hostname: policy.listen.host, port: policy.listen.port, fetch,
        ...(frontDoor.idleTimeout !== undefined ? { idleTimeout: frontDoor.idleTimeout } : {}),
        ...(frontDoor.maxRequestBodySize !== undefined ? { maxRequestBodySize: frontDoor.maxRequestBodySize } : {}),
        ...(frontDoor.websocket ? { websocket: frontDoor.websocket } : {}),
      } as unknown as Parameters<typeof Bun.serve>[0]));
    } else if (policy.listen) {
      servers.push(Bun.serve({ hostname: policy.listen.host, port: policy.listen.port, fetch: gateOnly }));
    }
  } catch (error) {
    for (const server of servers) server.stop(true);
    throw error;
  }
  const tcp = policy.listen ? servers[servers.length - 1] : undefined;
  return {
    port: tcp?.port,
    stop(closeActiveConnections?: boolean) { for (const server of servers) server.stop(closeActiveConnections); },
  };
}
