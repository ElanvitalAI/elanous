/** NEXUS-SERVE-TAILNET-AUTH: Serve supplies a login over a dedicated listener.
 * Each grant authorizes one exact method and path for the named login(s).
 *
 * The listener is a Unix socket (`socket`), a loopback TCP port (`listen`), or both.
 * `listen` exists for Tailscale builds that cannot dial a Unix socket (the sandboxed
 * macOS app extension answers 502 for `serve unix:` targets — 12-11 HQ measurement).
 * A `listen` gate sits beside the main Nexus port: the main listener keeps its own
 * Serve mount and its bearer-only admin routes (NEXUS-TAILNET-LOOPBACK-GATE).
 */
export interface TailnetRouteGrant {
  method: string;
  path: string;
  logins: readonly string[];
}

export interface TailnetLoopbackListen {
  /** Loopback only: `127.0.0.1` or `::1`. */
  host: string;
  port: number;
  /** Front door: requests to routes outside the protected list (PWA · `/v1/*` · ACP WebSocket) go
   * to the ordinary Nexus handler with its usual bearer checks, as through a plain Serve forward.
   * Protected routes still need a granted Serve identity. Default false (gate only · unlisted = 403). */
  passThrough?: boolean;
}

export interface TailnetAccessPolicy {
  socket?: string;
  listen?: TailnetLoopbackListen;
  routes: readonly TailnetRouteGrant[];
}
