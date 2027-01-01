// HQ-MODE-BY-COMPANY-ACCOUNT — the headquarters' own door for the desktop app's «Headquarters» view. All three must hold:
//   1. the Tailnet login is granted this route and the DEVICE is on the policy's list (its stable node id, looked up from the
//      Tailnet — many machines share one login, and a name or an address proves nothing);
//   2. the member server confirms a one-time ticket: this very company, an operator of its headquarters, signed in just now;
//   3. the app asks. A web page never does, except this address' own page on a device that is listed for it (`browsers`).
// The answer is an owner token as `eln token issue` makes it. The app keeps it in memory and gives it back when the person leaves.
import { execFile } from 'node:child_process';
import { BlockList } from 'node:net';
import { promisify } from 'node:util';
import limits from '../../../graphs/policies/nexus-hq-operator.yaml';
import ownLimits from '../../../graphs/policies/own-devices.yaml';
import { answerFor, askToComeIn, endLetIn, isLetIn } from '../../auth/let-in.js';
import { endOwnDevice, listOwnDevices, matchOwnDevice, rememberOwnDevice, type OwnDevice } from '../../auth/own-devices.js';
import { issueTempToken, matchTempToken, revokeTempTokens } from '../../auth/temp-tokens.js';
import { debug } from '../../debug/log.js';
import { readKept } from '../../hq-door/kept.js';
import { jsonResponse } from './json-response.js';
import { HQ_OPERATOR_SESSION_PATH, type HqOperatorPolicy, type TailnetAccessPolicy } from './tailnet-auth-contract.js';

/** Every token of this door carries it: `eln token revoke --label hq-desktop` ends them all at once. */
export const HQ_OPERATOR_TOKEN_LABEL = 'hq-desktop';
/** Only a program can send this header; a web page would need a permission the Nexus never gives. */
export const HQ_OPERATOR_CLIENT_HEADER = 'x-elanous-desktop';
/** What the headquarters' own page says there. Another site's page cannot send it: that needs the same permission. */
export const HQ_OPERATOR_PAGE_CLIENT = 'hq-page';

const tailnet = new BlockList();
tailnet.addSubnet('100.64.0.0', 10);
tailnet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

export interface HqOperatorPorts {
  /** `tailscale whois --json <ip>`: the device behind a Tailnet address. */
  whois(ip: string): Promise<unknown>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** Tests keep their tokens in a folder of their own. */
  tokenDir?: string;
}
export const HQ_OPERATOR_PORTS: HqOperatorPorts = {
  whois: async (ip) => JSON.parse((await promisify(execFile)('tailscale', ['whois', '--json', ip], { timeout: limits.device_lookup_ms })).stdout),
  fetch: (url, init) => fetch(url, init),
};

const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string' && /^[A-Za-z0-9]+$/.test(id));

/** The policy's `operator` block, or null when it is missing or not exactly right: then nobody gets in. */
export function hqOperatorPolicy(policy: TailnetAccessPolicy): HqOperatorPolicy | null {
  const raw = policy.operator as Partial<Record<keyof HqOperatorPolicy, unknown>> | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.company !== 'string' || !raw.company.trim()
      || !ids(raw.devices) || !raw.devices.length || (raw.browsers !== undefined && !ids(raw.browsers)) || (raw.phones !== undefined && !ids(raw.phones))
      || (raw.own !== undefined && !ids(raw.own))) return null;
  const origin = (value: unknown): string | null => {
    try { const url = new URL(String(value)); return url.protocol === 'https:' && url.origin === String(value).replace(/\/$/, '') ? url.origin : null; } catch { return null; }
  };
  // Android phones of this headquarters: the project that hands notices over, and the folder where the account of its operation is signed in.
  const google = raw.google_notices as { project?: unknown; sign_in?: unknown } | undefined;
  const google_notices = typeof google?.project === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(google.project) && typeof google.sign_in === 'string' && /^\/[^\0]+$/.test(google.sign_in) && !google.sign_in.split('/').includes('..')
    ? { project: google.project, sign_in: google.sign_in } : undefined;
  const member_server = origin(raw.member_server), address = origin(raw.address);
  return member_server && address ? { member_server, address, company: raw.company, devices: raw.devices, browsers: raw.browsers ?? [], phones: raw.phones ?? [], own: raw.own ?? [], ...(raw.phone_notices === 'test' || raw.phone_notices === 'on' ? { phone_notices: raw.phone_notices } : {}), ...(google_notices ? { google_notices } : {}) } : null;
}

// What a remembered browser holds: no script of the page can read it, and it goes to this one path only.
const KEPT_COOKIE = '__Secure-hq_device', KEPT_SECONDS = Math.floor(ownLimits.unused_ms / 1000);
const keptCookie = (secret: string, seconds: number, name = KEPT_COOKIE): string => `${name}=${secret}; Path=${HQ_OPERATOR_SESSION_PATH}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
// The browser that shows the QR of a new device, until the finger has answered.
const ASKING_COOKIE = '__Secure-hq_asking';
const keptSecret = (req: Request, name = KEPT_COOKIE): string | null => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{43})(?:;|$)`, 'u').exec(req.headers.get('cookie') ?? '')?.[1] ?? null;
const ownLabel = (id: string): string => `own-${id}`;
/** A lost device: what it holds and every token it was given end together. */
export function endOwnDeviceAndTokens(id: string, where: { dir?: string } = {}): boolean {
  const rows = listOwnDevices(where), device = rows.find((row) => row.id === id)?.device ?? id;
  // A device that a finger let in goes as a whole: every browser of it, and it must be let in again. `id` may be the device's own.
  const gone = endLetIn(device, where), all = gone ? rows.filter((row) => row.device === device).map((row) => row.id) : [id];
  const ended = all.map((one) => { const over = endOwnDevice(one, where); revokeTempTokens({ label: `${HQ_OPERATOR_TOKEN_LABEL}.page.${ownLabel(one)}` }, where); return over; });
  return gone || ended.includes(true);
}

interface Device { id: string; name: string; login: string; /** What the Tailnet says of its system; often nothing. */ system?: string }

/** The device that asks. Serve writes X-Forwarded-For itself (a caller's own copy is dropped), so exactly one Tailnet address is there. */
export async function askingDevice(req: Request, whois: HqOperatorPorts['whois']): Promise<Device | null> {
  const ip = req.headers.get('x-forwarded-for')?.trim() ?? '';
  const family = ip.includes(':') ? 'ipv6' : 'ipv4';
  try {
    if (!tailnet.check(ip, family)) return null;
    const found = await whois(ip) as { Node?: { StableID?: unknown; ComputedName?: unknown; Tags?: unknown[]; Sharer?: unknown; Hostinfo?: { OS?: unknown } }; UserProfile?: { LoginName?: unknown } } | null;
    const node = found?.Node;
    const login = found?.UserProfile?.LoginName;
    if (typeof node?.StableID !== 'string' || node.Tags?.length || node.Sharer || typeof login !== 'string') return null;
    return { id: node.StableID, name: typeof node.ComputedName === 'string' ? node.ComputedName : '', login, ...(typeof node.Hostinfo?.OS === 'string' ? { system: node.Hostinfo.OS } : {}) };
  } catch { return null; }
}

/** One ticket, once: the member server ends it with this question. Anything but a clear yes for this company is a no. */
export async function companyOperator(ticket: string, policy: HqOperatorPolicy, ask: HqOperatorPorts['fetch']): Promise<'yes' | 'no' | 'busy' | 'unreachable'> {
  let response: Response;
  try {
    response = await ask(`${policy.member_server}/v1/members/hq-ticket/redeem`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(limits.member_server_ms),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket, address: policy.address }),
    });
  } catch { return 'unreachable'; }
  if (response.status === 429) return 'busy';
  if (response.status >= 500) return 'unreachable';
  if (response.status !== 200) return 'no';
  const body = await response.json().catch(() => null) as { ok?: unknown; company?: unknown } | null;
  return body?.ok === true && body.company === policy.company ? 'yes' : 'no';
}

/** The headquarters' address outside the private network, while its door is open: the page sends a browser back there once, as the sign that this road works. */
const outsideDoor = (dir?: string): string | null => { try { const kept = readKept(dir); return kept.open ? `https://${kept.host}` : null; } catch { return null; } };

/** Called by the Tailnet gate itself, after the route grant matched `login`. The main listener never serves this path. */
export async function handleHqOperatorSession(req: Request, login: string, access: TailnetAccessPolicy, ports: HqOperatorPorts = HQ_OPERATOR_PORTS): Promise<Response> {
  const store = ports.tokenDir ? { dir: ports.tokenDir } : {};
  const answer = (body: unknown, status = 200): Response => { const r = jsonResponse(body, status); r.headers.set('cache-control', 'no-store'); return r; };
  const refuse = (reason: string, status = 403, device?: Device): Response => {
    debug.log('nexus.hq-operator', 'refused', { reason, ...(device ? { device: device.name, deviceId: device.id } : {}) });
    return answer({ error: reason }, status);
  };
  // A page open in the operator's browser rides the same device: browsers name themselves in these headers.
  const policy = hqOperatorPolicy(access), client = req.headers.get(HQ_OPERATOR_CLIENT_HEADER);
  // This address' own page: the browser itself says so in two headers that no page can write.
  const page = client === HQ_OPERATOR_PAGE_CLIENT && !!policy && req.headers.get('origin') === policy.address && req.headers.get('sec-fetch-site') === 'same-origin';
  if (!page && (req.headers.has('origin') || req.headers.has('sec-fetch-site') || client !== 'hq')) return refuse('not-the-app');
  if (!policy) return refuse('not-set-up');
  const device = await askingDevice(req, ports.whois);
  if (!device || device.login !== login) return refuse('device-not-approved', 403, device ?? undefined);
  const text = req.method === 'POST' ? await req.text().catch(() => '') : '';
  let sent: { ticket?: unknown; ask?: unknown; wait?: unknown } | null;
  try { sent = text.length <= limits.max_body_chars ? JSON.parse(text) as typeof sent : null; } catch { sent = null; }
  let yes = false;
  if (page && (sent?.ask === true || sent?.wait === true)) { const said = newDevice(sent.ask === true); if (said !== 'yes') return said; yes = true; }
  const letIn = page && device.system !== 'linux' && isLetIn(device.id, store);
  if (!letIn && !(page ? policy.browsers! : policy.devices).includes(device.id)) return refuse('device-not-approved', 403, device);
  // One of the owner's own: on the list by its id or let in by his finger, and no Linux machine even when somebody wrote one there.
  const own = (letIn || policy.own!.includes(device.id)) && device.system !== 'linux', kept = own && page ? keptSecret(req) : null;
  if (req.method === 'DELETE') {
    const held = matchTempToken((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''), store);
    const ours = held?.label.startsWith(HQ_OPERATOR_TOKEN_LABEL) ? held : null, known = kept ? matchOwnDevice(kept, device.id, store) : null;
    if (!ours && !known) return refuse('no-session', 403, device);
    if (ours) revokeTempTokens({ id: ours.id }, store);
    if (known) endOwnDevice(known.id, store); // the person's own press: this browser signs in anew next time
    debug.log('nexus.hq-operator', 'ended', { id: ours?.id, login, device: device.name, deviceId: device.id });
    const gone = answer({ ok: true });
    if (known) gone.headers.append('set-cookie', keptCookie('', 0));
    return gone;
  }
  const ticket = sent?.ticket;
  // A browser that came in on this very device before: the Tailnet names the device, the browser brings what it was given there.
  const known = ticket === undefined && kept ? matchOwnDevice(kept, device.id, store) : null;
  if (!known && !yes) { const no = await notThisCompany(ticket); if (no) return no; }
  let remembered: { secret: string; row: OwnDevice } | null = null;
  try {
    const name = device.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    if (own && page && !known) remembered = rememberOwnDevice(device.id, name, store);
    const row = known ?? remembered?.row;
    const { id, token, expiresAt } = issueTempToken({ ttlMs: limits.session_ttl_ms, label: [HQ_OPERATOR_TOKEN_LABEL, ...(page ? ['page'] : []), ...(row ? [ownLabel(row.id)] : []), ...(name ? [name] : [])].join('.'), ...store });
    debug.log('nexus.hq-operator', 'issued', { id, login, device: device.name, deviceId: device.id, expiresAt, own, by: known ? 'device' : yes ? 'finger' : 'account' });
    const outside = own && page ? outsideDoor(store.dir) : null;
    const given = answer({ token, expiresAt, ...(own ? { own: true } : {}), ...(outside ? { door: outside } : {}) });
    // Kept again at each use: a browser forgets after its own time what is not renewed.
    if (remembered || known) given.headers.append('set-cookie', keptCookie(remembered?.secret ?? kept!, KEPT_SECONDS));
    if (yes) given.headers.append('set-cookie', keptCookie('', 0, ASKING_COOKIE));
    return given;
  } catch { return refuse('unavailable', 503, device); }

  /** A device that is not known yet, or a new browser of one that is: a QR for the phone, then the answer of the finger. */
  function newDevice(begins: boolean): Response | 'yes' {
    const outside = outsideDoor(store.dir);
    // No server asks, and nobody can answer while the outside door is shut.
    if (device!.system === 'linux' || !outside) return refuse(outside ? 'device-not-approved' : 'no-door', outside ? 403 : 409, device!);
    try {
      if (begins) {
        const { code, browser, number, until } = askToComeIn({ device: device!.id, name: device!.name, system: device!.system ?? '' }, store);
        const shown = answer({ link: `${outside}/#let=${code}`, number, until });
        shown.headers.append('set-cookie', keptCookie(browser, Math.ceil((until - Date.now()) / 1000), ASKING_COOKIE));
        return shown;
      }
      const secret = keptSecret(req, ASKING_COOKIE), said = secret ? answerFor(secret, device!.id, store) : 'over';
      return said === 'yes' ? said : said === 'waiting' ? answer({ waiting: true }, 202) : refuse('asking-over', 410, device!);
    } catch { return refuse('unavailable', 503, device!); }
  }

  async function notThisCompany(given: unknown): Promise<Response | null> {
    if (typeof given !== 'string' || !/^hqt_[A-Za-z0-9_-]{20,}$/.test(given)) return refuse('no-ticket', 400, device!);
    const company = await companyOperator(given, policy!, ports.fetch);
    if (company === 'unreachable') return refuse('member-server-unreachable', 503, device!);
    if (company === 'busy') return refuse('member-server-busy', 429, device!);
    return company === 'no' ? refuse('not-an-operator', 403, device!) : null;
  }
}

export const isHqOperatorPath = (path: string): boolean => path === HQ_OPERATOR_SESSION_PATH;
