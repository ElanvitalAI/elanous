/** NEXUS-SERVE-TAILNET-AUTH: Serve supplies a login over a dedicated Unix listener.
 * Each grant authorizes one exact method and path for the named login(s).
 */
export interface TailnetRouteGrant {
  method: string;
  path: string;
  logins: readonly string[];
}

export interface TailnetAccessPolicy {
  socket: string;
  routes: readonly TailnetRouteGrant[];
}
