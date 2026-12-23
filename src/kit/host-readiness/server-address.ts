// SERVER-KNOWN-BY-ADDRESS (DIRECTOR 12-23 07:19): is this the server we rented? The rental record keeps the network address of each server
// from the moment it joined. When there is one, that address answers. A name does not: an old machine that is switched off can keep the
// name, and a different machine can carry the same name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** host → the address its rental record holds · null = two live records name different addresses, so no machine can match. */
export type ServerAddresses = ReadonlyMap<string, string | null>;

/** `resRoot` holds spot-workers/fleet.json (rented servers, fixed ones too). An unreadable record gives no addresses: the name check stays. */
export function serverAddresses(resRoot: string): ServerAddresses {
  const out = new Map<string, string | null>();
  try {
    const { workers } = JSON.parse(readFileSync(join(resRoot, 'spot-workers', 'fleet.json'), 'utf8')) as { workers: { host: string; tailnetIp?: string | null; endedAt?: string }[] };
    for (const { host, tailnetIp, endedAt } of workers) {
      if (endedAt || !tailnetIp) continue;
      out.set(host, out.has(host) && out.get(host) !== tailnetIp ? null : tailnetIp);
    }
  } catch { out.clear(); }
  return out;
}

export function liveServerAddresses(): ServerAddresses {
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  return serverAddresses(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()));
}

/** The `tailnet_name` line. `own` = the addresses the machine reported for itself; without them a known address is not confirmed. */
export function tailnetIdentity(expected: string | null | undefined, name: string | undefined, own: string | undefined): string {
  if (expected === undefined) return name ?? '';
  return expected !== null && (own ?? '').split(',').includes(expected) ? 'ok' : 'other_address';
}
