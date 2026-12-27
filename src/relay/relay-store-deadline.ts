// Relay-only store calls have a shorter deadline than the relay handshake.
import { enrollmentPolicy } from './enrollment-policy.js';

export async function relayStoreDeadline<T>(work: () => T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      // A stalled store must finish before the relay handshake's own deadline.
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('relay member store timed out')), enrollmentPolicy.memberStoreTimeoutMs); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
