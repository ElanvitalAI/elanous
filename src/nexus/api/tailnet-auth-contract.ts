/** NEXUS-SERVE-TAILNET-AUTH: Serve supplies a login over a dedicated listener.
 * Each grant authorizes one exact method and path for the named login(s).
 *
 * The listener is a Unix socket (`socket`), a loopback TCP port (`listen`), or both.
 * `listen` exists for Tailscale builds that cannot dial a Unix socket (the sandboxed
 * macOS app extension answers 502 for `serve unix:` targets — 12-11 HQ measurement).
 * A `listen` gate sits beside the main Nexus port: the main listener keeps its own
 * Serve mount and its bearer-only admin routes (NEXUS-TAILNET-LOOPBACK-GATE).
 */
/** HQ-MODE-BY-COMPANY-ACCOUNT — the desktop app's door to the headquarters (hq-operator-session.ts). */
export const HQ_OPERATOR_SESSION_PATH = '/hq/operator/session';

/** Who may get an owner token there, beside the route grant. Missing, empty or malformed = nobody. */
export interface HqOperatorPolicy {
  /** Where the one-time ticket is confirmed: an https origin. */
  member_server: string;
  /** The member server's short name of the company this machine belongs to. */
  company: string;
  /** This machine's own address, as the company told the member server: a ticket made for another address does not open it. */
  address: string;
  /** Tailscale stable node ids (`tailscale whois --json <ip>` → Node.StableID). A login or a name is not enough. */
  devices: readonly string[];
  /** Devices without the app (a tablet), same ids: there the headquarters' own page `/app/hq` may ask, and only it. Missing = no page may. */
  browsers?: readonly string[];
  /** Phones with the Elanous app, same ids: there a one-time code made on this machine (`elanous phone link --headquarters`) is changed
   * for a key that works on that one device. Missing = no phone may. */
  phones?: readonly string[];
  /** Notices for those phones, sent from here with Apple's key of this vault: absent = none, `test` = only the test notice, `on` = the
   *  kinds that graphs/policies/notice-push.yaml names for a headquarters. */
  phone_notices?: 'test' | 'on';
  /** Android phones in `phones` are told through this Google project. `sign_in`: the gcloud folder of the account that may send; no key file. Absent = Android phones are told nothing. */
  readonly google_notices?: { readonly project: string; readonly sign_in: string };
  /** The owner's own local devices, same ids, each also under `devices` or `browsers`: they stay signed in and are not asked again after a working day.
   * Never a server, and never a machine on which other programs run under the owner's name. Missing = none. */
  own?: readonly string[];
}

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
  operator?: HqOperatorPolicy;
}
