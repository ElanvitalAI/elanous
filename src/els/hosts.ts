// Registered remote els hosts: <state>/els/hosts.json, edited by a person (no code writes it).
// A base URL must be a tailnet name (.ts.net / .tailnet), a tailnet address (100.64.0.0/10) or loopback; anything on the
// public internet is dropped and named in `rejected`.

import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';
import { isAbsoluteSshPath } from '../platform/ssh-command.js';
import { parseWorkspaceConfig, type WorkspaceConfig } from './workspace-config.js';

export interface FederatedHost {
  readonly name: string;
  /** tailnet origin, e.g. http://msb1.tail1234.ts.net:8790 (for a herdr host: the marker `herdr:`, never fetched) */
  readonly baseUrl: string;
  /** `herdr` = the herdr panes of this machine, answered by `src/els/herdr-host.ts` instead of an HTTP read window. */
  readonly kind?: 'herdr';
  /** Explicit, pinned operator transport for remote update-all. Read-only federation does not need this. */
  readonly update?: { readonly sshTarget: string; readonly knownHostsFile: string; readonly catchUpSeat: 'OP' | 'TC' | 'MK' | 'UX'; readonly bin?: string;
    readonly home?: string; readonly stateRoot?: string; readonly cwd?: string };
  /** Person-pinned SSH transport for the view-only attach bridge. */
  readonly attach?: { readonly sshTarget: string; readonly knownHostsFile: string };
  /** How remote tabs (new · close · attach) reach this host. Absent = `ssh` (direct tailnet reach). See HostRouteKind. */
  readonly route?: HostRouteKind;
}

/**
 * The remote-tab transport seam (ELS-REMOTE-TAB stage 1). `ssh` = direct tailnet reach: the host's tailnet window
 * (`els serve --http`) for ls · read · new · close and the pinned SSH bridge (or the window) for attach. `relay`
 * (ELS-REMOTE-TAB-RELAY) and `vm` (ELS-REMOTE-TAB-CLOUD-VM) are reserved names: a host can declare them, and the
 * federation answers «not available in this build» until a route of that kind is plugged in.
 */
export type HostRouteKind = 'ssh' | 'relay' | 'vm';
export const HOST_ROUTE_KINDS: readonly HostRouteKind[] = ['ssh', 'relay', 'vm'];

function attachTransport(raw: unknown, baseUrl: string, platform: NodeJS.Platform = process.platform): FederatedHost['attach'] | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'attach transport is not an object';
  const row = raw as Record<string, unknown>;
  const target = row.sshTarget;
  const known = row.knownHostsFile;
  if (typeof target !== 'string' || !/^[a-z_][a-z0-9_-]*@[A-Za-z0-9._-]+$/i.test(target)) return 'attach sshTarget must be user@host';
  if (target.slice(target.indexOf('@') + 1).toLowerCase() !== new URL(baseUrl).hostname.toLowerCase()) return 'attach SSH HostName differs from registered URL host';
  if (typeof known !== 'string' || !isAbsoluteSshPath(known, platform) || /[\s%\0]/.test(known)) return 'attach knownHostsFile must be one absolute literal file';
  return { sshTarget: target, knownHostsFile: known };
}

export interface HostRegistry {
  /** Active federation declarations without an ELS role or endpoint. Never contacted. */
  readonly noElsUrlHosts?: readonly string[];
  readonly hosts: readonly FederatedHost[];
  /** Entries left out, each with why (public URL, bad name, duplicate). */
  readonly rejected: readonly string[];
  /** Set when hosts.json exists but cannot be read or parsed: the registry is then empty. */
  readonly problem?: string;
}

export function elsHostsPath(stateRoot: string): string {
  return join(stateRoot, 'els', 'hosts.json');
}

const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** Is `hostname` loopback or inside the tailnet (CGNAT 100.64.0.0/10, tailnet DNS names)? */
export function isTailnetOrLoopback(hostname: string): boolean {
  const name = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (name === 'localhost' || name === '127.0.0.1' || name === '::1') return true;
  if (name.endsWith('.ts.net') || name.endsWith('.tailnet')) return true;
  const octets = name.split('.').map(Number);
  // 출처: Tailscale assigns IPv4 addresses from the CGNAT range 100.64.0.0/10 (second octet 64–127).
  return octets.length === 4 && octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    && octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
}

function tailnetOrigin(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return isTailnetOrLoopback(url.hostname) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function updateTransport(raw: unknown, baseUrl: string): FederatedHost['update'] | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'update transport is not an object';
  const row = raw as Record<string, unknown>;
  const target = row.sshTarget;
  const known = row.knownHostsFile;
  if (!['OP', 'TC', 'MK', 'UX'].includes(String(row.catchUpSeat))) return 'update catchUpSeat must be OP, TC, MK or UX';
  if (typeof target !== 'string' || !/^[a-z_][a-z0-9_-]*@[A-Za-z0-9._-]+$/i.test(target)) return 'update sshTarget must be user@host';
  const targetHost = target.slice(target.indexOf('@') + 1).toLowerCase();
  if (targetHost !== new URL(baseUrl).hostname.toLowerCase()) return 'update SSH HostName differs from registered URL host';
  if (typeof known !== 'string' || !known.startsWith('/')) return 'update knownHostsFile must be absolute';
  if (/[\s%\0]/.test(known)) return 'update knownHostsFile must be one single literal file';
  for (const key of ['bin', 'home', 'stateRoot', 'cwd']) if (row[key] !== undefined
    && (typeof row[key] !== 'string' || !(row[key] as string).startsWith('/') || /[\r\n\0]/.test(row[key] as string)))
    return `update ${key} must be absolute`;
  return { sshTarget: target, knownHostsFile: known, catchUpSeat: row.catchUpSeat as 'OP' | 'TC' | 'MK' | 'UX',
    ...(typeof row.bin === 'string' ? { bin: row.bin } : {}),
    ...(typeof row.home === 'string' ? { home: row.home } : {}),
    ...(typeof row.stateRoot === 'string' ? { stateRoot: row.stateRoot } : {}),
    ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}) };
}

export function loadHostRegistry(path: string, platform: NodeJS.Platform = process.platform): HostRegistry {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hosts: [], rejected: [] };
    return { hosts: [], rejected: [], problem: `els hosts: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (error) {
    return { hosts: [], rejected: [], problem: `els hosts: ${path} is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const rows = raw && typeof raw === 'object' && Array.isArray((raw as { hosts?: unknown }).hosts) ? (raw as { hosts: unknown[] }).hosts : undefined;
  if (!rows) return { hosts: [], rejected: [], problem: `els hosts: ${path} has no hosts array` };
  const hosts: FederatedHost[] = [];
  const rejected: string[] = [];
  rows.forEach((row, index) => {
    const entry = row && typeof row === 'object' ? row as { name?: unknown; baseUrl?: unknown } : {};
    const name = typeof entry.name === 'string' ? entry.name : '';
    const baseUrl = typeof entry.baseUrl === 'string' ? tailnetOrigin(entry.baseUrl) : undefined;
    if (!HOST_NAME.test(name)) rejected.push(`hosts[${index}]: bad name`);
    else if (!baseUrl) rejected.push(`${name}: baseUrl is not a tailnet or loopback http(s) URL`);
    else if (hosts.some((host) => host.name === name)) rejected.push(`${name}: duplicate name`);
    else {
      const update = (row as { update?: unknown }).update === undefined ? undefined : updateTransport((row as { update?: unknown }).update, baseUrl);
      const attach = (row as { attach?: unknown }).attach === undefined ? undefined : attachTransport((row as { attach?: unknown }).attach, baseUrl, platform);
      const route = (row as { route?: unknown }).route;
      if (typeof update === 'string') rejected.push(`${name}: ${update}`);
      else if (typeof attach === 'string') rejected.push(`${name}: ${attach}`);
      else if (route !== undefined && !HOST_ROUTE_KINDS.includes(route as HostRouteKind)) rejected.push(`${name}: route must be ssh, relay or vm`);
      else hosts.push({ name, baseUrl, ...(update ? { update } : {}), ...(attach ? { attach } : {}),
        ...(route !== undefined && route !== 'ssh' ? { route: route as HostRouteKind } : {}) });
    }
  });
  return { hosts, rejected };
}

/** Bind the effect to the registry snapshot used for the pane listing; a changed entry revokes this run. */
export function registeredHostAtExecution(path: string, listed: HostRegistry, name: string): FederatedHost {
  const current = loadHostRegistry(path);
  if (listed.problem || listed.rejected.length || current.problem || current.rejected.length
    || JSON.stringify(current.hosts) !== JSON.stringify(listed.hosts))
    throw new Error('els host registry changed after listing');
  const host = listed.hosts.find(row => row.name === name);
  if (!host) throw new Error('registered host missing from listing snapshot');
  return host;
}

/**
 * GET `path` on a registered host, read-only. The host name must resolve to a loopback or tailnet address (a tailnet
 * DNS name that resolves elsewhere is refused), and redirects are refused (a host must not send the request on).
 * Residual: the name is resolved again by the connection itself; a DNS answer that changes between the two is not
 * caught here (the tailnet's MagicDNS is the resolver the hosts use).
 */
export async function fetchHostJson(host: FederatedHost, path: string, timeoutMs: number, post?: unknown): Promise<{ status: number; body: unknown }> {
  const deadline = Date.now() + timeoutMs;
  const url = new URL(path, host.baseUrl);
  const name = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(name)) {
    addresses = [name];
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const resolved = await Promise.race([
        lookup(name, { all: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${name} dns lookup timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      addresses = resolved.map((entry) => entry.address);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  const outside = addresses.find((address) => !isTailnetOrLoopback(address));
  if (outside !== undefined || addresses[0] === undefined) throw new Error(`${name} resolves to ${outside ?? 'nothing'}, not a tailnet or loopback address`);
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) throw new Error(`${name} timed out after ${timeoutMs}ms`);
  const response = await fetch(url, post === undefined
    ? { signal: AbortSignal.timeout(remainingMs), redirect: 'manual' }
    : { method: 'POST', body: JSON.stringify(post), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(remainingMs), redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) throw new Error(`redirect refused (http ${response.status})`);
  let body: unknown;
  try { body = await response.json(); } catch { body = undefined; }
  return { status: response.status, body };
}

export interface DeriveHostsOptions {
  /** Tailnet MagicDNS domain suffix (e.g. `tail1234.ts.net`) used to construct peer baseUrl from `hosts.<name>.ssh`. */
  readonly tailnetDomain?: string;
  /** Default HTTP port for peer els windows (default 8790). */
  readonly httpPort?: number;
  /** Optional existing registry entries whose attach/update/route/baseUrl metadata are preserved for matching peers. */
  readonly existing?: HostRegistry;
}

/**
 * HQ-HOST-AGNOSTIC-CONFIG (0.4.3 P1): derive peer els `HostRegistry` directly from `federation.yaml`
 * with zero manual `hosts.json` merging. Excludes `selfHost` (and matching ssh alias) so any host
 * running the same command treats its own tabs as local and every other declared host as a federated peer.
 */
export function deriveHostsFromFederation(
  config: WorkspaceConfig,
  selfHost: string,
  opts: DeriveHostsOptions = {},
): HostRegistry {
  const selfLower = selfHost.trim().toLowerCase();
  const port = opts.httpPort ?? 8790; // 출처: src/els/hosts.ts (standard els tailnet http window port)
  const domain = opts.tailnetDomain?.trim().replace(/^\.+|\.+$/g, '') || '';
  const existingByName = new Map((opts.existing?.hosts ?? []).map((h) => [h.name.toLowerCase(), h]));
  const hosts: FederatedHost[] = [];
  const rejected: string[] = [...(opts.existing?.rejected ?? [])];

  for (const [name, entry] of Object.entries(config.hosts)) {
    const nameLower = name.toLowerCase();
    const sshLower = entry.ssh.toLowerCase();
    if (selfLower && (nameLower === selfLower || sshLower === selfLower)) continue;
    const prev = existingByName.get(nameLower);
    if (prev) {
      hosts.push(prev);
      continue;
    }
    const candidateHost = isTailnetOrLoopback(entry.ssh)
      ? entry.ssh
      : domain ? `${entry.ssh}.${domain}` : '';
    const candidateUrl = candidateHost ? tailnetOrigin(`http://${candidateHost}:${port}`) : undefined;
    if (!HOST_NAME.test(name)) {
      rejected.push(`${name}: bad name`);
    } else if (!candidateUrl) {
      rejected.push(`${name}: cannot derive tailnet baseUrl (provide tailnetDomain or existing hosts.json entry)`);
    } else {
      hosts.push({ name, baseUrl: candidateUrl });
    }
  }

  return { hosts, rejected };
}

/** Load `<stateRoot>/els/hosts.json` and automatically fill peer hosts declared in `<stateRoot>/federation.yaml`. */
export function loadHostRegistryWithFederation(
  stateRoot: string,
  opts: DeriveHostsOptions & { readonly federationPath?: string; readonly selfHost: string } ,
): HostRegistry {
  const existing = loadHostRegistry(elsHostsPath(stateRoot));
  const fedPath = opts.federationPath ?? join(stateRoot, 'federation.yaml');
  if (!existsSync(fedPath)) return existing;
  try {
    const parsed = parseWorkspaceConfig(readFileSync(fedPath, 'utf8'), fedPath);
    if (!parsed.config) return existing;
    return deriveHostsFromFederation(parsed.config, opts.selfHost, { ...opts, existing });
  } catch {
    return existing;
  }
}

interface DeriveWorldHostsOptions extends DeriveHostsOptions {
  /** Other names this machine goes by (the HQ identity `hq host` — «mshq» — next to the OS hostname): never a peer of itself. */
  readonly selfAliases?: readonly string[];
  readonly stateRoot: string;
  readonly selfHost?: string;
  readonly ledgerPath?: string;
  readonly policyFile?: string;
  readonly federationPath?: string;
  readonly hostsPath?: string;
  readonly facts?: ResourceFacts;
  readonly syncFile?: boolean;
}

export function readWorldFactsForEls(opts: DeriveWorldHostsOptions): ResourceFacts | null {
  if (opts.facts) return opts.facts;
  const ledgerPath = opts.ledgerPath ?? join(opts.stateRoot, 'resource-ledger', 'events.jsonl');
  const policyFile = opts.policyFile ?? join(opts.stateRoot, 'resource-facts', 'policy.json');
  if (!existsSync(ledgerPath) && !existsSync(policyFile)) return null;
  try {
    return resourceFacts({ fresh: true, ledgerPath, policyFile });
  } catch {
    return null;
  }
}

function pickElsBaseUrl(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined;
  for (const key of ['elsBaseUrl', 'elsUrl'] as const) {
    const val = meta[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

type WorldActorRow = { event?: string; actor?: { kind?: string; host?: string; id?: string; meta?: Record<string, unknown> } };

/**
 * DSP-OBSERVE-HOT-PATH — the lines of the world ledger that can carry a host actor: only a line naming `"world-actor"` can (the
 * event field is that literal). Same lines, same order as a split — without a string per row of the 447k-row file.
 */
export function worldActorLines(text: string): string[] {
  const out: string[] = [];
  const needle = '"world-actor"';
  let at = text.indexOf(needle);
  while (at >= 0) {
    const start = text.lastIndexOf('\n', at) + 1;
    const nl = text.indexOf('\n', at);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(start, end);
    if (line.trim()) out.push(line);
    at = nl < 0 ? -1 : text.indexOf(needle, end);
  }
  return out;
}

const elsHostOf = (row: WorldActorRow): string => (row.actor?.host ?? row.actor?.id?.replace(/^(host|vm):/u, '') ?? '').trim().toLowerCase();

/** Every host's load, disk and lease rows are world-actor rows too (180,000 of them on HQ, 131 MB): a process that lists terminals
 *  kept them all for a few addresses. Only the last row that gives a host an address is held. */
const LAST_ADDRESS: import('../resource-ledger/kind-reader.js').KeepLast = {
  name: 'els-address',
  key: (event) => {
    const row = event as unknown as WorldActorRow;
    if (row.actor?.kind !== 'host' && row.actor?.kind !== 'vm') return null;
    try { return pickElsBaseUrl(row.actor.meta) ? elsHostOf(row) || null : null; } catch { return null; } // a malformed row gives no address
  },
};

/**
 * DSP-OBSERVE-HOT-PATH (12-15 06:5x · DSP observe 252.6 s of a 300 s tick): every federation build re-derives the host registry,
 * and this read split ⊕ JSON-parsed the whole 150 MB world ledger each time (≈1.5 s CPU a call at HQ load 60 · the stuck-hands
 * read built a federation per hand pane). The world-actor rows now come from the kind reader (readResourceLedgerKinds · only appended
 * bytes are read · the other rows are never held) and only the last row with an address per host stays. A ledger the strict reader refuses (a malformed row) falls back to the tolerant
 * scan of the world-actor lines — the old answer, partial lines skipped.
 */
function worldActorRows(ledgerPath: string): readonly WorldActorRow[] {
  try {
    const { readResourceLedgerKinds } = require('../resource-ledger/kind-reader.js') as typeof import('../resource-ledger/kind-reader.js');
    return readResourceLedgerKinds(['world-actor'], ledgerPath, LAST_ADDRESS) as unknown as readonly WorldActorRow[];
  } catch {
    const rows: WorldActorRow[] = [];
    try {
      for (const line of worldActorLines(readFileSync(ledgerPath, 'utf8'))) {
        try { rows.push(JSON.parse(line) as WorldActorRow); } catch { /* ignore partial line */ }
      }
    } catch { /* ignore unreadable ledger */ }
    return rows;
  }
}

function readWorldElsBaseUrls(opts: DeriveWorldHostsOptions): Map<string, string> {
  const urls = new Map<string, string>();
  const policyFile = opts.policyFile ?? join(opts.stateRoot, 'resource-facts', 'policy.json');
  if (existsSync(policyFile)) {
    try {
      const parsed = JSON.parse(readFileSync(policyFile, 'utf8')) as { hosts?: Record<string, Record<string, unknown>> };
      for (const [name, entry] of Object.entries(parsed.hosts ?? {})) {
        const u = pickElsBaseUrl(entry);
        if (u) urls.set(name.toLowerCase(), u);
      }
    } catch { /* ignore malformed policy */ }
  }
  const ledgerPath = opts.ledgerPath ?? join(opts.stateRoot, 'resource-ledger', 'events.jsonl');
  if (existsSync(ledgerPath)) {
    for (const row of worldActorRows(ledgerPath)) {
      try {
        if (row.event !== 'world-actor' || (row.actor?.kind !== 'host' && row.actor?.kind !== 'vm')) continue;
        const host = elsHostOf(row);
        const u = pickElsBaseUrl(row.actor.meta);
        if (host && u) urls.set(host, u);
      } catch { /* ignore a malformed row */ }
    }
  }
  return urls;
}

/**
 * ELS-HOSTS-FROM-WORLD-LEDGER: derive the active `els` host registry from the world host ledger
 * (`resource-ledger/events.jsonl` ⊕ `resource-facts/policy.json`), `federation.yaml`, and `<stateRoot>/els/hosts.json`.
 * Hosts retired or removed in the world ledger are dropped immediately even if still listed in `hosts.json`.
 */
export function deriveHostsFromWorldLedger(opts: DeriveWorldHostsOptions): HostRegistry {
  const hostsFile = opts.hostsPath ?? elsHostsPath(opts.stateRoot);
  const baseExisting = opts.existing ?? loadHostRegistry(hostsFile);
  const selfLower = (opts.selfHost ?? '').trim().toLowerCase();
  const selfNames = new Set([selfLower, ...(opts.selfAliases ?? []).map((a) => a.trim().toLowerCase())].filter(Boolean));
  const fedPath = opts.federationPath ?? join(opts.stateRoot, 'federation.yaml');
  const fedRegistry = opts.selfHost && existsSync(fedPath)
    ? loadHostRegistryWithFederation(opts.stateRoot, { ...opts, existing: baseExisting, selfHost: opts.selfHost })
    : baseExisting;
  const facts = readWorldFactsForEls(opts);
  // RAIL-RELIABILITY-1210: every OP `els update-all` since 12-09 failed «els-host-registry-invalid» — federation.yaml still declares
  // the HQ itself (as «mshq», while this process knows itself as the OS hostname) and hosts the world no longer has (sold mbp,
  // deleted aws1/gcp3/gcp4), and update-all refuses any rejection. A declaration that cannot be a peer is not a registry error:
  // this machine under any of its names, a host the world ledger does not know, or one it retired / marks down.
  const worldByName = new Map((facts?.hosts ?? []).map((h) => [h.host.toLowerCase(), h]));
  const elsUrls = readWorldElsBaseUrls(opts);
  const retiredNames = new Set((facts?.retiredHosts ?? []).map((h) => h.host.toLowerCase()));
  const seatHosts = new Set<string>();
  try {
    const config = parseWorkspaceConfig(readFileSync(fedPath, 'utf8'), fedPath).config;
    for (const seat of Object.values(config?.seats ?? {})) if (seat.tab !== false) seatHosts.add(seat.host.toLowerCase());
  } catch { /* An unreadable declaration is not evidence of a seat. */ }
  const hasEls = (key: string) => worldByName.get(key)?.tags?.includes('role:els') || elsUrls.has(key) || seatHosts.has(key);
  const noElsUrlHosts = new Set<string>();
  const notAPeer = (name: string): boolean => {
    const key = name.toLowerCase();
    if (selfNames.has(key)) return true;
    if (!facts) return false;
    const w = worldByName.get(key);
    if (!w || retiredNames.has(key) || (w.state !== undefined && w.state !== 'active') || w.registryHealth === 'retired' || w.registryHealth === 'down') return true;
    // ELS-UPDATE-ALL-LEDGER-ROLE(12-11): every rail since 12-11 00:51 ended UPDATE_RC=1 «els-host-registry-invalid» on
    // «aws2: cannot derive tailnet baseUrl» — aws2 is a live world host (gate·review·hand · codex mirror) declared in
    // federation.yaml only for ssh, and it runs no els (rail els-refresh: no-service). The world ledger says who is an els
    // peer: `role:els` or an elsBaseUrl. A host it gives neither is not an els peer, so a missing URL is not an error.
    if (hasEls(key)) return false;
    noElsUrlHosts.add(key);
    return true;
  };
  const baseRegistry: HostRegistry = {
    ...fedRegistry,
    hosts: fedRegistry.hosts.filter((h) => !selfNames.has(h.name.toLowerCase())),
    rejected: fedRegistry.rejected.filter((r) => {
      const name = /^([^:\s]+): cannot derive tailnet baseUrl/u.exec(r)?.[1];
      return !(name && notAPeer(name));
    }),
  };
  const retired = new Set<string>();
  for (const h of facts?.retiredHosts ?? []) retired.add(h.host.toLowerCase());
  for (const h of facts?.hosts ?? []) {
    if ((h.state && h.state !== 'active') || h.registryHealth === 'retired') retired.add(h.host.toLowerCase());
  }

  const hosts: FederatedHost[] = [];
  const seen = new Set<string>();
  const rejected = [...baseRegistry.rejected];
  const pushHost = (host: FederatedHost) => {
    const key = host.name.toLowerCase();
    if (seen.has(key) || retired.has(key) || selfNames.has(key)) return;
    if (facts && worldByName.has(key) && !hasEls(key)) { noElsUrlHosts.add(key); return; }
    seen.add(key);
    hosts.push(host);
  };

  // Ephemeral peers are derived on every read. Never persist a reclaimed tailnet address.
  const transient = new Set<string>();
  for (const host of baseRegistry.hosts) pushHost(host);

  const port = opts.httpPort ?? 8790;
  const domain = opts.tailnetDomain?.trim().replace(/^\.+|\.+$/g, '') || '';
  for (const fact of facts?.hosts ?? []) {
    const key = fact.host.toLowerCase();
    if (retired.has(key) || seen.has(key) || selfNames.has(key)) continue;
    if (!hasEls(key)) { noElsUrlHosts.add(key); continue; }
    const peer = fact.preemptible && fact.roles.includes('hand') && fact.spotProfile?.tailnetIp;
    const rawElsUrl = elsUrls.get(key);
    if (!rawElsUrl && peer && /^[0-9.]+$/.test(peer) && isTailnetOrLoopback(peer) && peer.startsWith('100.')) {
      if (HOST_NAME.test(fact.host)) {
        transient.add(key);
        pushHost({ name: fact.host, baseUrl: `http://${peer}:${port}` });
      }
      continue;
    }
    const candidateUrl = rawElsUrl
      ? tailnetOrigin(rawElsUrl)
      : hasEls(key) && domain
        ? tailnetOrigin(`http://${fact.host}.${domain}:${port}`)
        : undefined;
    if (!candidateUrl) {
      if (rawElsUrl) rejected.push(`${fact.host}: elsBaseUrl is not a tailnet or loopback http(s) URL`);
      continue;
    }
    if (!HOST_NAME.test(fact.host)) {
      rejected.push(`${fact.host}: bad name`);
      continue;
    }
    pushHost({ name: fact.host, baseUrl: candidateUrl });
  }

  const next: HostRegistry = {
    hosts,
    rejected,
    ...(noElsUrlHosts.size ? { noElsUrlHosts: [...noElsUrlHosts] } : {}),
    ...(baseRegistry.problem ? { problem: baseRegistry.problem } : {}),
  };

  if (opts.syncFile && !baseExisting.problem && (existsSync(hostsFile) || (facts !== null && hosts.length > 0))) {
    const persistent = hosts.filter(h => !transient.has(h.name.toLowerCase()));
    if (JSON.stringify(persistent) !== JSON.stringify(baseExisting.hosts)) {
      mkdirSync(dirname(hostsFile), { recursive: true });
      const tmp = `${hostsFile}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ hosts: persistent }, null, 2)}\n`, 'utf8');
      renameSync(tmp, hostsFile);
    }
  }
  return next;
}
