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
import { issueTempToken, matchTempToken, revokeTempTokens } from '../../auth/temp-tokens.js';
import { debug } from '../../debug/log.js';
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
const live: HqOperatorPorts = {
  whois: async (ip) => JSON.parse((await promisify(execFile)('tailscale', ['whois', '--json', ip], { timeout: limits.device_lookup_ms })).stdout),
  fetch: (url, init) => fetch(url, init),
};

const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string' && /^[A-Za-z0-9]+$/.test(id));

/** The policy's `operator` block, or null when it is missing or not exactly right: then nobody gets in. */
export function hqOperatorPolicy(policy: TailnetAccessPolicy): HqOperatorPolicy | null {
  const raw = policy.operator as Partial<Record<keyof HqOperatorPolicy, unknown>> | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.company !== 'string' || !raw.company.trim()
      || !ids(raw.devices) || !raw.devices.length || (raw.browsers !== undefined && !ids(raw.browsers))) return null;
  const origin = (value: unknown): string | null => {
    try { const url = new URL(String(value)); return url.protocol === 'https:' && url.origin === String(value).replace(/\/$/, '') ? url.origin : null; } catch { return null; }
  };
  const member_server = origin(raw.member_server), address = origin(raw.address);
  return member_server && address ? { member_server, address, company: raw.company, devices: raw.devices, browsers: raw.browsers ?? [] } : null;
}

interface Device { id: string; name: string; login: string }

/** The device that asks. Serve writes X-Forwarded-For itself (a caller's own copy is dropped), so exactly one Tailnet address is there. */
async function askingDevice(req: Request, whois: HqOperatorPorts['whois']): Promise<Device | null> {
  const ip = req.headers.get('x-forwarded-for')?.trim() ?? '';
  const family = ip.includes(':') ? 'ipv6' : 'ipv4';
  try {
    if (!tailnet.check(ip, family)) return null;
    const found = await whois(ip) as { Node?: { StableID?: unknown; ComputedName?: unknown; Tags?: unknown[]; Sharer?: unknown }; UserProfile?: { LoginName?: unknown } } | null;
    const node = found?.Node;
    const login = found?.UserProfile?.LoginName;
    if (typeof node?.StableID !== 'string' || node.Tags?.length || node.Sharer || typeof login !== 'string') return null;
    return { id: node.StableID, name: typeof node.ComputedName === 'string' ? node.ComputedName : '', login };
  } catch { return null; }
}

/** One ticket, once: the member server ends it with this question. Anything but a clear yes for this company is a no. */
async function companyOperator(ticket: string, policy: HqOperatorPolicy, ask: HqOperatorPorts['fetch']): Promise<'yes' | 'no' | 'busy' | 'unreachable'> {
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

/** Called by the Tailnet gate itself, after the route grant matched `login`. The main listener never serves this path. */
export async function handleHqOperatorSession(req: Request, login: string, access: TailnetAccessPolicy, ports: HqOperatorPorts = live): Promise<Response> {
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
  if (!device || device.login !== login || !(page ? policy.browsers! : policy.devices).includes(device.id)) return refuse('device-not-approved', 403, device ?? undefined);
  if (req.method === 'DELETE') {
    const held = matchTempToken((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''), store);
    if (!held?.label.startsWith(HQ_OPERATOR_TOKEN_LABEL)) return refuse('no-session', 403, device);
    revokeTempTokens({ id: held.id }, store);
    debug.log('nexus.hq-operator', 'ended', { id: held.id, login, device: device.name, deviceId: device.id });
    return answer({ ok: true });
  }
  const text = await req.text().catch(() => '');
  let ticket: unknown;
  try { ticket = text.length <= limits.max_body_chars ? (JSON.parse(text) as { ticket?: unknown } | null)?.ticket : undefined; } catch { ticket = undefined; }
  if (typeof ticket !== 'string' || !/^hqt_[A-Za-z0-9_-]{20,}$/.test(ticket)) return refuse('no-ticket', 400, device);
  const company = await companyOperator(ticket, policy, ports.fetch);
  if (company === 'unreachable') return refuse('member-server-unreachable', 503, device);
  if (company === 'busy') return refuse('member-server-busy', 429, device);
  if (company === 'no') return refuse('not-an-operator', 403, device);
  try {
    const name = device.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    const { id, token, expiresAt } = issueTempToken({ ttlMs: limits.session_ttl_ms, label: [HQ_OPERATOR_TOKEN_LABEL, ...(page ? ['page'] : []), ...(name ? [name] : [])].join('.'), ...store });
    debug.log('nexus.hq-operator', 'issued', { id, login, device: device.name, deviceId: device.id, expiresAt });
    return answer({ token, expiresAt });
  } catch { return refuse('unavailable', 503, device); }
}

export const isHqOperatorPath = (path: string): boolean => path === HQ_OPERATOR_SESSION_PATH;
