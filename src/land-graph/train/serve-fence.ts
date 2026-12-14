import { hqLocalHostName, readHqLease } from '../../hq/hq.js';

export interface DepartureLease {
  run: boolean;
  reason: string;
  holder?: string;
  generation?: number;
}

/** A departure requires a fresh arbiter read. The heartbeat cache and quorum fallback cannot permit boarding. */
export function trainDepartureLease(
  read: () => ReturnType<typeof readHqLease> = readHqLease,
  localHost: () => string = hqLocalHostName,
): DepartureLease {
  try {
    const { record, expired } = read();
    if (!record || record.renewedAt <= 0) return { run: false, reason: 'no-lease' };
    const { holder, generation } = record;
    if (expired !== false || !Number.isFinite(record.ttlSeconds) || record.ttlSeconds <= 0)
      return { run: false, reason: 'expired-lease', holder, generation };
    if (holder !== localHost()) return { run: false, reason: 'not-holder', holder, generation };
    return { run: true, reason: 'holder', holder, generation };
  } catch {
    return { run: false, reason: 'lease-unavailable' };
  }
}

// The assigned worker watchdog uses the same authoritative decision before spawning its child.
if (import.meta.main) console.log(JSON.stringify(trainDepartureLease()));
