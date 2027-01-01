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
import { opsNumber } from '../ops-values/reader.js';
import { spawnTailnetStatus } from '../tailnet-status.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { parse } from 'yaml';
import { spotTailnetTag } from './spot-tailnet.js';

export const factsSlaMin = (root: string) => opsNumber('host-availability.yaml#availability.facts_no_write_min', root);
export const hqNetworkStatePath = (root = effectiveInstanceRoot()): string =>
  join(root, 'loop-agents', 'guardian', 'hq-network.json');

/** Read once per route so an observed outage does not multiply SSH timeouts across the pool. */
export function hqNetworkDegraded(root?: string): boolean {
  try {
    const state = JSON.parse(readFileSync(hqNetworkStatePath(root), 'utf8')) as { since?: string };
    return typeof state.since === 'string' && Number.isFinite(Date.parse(state.since));
  } catch { return false; }
}

export interface NetworkAvailabilityPolicy {
  readonly commonFailureFraction: number;
  readonly maxDegradedMin: number;
  readonly hqProbeUrl: string;
}

export interface AvailabilityPolicy {
  readonly tuiCpu?: { topN: number; threshold: number; windowMs: number };
  readonly freshness?: { maxAgeMin: number; staleShare: number; noWriteMin: number; timeoutMs: number };
  /** Minutes a last-known-good world-ledger snapshot may be reused when the ledger is unreadable. */
  readonly ledgerFallbackMaxAgeMin?: number;
  readonly network?: NetworkAvailabilityPolicy;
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
  const clamp = (key: string, min: number, max: number) => {
    const value = a?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid availability.${key}`);
    return Math.min(max, Math.max(min, value));
  };
  let tuiCpu: AvailabilityPolicy['tuiCpu'];
  if (a?.tui_cpu_top_n !== undefined) {
    try {
      tuiCpu = { topN: Math.floor(clamp('tui_cpu_top_n', 1, 100)), threshold: clamp('idle_hand_cpu_percent', 1, 100),
        windowMs: clamp('idle_hand_window_min', 1, 1440) * 60_000 };
    } catch { /* keep network and availability policy usable */ }
  }
  const base: AvailabilityPolicy = { ...(tuiCpu ? { tuiCpu } : {}), unreachableAfterMin: num('unreachable_after_min'), tailnetStatusTtlSec: num('tailnet_status_ttl_sec') };
  let freshness: AvailabilityPolicy['freshness'];
  if (a?.facts_max_age_min !== undefined) {
    try {
      freshness = {
        maxAgeMin: clamp('facts_max_age_min', 1, 1440), staleShare: clamp('facts_stale_share', 0, 1),
        noWriteMin: clamp('facts_no_write_min', 1, 1440), timeoutMs: clamp('facts_probe_timeout_s', 1, 60) * 1000,
      };
    } catch { /* a malformed freshness setting must not disable the network hold */ }
  }
  let ledgerFallbackMaxAgeMin: number | undefined;
  if (a?.ledger_fallback_max_age_min !== undefined) {
    const n = a.ledger_fallback_max_age_min;
    if (typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1440) ledgerFallbackMaxAgeMin = n;
  }
  if (a?.common_failure_fraction === undefined && a?.max_degraded_min === undefined && a?.hq_probe_url === undefined) {
    return { ...base, ...(freshness ? { freshness } : {}), ...(ledgerFallbackMaxAgeMin !== undefined ? { ledgerFallbackMaxAgeMin } : {}) };
  }
  const commonFailureFraction = num('common_failure_fraction');
  const hqProbeUrl = a?.hq_probe_url;
  if (commonFailureFraction <= 0.5 || commonFailureFraction > 1 || typeof hqProbeUrl !== 'string' || new URL(hqProbeUrl).protocol !== 'https:') {
    throw new Error('host-availability policy: invalid HQ network probe configuration');
  }
  return { ...base, ...(freshness ? { freshness } : {}), ...(ledgerFallbackMaxAgeMin !== undefined ? { ledgerFallbackMaxAgeMin } : {}), network: { commonFailureFraction, maxDegradedMin: num('max_degraded_min'), hqProbeUrl } };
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

export interface TailnetPeer {
  readonly hostName: string; readonly dnsName: string; readonly ips: readonly string[]; readonly online: boolean;
  readonly ephemeral?: boolean;
  readonly tags?: readonly string[];
  /** GUARDIAN-HOST-HEAL: the peer's direct private (LAN) endpoint IP when tailscale reaches it directly (`CurAddr` 10/8 · 172.16/12 ·
   *  192.168/16) — the guardian's second path when tailnet TCP is blocked but the machine is up. null = relayed / public / none. */
  readonly directLanIp?: string | null;
}

const PRIVATE_V4 = /^(10\.\d+|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/u;
/** Pure: `CurAddr` («192.168.0.27:41641» · «[fd..]:41641» · «») → its private IPv4, else null. */
export function directLanIpOf(curAddr: unknown): string | null {
  if (typeof curAddr !== 'string' || !curAddr) return null;
  const ip = curAddr.replace(/:\d+$/u, '');
  return PRIVATE_V4.test(ip) ? ip : null;
}

/** Pure: `tailscale status --json` → peers (Self excluded — this machine is probed locally). Malformed → []. */
export function parseTailnetPeers(json: string): TailnetPeer[] {
  try { return peersOf(JSON.parse(json)); } catch { return []; }
}

function peersOf(doc: { Peer?: Record<string, { HostName?: unknown; DNSName?: unknown; TailscaleIPs?: unknown; Online?: unknown; CurAddr?: unknown; Ephemeral?: unknown; Tags?: unknown }> }): TailnetPeer[] {
  return Object.values(doc.Peer ?? {}).map(p => ({
    hostName: typeof p.HostName === 'string' ? p.HostName : '',
    dnsName: typeof p.DNSName === 'string' ? p.DNSName.replace(/\.$/u, '') : '',
    ips: Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs.filter((x): x is string => typeof x === 'string') : [],
    online: p.Online === true,
    ephemeral: p.Ephemeral === true,
    tags: Array.isArray(p.Tags) ? p.Tags.filter((t): t is string => typeof t === 'string') : [],
    directLanIp: directLanIpOf(p.CurAddr),
  }));
}

/** Pure: the tailnet presence of an ssh target. `target` = the alias's resolved HostName (`ssh -G`), matched by tailnet IP,
 *  full MagicDNS name or its first label, then the alias itself by first label. No match → unknown (the ssh probe decides). */
export function tailnetPresence(alias: string, target: string | null, peers: readonly TailnetPeer[]): 'online' | 'offline' | 'unknown' {
  const hit = tailnetPeerOf(alias, target, peers);
  return hit ? (hit.online ? 'online' : 'offline') : 'unknown';
}

/** Pure: the tailnet peer an ssh target names (same match as tailnetPresence) · null = none. */
export function tailnetPeerOf(alias: string, target: string | null, peers: readonly TailnetPeer[]): TailnetPeer | null {
  const keys = [target, alias].filter((k): k is string => !!k).map(k => k.toLowerCase());
  for (const key of keys) {
    const hit = peers.find(p => p.ips.includes(key) || p.dnsName.toLowerCase() === key || p.dnsName.split('.')[0]!.toLowerCase() === key);
    if (hit) return hit;
  }
  return null;
}

export interface ProbeError { probe: string; reason: string; bytes: number }

export function interpretTailnetStatus(result: { status: number | null; stdout: string | null; error?: Error; bytes?: number }): {
  peers: TailnetPeer[]; probeError: ProbeError | null;
} {
  const bytes = result.bytes ?? Buffer.byteLength(result.stdout ?? '');
  const failed = (reason: string) => ({ peers: [], probeError: { probe: 'tailnet-status', reason, bytes } });
  if (result.error || result.status !== 0) {
    return failed((result.error as NodeJS.ErrnoException | undefined)?.code ?? `exit ${result.status ?? 'unknown'}`);
  }
  try {
    const status = JSON.parse(result.stdout ?? '');
    if (typeof status?.BackendState !== 'string' || !status.BackendState ||
        (status.Peer != null && (typeof status.Peer !== 'object' || Array.isArray(status.Peer)))) return failed('invalid status');
    // Backend state is local metadata. HTTPS and host probes measure reachability.
    return { peers: status.BackendState === 'Running' ? peersOf(status) : [], probeError: null };
  } catch { return failed('invalid JSON'); }
}

// Keep transient peers visible for SSH and host health, but outside the common failure fraction.
export function readTailnetStatus(
  previous: ReadonlySet<string> | undefined,
  result: Parameters<typeof interpretTailnetStatus>[0] = spawnTailnetStatus({ timeout: 5_000 }),
) {
  const status = interpretTailnetStatus(result);
  // Keep only exclusions across read errors. Presence still falls back to SSH.
  if (status.probeError && previous) return { ...status, transient: previous };
  const tag = spotTailnetTag();
  // Ephemeral peers disappear from successful status reads too; retain trusted identities
  // until a current non-transient peer explicitly reuses one.
  const transient = new Set(previous);
  for (const peer of status.peers) {
    const isTransient = peer.ephemeral || !!(tag && peer.tags?.includes(tag));
    for (const name of [peer.hostName, peer.dnsName, peer.dnsName.split('.')[0], ...peer.ips]) {
      if (name) {
        if (isTransient) transient.add(name.toLowerCase());
        else transient.delete(name.toLowerCase());
      }
    }
  }
  return { ...status, transient };
}

let peersMemo: ({ at: number } & ReturnType<typeof readTailnetStatus>) | null = null;
function tailnetStatus(policy: AvailabilityPolicy, nowMs: number) {
  if (!peersMemo || nowMs - peersMemo.at >= policy.tailnetStatusTtlSec * 1000) {
    const result = spawnTailnetStatus({ timeout: 5_000 });
    const path = join(effectiveInstanceRoot(), 'loop-agents', 'guardian', 'tailnet-transient.json');
    try {
      mkdirSync(dirname(path), { recursive: true });
      const status = withFileLockSync(`${path}.lock`, () => {
        let previous = peersMemo?.transient;
        try {
          const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
          if (Array.isArray(data)) previous = new Set(data.filter((v): v is string => typeof v === 'string'));
        } catch { /* first observation */ }
        const next = readTailnetStatus(previous, result);
        if (!next.probeError) {
          const tmp = `${path}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify([...next.transient]), { mode: 0o600 });
          renameSync(tmp, path);
        }
        return next;
      });
      peersMemo = { at: nowMs, ...status };
    } catch {
      // A read-only state directory must not stop host probing.
      peersMemo = { at: nowMs, ...readTailnetStatus(peersMemo?.transient, result) };
    }
  }
  return peersMemo;
}

export function liveTailnetProbeError(): ProbeError | null {
  return tailnetStatus(liveAvailabilityPolicy(), Date.now()).probeError;
}
export function liveTransientPeer(host: string): boolean {
  const { transient } = tailnetStatus(liveAvailabilityPolicy(), Date.now());
  return transient.has(host.toLowerCase()) || transient.has(targetMemo.get(host)?.toLowerCase() ?? '');
}
const targetMemo = new Map<string, string | null>();

/** Live: is this ssh alias offline on the tailnet? One `tailscale status` per TTL, one `ssh -G` per alias. Never throws;
 *  no tailscale / no match → 'unknown'. */
// Budgeted lease retries must not launch a second status or ssh -G subprocess.
export function cachedTailnetPresence(alias: string): 'online' | 'offline' | 'unknown' {
  if (!peersMemo || Date.now() - peersMemo.at >= liveAvailabilityPolicy().tailnetStatusTtlSec * 1000) return 'unknown';
  return tailnetPresence(alias, targetMemo.get(alias) ?? null, peersMemo.peers);
}

export function liveTailnetPresence(alias: string, policy: AvailabilityPolicy = liveAvailabilityPolicy(), nowMs = Date.now()): 'online' | 'offline' | 'unknown' {
  try {
    const status = tailnetStatus(policy, nowMs);
    if (!targetMemo.has(alias)) {
      const g = spawnSync('ssh', ['-G', alias], { encoding: 'utf8', timeout: 5_000 });
      const line = (g.stdout ?? '').split('\n').find(l => l.startsWith('hostname '));
      targetMemo.set(alias, line ? line.slice('hostname '.length).trim() : null);
    }
    return tailnetPresence(alias, targetMemo.get(alias) ?? null, status.peers);
  } catch { return 'unknown'; }
}

/** Live: the direct LAN IP tailscale currently reaches this ssh alias on (GUARDIAN-HOST-HEAL second path) · null = none. Never throws. */
export function liveTailnetDirectLanIp(alias: string, policy: AvailabilityPolicy = liveAvailabilityPolicy(), nowMs = Date.now()): string | null {
  try {
    liveTailnetPresence(alias, policy, nowMs); // fills the ssh -G memo
    return tailnetPeerOf(alias, targetMemo.get(alias) ?? null, tailnetStatus(policy, nowMs).peers)?.directLanIp ?? null;
  } catch { return null; }
}

/** Tests: drop the tailnet / ssh -G memo. */
export function resetTailnetMemo(): void { peersMemo = null; targetMemo.clear(); }

// ── RESERVED-HOST (M4 R1): reservation rows — the one reader of host-availability.yaml `reservations` ──
export interface HostReservation { readonly host: string; readonly reason: string; readonly device: string | null; readonly startsAt: number; readonly expiresAt: number | null }

/** Pure: the reservation rows of the policy text (a malformed row is skipped, never guessed). */
export function parseReservations(text: string): HostReservation[] {
  const doc = parse(text) as { reservations?: unknown } | null;
  const rows = Array.isArray(doc?.reservations) ? doc!.reservations as unknown[] : [];
  const out: HostReservation[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const startsAt = typeof o.starts_at === 'string' ? Date.parse(o.starts_at) : NaN;
    const expiresAt = o.expires_at === null || o.expires_at === undefined ? null : typeof o.expires_at === 'string' ? Date.parse(o.expires_at) : NaN;
    if (typeof o.host !== 'string' || !o.host.trim() || typeof o.reason !== 'string' || !Number.isFinite(startsAt) || (expiresAt !== null && !Number.isFinite(expiresAt))) continue;
    out.push({ host: o.host.trim().toLowerCase(), reason: o.reason, device: typeof o.device === 'string' ? o.device : null, startsAt, expiresAt });
  }
  return out;
}

/** Active at `now`: start inclusive · expiry exclusive. */
export function activeReservations(rows: readonly HostReservation[], now: Date): HostReservation[] {
  const t = now.getTime();
  return rows.filter(r => r.startsAt <= t && (r.expiresAt === null || t < r.expiresAt));
}

/** Live read (never throws): the reservation rows of the policy file · absent/invalid file = none. */
export function liveReservations(path = hostAvailabilityPolicyPath()): HostReservation[] {
  try { return parseReservations(readFileSync(path, 'utf8')); } catch { return []; }
}
