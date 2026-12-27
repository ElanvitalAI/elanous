import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BlockList } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';

const peers = new BlockList();
// Tailscale's CGNAT and ULA prefixes, including IPv4-mapped sockets.
peers.addSubnet('100.64.0.0', 10);
peers.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

function loadPolicy() {
  const raw = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/guardian-spot-workers.yaml'), 'utf8'));
  const tag = raw.providers.tailnet_tag;
  // Only these wire operations can be granted, even if a policy mistakenly names another ledger tool.
  const mail = new Set(['seat-mail-receipts', 'seat-mail-rest', 'seat-mail-read', 'msg_post', 'msg_ack']);
  const p = raw.nexus_access;
  if (typeof tag !== 'string' || !/^tag:[a-z][a-z0-9-]*$/.test(tag) ||
      !Number.isInteger(p.whois_timeout_ms) || !Array.isArray(p.hq_tools) ||
      !p.hq_tools.every((s: unknown) => typeof s === 'string' && mail.has(s)))
    throw new Error('Invalid spot access policy');
  return { tag, timeout: Math.max(100, Math.min(5000, p.whois_timeout_ms)),
    read: p.read, write: p.write, mutation: p.mutation, tools: new Set<string>(p.hq_tools) };
}
let cached: ReturnType<typeof loadPolicy>;

export type PeerWhois = (ip: string, timeout: number) => Promise<unknown>;

const whois: PeerWhois = async (ip, timeout) => {
  const { stdout } = await promisify(execFile)('tailscale', ['whois', '--json', ip], { timeout });
  return JSON.parse(stdout);
};

/** Whether the socket belongs to an iPhone that a person logged in to the tailnet: read from the tailnet, never from the request.
 *  A tagged server, a device shared from another tailnet, a proxied socket or a failed lookup is not one. */
export async function loggedInIphone(peer?: string, lookup: PeerWhois = whois): Promise<boolean> {
  if (!peer || !peers.check(peer, peer.includes(':') ? 'ipv6' : 'ipv4')) return false;
  try {
    const found = await lookup(peer.replace(/^::ffff:(?=\d+\.)/i, ''), (cached ??= loadPolicy()).timeout);
    const node = (found as { Node?: { Tags?: unknown[]; User?: unknown; Sharer?: unknown; Hostinfo?: { OS?: unknown } } } | null)?.Node;
    return typeof node?.User === 'number' && node.User > 0 && !node.Tags?.length && !node.Sharer && node.Hostinfo?.OS === 'iOS';
  } catch {
    debug.log('nexus.tailnet-auth', 'phone-unknown', {});
    return false;
  }
}

export function spotAccess(req: Request, peer?: string, lookup = whois):
'ordinary' | Promise<'ordinary' | 'deny' | 'query' | 'remember'> {
  if (!peer || !peers.check(peer, peer.includes(':') ? 'ipv6' : 'ipv4')) return 'ordinary';
  return spotTailnetAccess(req, peer, lookup);
}

async function spotTailnetAccess(req: Request, peer: string, lookup: PeerWhois):
Promise<'ordinary' | 'deny' | 'query' | 'remember'> {
  const url = new URL(req.url);
  const route = req.method + ' ' + url.pathname;
  try {
    const policy = cached ??= loadPolicy();
    const result = await lookup(peer.replace(/^::ffff:(?=\d+\.)/i, ''), policy.timeout);
    const node = (result as { Node?: { Tags?: unknown; User?: number } })?.Node;
    // An untagged user node can omit Tags. An empty/malformed answer is not a user.
    const tags = node?.Tags ?? (typeof node?.User === 'number' && node.User > 0 ? [] : undefined);
    if (!Array.isArray(tags) || !tags.every(t => typeof t === 'string' && /^tag:[a-z][a-z0-9-]*$/.test(t)))
      throw new Error('Invalid WhoIs identity');
    if (!tags.includes(policy.tag)) return 'ordinary';
    if (route === policy.read && route === 'GET /hq/q') {
      // The gate also carries ledger mutations in repeated GET arguments.
      const [verb, sub, tool] = url.searchParams.getAll('a');
      if (url.searchParams.has('mail') ? policy.tools.has('seat-mail-rest')
        : verb !== 'work' || sub !== 'hq-tool' || policy.tools.has(tool)) return 'query';
    }
    if (route === policy.write && route === 'POST /v1/elan/remote' && policy.mutation === 'remember')
      return 'remember';
    debug.log('nexus.tailnet-auth', 'denied', { reason: 'spot-route', method: req.method });
  } catch {
    debug.log('nexus.tailnet-auth', 'denied', { reason: 'spot-identity-or-policy' });
  }
  return 'deny';
}
