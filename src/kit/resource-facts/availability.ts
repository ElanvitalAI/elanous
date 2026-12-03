// CLOUD-HQ-FORMAL ② — host availability by probe, not by hand (대표 12-03 14:1x «정책 공백으로 보이네요»).
//
// S: 12-03 the office hosts were off the tailnet for two days. OP marked them `health: reserved` in the policy file by hand
//    and added `ProxyCommand /bin/false` to the HQ's ssh config so probes failed fast; a watcher script undid both on return.
// C: the guardian probe already wrote `unhealthy` on one failed probe (no threshold — one blip drops a host), every pulse
//    paid an 8 s ssh timeout per dark host, and nothing said «this host is gone for now» in a way that came back by itself.
// A: graphs/policies/host-availability.yaml holds the numbers. A host whose probe goes unanswered (tailnet says offline, or
//    the ssh probe fails) keeps its last health until it has been unanswered for `unreachable_after_min`, then it is
//    `unhealthy` (out of every chooser: hostsFor · pickHost · filterRoutable); the first answered probe makes it healthy
//    again. The tailnet presence check answers «offline» without an ssh round trip (replaces the ProxyCommand hack).
//    Faces: observe = `unreachableSince` ⊕ note on the host's world row; judge = this pure step; heal = the next answer.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface AvailabilityPolicy {
  /** Minutes a host may stay unanswered before it is marked unavailable (0 = at once). */
  readonly unreachableAfterMin: number;
  /** Seconds one `tailscale status` read is reused across probes. */
  readonly tailnetStatusTtlSec: number;
}

export const hostAvailabilityPolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'host-availability.yaml');

export function parseAvailabilityPolicy(text: string): AvailabilityPolicy {
  const doc = parse(text) as { availability?: Record<string, unknown> } | null;
  const a = doc?.availability;
  const num = (key: string): number => {
    const v = a?.[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`host-availability policy: invalid availability.${key}`);
    return v;
  };
  return { unreachableAfterMin: num('unreachable_after_min'), tailnetStatusTtlSec: num('tailnet_status_ttl_sec') };
}

/** Unreadable policy → the behaviour before the policy existed: unavailable at once, no tailnet cache. */
export const POLICY_ABSENT: AvailabilityPolicy = { unreachableAfterMin: 0, tailnetStatusTtlSec: 0 }; // not-policy: zero = no grace and no cache (the behaviour before the policy existed)
let memo: { path: string; mtimeMs: number; policy: AvailabilityPolicy } | null = null;

export function liveAvailabilityPolicy(path = hostAvailabilityPolicyPath()): AvailabilityPolicy {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    const policy = parseAvailabilityPolicy(readFileSync(path, 'utf8'));
    memo = { path, mtimeMs, policy };
    return policy;
  } catch { return POLICY_ABSENT; }
}

export type AvailabilityHealth = 'healthy' | 'unhealthy';
export interface AvailabilityPrev { readonly health: 'healthy' | 'unhealthy' | 'reserved'; readonly unreachableSince?: string | null }
export interface AvailabilityStep { readonly health: AvailabilityHealth; readonly unreachableSince: string | null; readonly note: string | null }

/** Pure: one probe outcome against the host's previous row → its availability.
 *  - answered → healthy, the unreachable clock clears;
 *  - unanswered, clock under the threshold → the previous health holds (a blip never drops a host; a host never seen is not vouched for);
 *  - unanswered for ≥ threshold → unhealthy, with when it went dark. */
export function availabilityStep(prev: AvailabilityPrev | null, answered: boolean, why: string | null, now: Date, policy: AvailabilityPolicy): AvailabilityStep {
  if (answered) return { health: 'healthy', unreachableSince: null, note: null };
  const since = prev?.unreachableSince && Number.isFinite(Date.parse(prev.unreachableSince)) ? prev.unreachableSince : now.toISOString();
  const darkMin = (now.getTime() - Date.parse(since)) / 60_000;
  const reason = (why ?? 'unreachable').slice(0, 80);
  if (darkMin >= policy.unreachableAfterMin) {
    return { health: 'unhealthy', unreachableSince: since, note: `unavailable: unanswered since ${since} (≥ ${policy.unreachableAfterMin} min · ${reason})` };
  }
  const held: AvailabilityHealth = prev?.health === 'healthy' ? 'healthy' : 'unhealthy';
  return { health: held, unreachableSince: since, note: `unanswered since ${since} (< ${policy.unreachableAfterMin} min · ${reason})` };
}

// ── tailnet presence ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface TailnetPeer { readonly hostName: string; readonly dnsName: string; readonly ips: readonly string[]; readonly online: boolean }

/** Pure: `tailscale status --json` → peers (Self excluded — this machine is probed locally). Malformed → []. */
export function parseTailnetPeers(json: string): TailnetPeer[] {
  try {
    const doc = JSON.parse(json) as { Peer?: Record<string, { HostName?: unknown; DNSName?: unknown; TailscaleIPs?: unknown; Online?: unknown }> };
    return Object.values(doc.Peer ?? {}).map(p => ({
      hostName: typeof p.HostName === 'string' ? p.HostName : '',
      dnsName: typeof p.DNSName === 'string' ? p.DNSName.replace(/\.$/u, '') : '',
      ips: Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs.filter((x): x is string => typeof x === 'string') : [],
      online: p.Online === true,
    }));
  } catch { return []; }
}

/** Pure: the tailnet presence of an ssh target. `target` = the alias's resolved HostName (`ssh -G`), matched by tailnet IP,
 *  full MagicDNS name or its first label, then the alias itself by first label. No match → unknown (the ssh probe decides). */
export function tailnetPresence(alias: string, target: string | null, peers: readonly TailnetPeer[]): 'online' | 'offline' | 'unknown' {
  const keys = [target, alias].filter((k): k is string => !!k).map(k => k.toLowerCase());
  for (const key of keys) {
    const hit = peers.find(p => p.ips.includes(key) || p.dnsName.toLowerCase() === key || p.dnsName.split('.')[0]!.toLowerCase() === key);
    if (hit) return hit.online ? 'online' : 'offline';
  }
  return 'unknown';
}

let peersMemo: { at: number; peers: TailnetPeer[] } | null = null;
const targetMemo = new Map<string, string | null>();

/** Live: is this ssh alias offline on the tailnet? One `tailscale status` per TTL, one `ssh -G` per alias. Never throws;
 *  no tailscale / no match → 'unknown'. */
export function liveTailnetPresence(alias: string, policy: AvailabilityPolicy = liveAvailabilityPolicy(), nowMs = Date.now()): 'online' | 'offline' | 'unknown' {
  try {
    if (!peersMemo || nowMs - peersMemo.at >= policy.tailnetStatusTtlSec * 1000) {
      const r = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5_000 });
      peersMemo = { at: nowMs, peers: r.status === 0 ? parseTailnetPeers(r.stdout ?? '') : [] };
    }
    if (!targetMemo.has(alias)) {
      const g = spawnSync('ssh', ['-G', alias], { encoding: 'utf8', timeout: 5_000 });
      const line = (g.stdout ?? '').split('\n').find(l => l.startsWith('hostname '));
      targetMemo.set(alias, line ? line.slice('hostname '.length).trim() : null);
    }
    return tailnetPresence(alias, targetMemo.get(alias) ?? null, peersMemo.peers);
  } catch { return 'unknown'; }
}

/** Tests: drop the tailnet / ssh -G memo. */
export function resetTailnetMemo(): void { peersMemo = null; targetMemo.clear(); }
