// HEAL fast path from the guardian watcher. The local notice remains available to the SSH sweep.
import { relayUrlHere } from '../llm/brain-relay/serve-facts.js';
import { keyFromCacheOrEnv } from '../config.js';
const [, , host, signal, time, provider] = process.argv;
const url = relayUrlHere();
const token = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
if (!url || !token || !(await fetch(new URL('/v1/brain/relay/spot', url), {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ capsule: 'guardian-spot-watch', host, signal, time, provider }),
  signal: AbortSignal.timeout(2000), // not-policy: leave time for a retry within the five-second drain deadline
})).ok) process.exitCode = 1;
