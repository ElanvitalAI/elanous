import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { activeReservations, parseReservations, type HostReservation } from '../../../kit/resource-facts/availability.js';

export const hostDeviceProtectPolicyPath = (root = resolve(import.meta.dir, '../../../..')): string =>
  join(root, 'graphs', 'policies', 'host-device-protect.yaml');

/** Read protection rows. `until` is the exclusive end used by the reservation interval. */
export function parseHostProtections(text: string): HostReservation[] {
  return parseReservations(text.replace(/^protections:/m, 'reservations:').replaceAll(/\buntil:/g, 'expires_at:'));
}

export function activeHostProtection(host: string, at: Date, text: string): HostReservation | null {
  const key = host.trim().toLowerCase();
  return activeReservations(parseHostProtections(text), at).find(row => row.host === key) ?? null;
}

export function activeHostProtectionFromPolicy(
  host: string,
  at: Date,
  path = hostDeviceProtectPolicyPath(),
): HostReservation | null {
  return activeHostProtection(host, at, readFileSync(path, 'utf8'));
}
