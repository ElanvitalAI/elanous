/** The credential a relay and the member server share for usage reports. It gives no other right. */
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export const RELAY_USAGE_CREDENTIAL = /^eru_[A-Za-z0-9_-]{32,128}$/;

/** A missing, invalid or unsafe file leaves the report door closed. */
export function readRelayUsageCredential(path: string | undefined): string | undefined {
  if (!path || typeof constants.O_NOFOLLOW !== 'number' || typeof constants.O_NONBLOCK !== 'number') return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()) || stat.size > 256) return undefined;
    const token = readFileSync(fd, 'utf8').trim();
    return RELAY_USAGE_CREDENTIAL.test(token) ? token : undefined;
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}
