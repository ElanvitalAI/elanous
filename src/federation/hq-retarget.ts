// HQ-STANDBY-MSB1 — pure federation retargeting (`eln federation up --host <target>`)
// and remote-hand HQ address resolution from federation.yaml.
import { parse, stringify } from 'yaml';
import type { SeatConfig, WorkspaceConfig } from '../els/workspace-config.js';

const HOST_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface RetargetFederationOptions {
  /** Authoritative address written into hq.address for remote hands to reconnect to. */
  readonly address?: string;
  /** Previous HQ host name, recorded under hosts when demoted so failback/remote routing can still reach it. */
  readonly previousHost?: string;
  readonly previousHostSsh?: string;
  /** Allow retargeting onto a newly provisioned cloud host not yet listed in config.hosts. */
  readonly allowUndeclaredHost?: boolean;
}

export interface ResolvedHqEndpoint {
  readonly host: string;
  readonly address: string;
  readonly source: 'hq.address' | 'hq.authorityLocation' | 'local';
}

export function isValidFederationHostName(host: string): boolean {
  return HOST_NAME_RE.test(host) && !host.includes('..');
}

/**
 * Retarget a parsed federation declaration so `targetHost` becomes the active HQ host.
 * - Any seat previously declared on `targetHost` runs as `local` on the promoted HQ.
 * - Existing `local` HQ seats stay `local` (so `eln federation up --host <target>` opens them on the new HQ).
 * - Remote hands on other hosts keep their remote host and reconnect via the updated `hq.address`.
 * - Updates `hq.authorityLocation` and `hq.address` cleanly.
 */
export function retargetFederationForHost(
  config: WorkspaceConfig,
  targetHost: string,
  opts: RetargetFederationOptions = {},
): WorkspaceConfig {
  const host = targetHost.trim();
  if (!host || !isValidFederationHostName(host)) {
    throw new Error(`federation retarget: invalid host "${targetHost}"`);
  }
  const declared = host === 'local' || Object.hasOwn(config.hosts, host);
  if (!declared && !opts.allowUndeclaredHost) {
    throw new Error(`federation retarget: host "${host}" is not declared in federation.yaml hosts`);
  }

  const nextHosts: Record<string, { ssh: string }> = { ...config.hosts };
  if (opts.previousHost && opts.previousHost !== 'local' && opts.previousHost !== host && isValidFederationHostName(opts.previousHost)) {
    nextHosts[opts.previousHost] = { ssh: opts.previousHostSsh ?? opts.previousHost };
  }
  if (host !== 'local' && !Object.hasOwn(nextHosts, host)) {
    nextHosts[host] = { ssh: host };
  }

  const nextSeats: Record<string, SeatConfig> = {};
  for (const [id, seat] of Object.entries(config.seats)) {
    if (host !== 'local' && seat.host === host) {
      nextSeats[id] = { ...seat, host: 'local' };
    } else {
      nextSeats[id] = seat;
    }
  }

  const resolvedAddress = (opts.address ?? (host === 'local' ? config.hq?.address ?? 'local' : nextHosts[host]?.ssh ?? host)).trim();
  if (!resolvedAddress || resolvedAddress.includes('\0')) {
    throw new Error('federation retarget: resolved HQ address must be a nonempty string');
  }

  return {
    ...config,
    hosts: nextHosts,
    seats: nextSeats,
    hq: {
      ...(config.hq ?? {}),
      authorityLocation: host,
      address: resolvedAddress,
    },
  };
}

/**
 * Remote hands resolve the active HQ address strictly from `federation.yaml` — never from hardcoded hostnames.
 */
export function resolveHqAddressFromFederation(config: WorkspaceConfig): ResolvedHqEndpoint {
  const address = config.hq?.address?.trim();
  const authority = config.hq?.authorityLocation?.trim();
  if (address) {
    return {
      host: authority || address,
      address,
      source: 'hq.address',
    };
  }
  if (authority) {
    const mapped = config.hosts[authority]?.ssh ?? authority;
    return {
      host: authority,
      address: mapped,
      source: 'hq.authorityLocation',
    };
  }
  return {
    host: 'local',
    address: 'local',
    source: 'local',
  };
}

/**
 * Update the HQ authority and address fields in raw `federation.yaml` text so replicated copies and
 * remote hands observe the promoted or failed-back HQ immediately.
 */
export function updateFederationHqDeclaration(
  yamlText: string,
  update: { readonly authorityLocation: string; readonly address: string; readonly standby?: { readonly warm?: string; readonly cloud?: string } },
): string {
  const doc = parse(yamlText) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('federation declaration must be a YAML mapping');
  }
  if (!isValidFederationHostName(update.authorityLocation)) {
    throw new Error(`invalid authorityLocation "${update.authorityLocation}"`);
  }
  if (!update.address.trim() || update.address.includes('\0')) {
    throw new Error('invalid HQ address');
  }
  const currentHq = doc.hq && typeof doc.hq === 'object' && !Array.isArray(doc.hq)
    ? { ...(doc.hq as Record<string, unknown>) }
    : {};
  currentHq.authorityLocation = update.authorityLocation;
  currentHq.address = update.address.trim();
  if (update.standby) {
    currentHq.standby = {
      ...(update.standby.warm ? { warm: update.standby.warm } : {}),
      ...(update.standby.cloud ? { cloud: update.standby.cloud } : {}),
    };
  }
  const nextHosts = doc.hosts && typeof doc.hosts === 'object' && !Array.isArray(doc.hosts)
    ? { ...(doc.hosts as Record<string, unknown>) }
    : {};
  if (update.authorityLocation !== 'local' && !(update.authorityLocation in nextHosts)) {
    nextHosts[update.authorityLocation] = { ssh: update.authorityLocation };
  }
  const updated: Record<string, unknown> = {
    ...doc,
    ...(Object.keys(nextHosts).length ? { hosts: nextHosts } : {}),
    hq: currentHq,
  };
  return stringify(updated);
}
