// Whether a new computer can get its own address: asked of the relay itself, so that no text has to be changed by hand when the door opens.
import { enrollmentPolicy } from './enrollment-policy.js';

export interface RelayAddressDoorOptions {
  readonly relayUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

/** `unknown` = the relay gave no usable answer just now: neither «ready» nor «not ready» may be said. */
export type RelayAddressAnswer = 'open' | 'closed' | 'unknown';

/** The door only takes POST. A relay that has it refuses a plain look with 405; one without it answers 404. */
async function look(options: RelayAddressDoorOptions): Promise<RelayAddressAnswer> {
  try {
    const door = new URL('/v1/relay/host-enroll', options.relayUrl ?? enrollmentPolicy.defaultRelayUrl);
    door.protocol = door.protocol === 'wss:' || door.protocol === 'https:' ? 'https:' : 'http:';
    const response = await (options.fetchImpl ?? fetch)(door, { redirect: 'manual', signal: AbortSignal.timeout(enrollmentPolicy.addressDoorTimeoutMs) });
    void response.body?.cancel().catch(() => undefined);
    return response.status === 405 ? 'open' : response.status === 404 ? 'closed' : 'unknown';
  } catch { return 'unknown'; }
}

/** Keeps an answer for a short time and asks once for many visitors. An old answer is never used past that time. */
export function createRelayAddressDoor(options: RelayAddressDoorOptions = {}): () => Promise<RelayAddressAnswer> {
  const now = options.now ?? Date.now;
  let answer: RelayAddressAnswer = 'unknown', asked = -Infinity, asking: Promise<RelayAddressAnswer> | undefined;
  return () => {
    if (now() - asked < enrollmentPolicy.addressDoorAskMs) return Promise.resolve(answer);
    return asking ??= look(options).then(seen => {
      asked = now();
      return answer = seen;
    }).finally(() => { asking = undefined; });
  };
}
