// ELANOUS-BROWSER-EXT-COMPANION — where the running hub says how to reach it (~/.elanous/companion/<discovery_file>, 0600).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCompanionPolicy, type AccountPairingDecision, type AccountPairingResult, type CompanionPolicy } from './protocol.js';

export function companionDir(home: string): string { return join(home, '.elanous', 'companion'); }

/** {port, token} of the running hub, or null. */
export function readHubDiscovery(home: string, policy: CompanionPolicy = parseCompanionPolicy()): { port: number; token: string } | null {
  const path = join(companionDir(home), policy.hub.discoveryFile);
  if (!existsSync(path)) return null;
  try {
    const d = JSON.parse(readFileSync(path, 'utf8')) as { port?: unknown; token?: unknown };
    return typeof d.port === 'number' && typeof d.token === 'string' ? { port: d.port, token: d.token } : null;
  } catch { return null; }
}

/** Send a local user's explicit decision over the private companion control channel. */
export async function decideCompanionAccountPairing(
  home: string, requestId: string, decision: AccountPairingDecision,
): Promise<AccountPairingResult> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(requestId)) throw new Error('Invalid pairing request ID');
  const hub = readHubDiscovery(home);
  if (!hub) throw new Error('Elanous companion hub is not running');
  const response = await fetch(`http://127.0.0.1:${hub.port}/v1/companion/account-pairing/${requestId}/${decision}`, {
    method: 'POST', headers: { authorization: `Bearer ${hub.token}` }, redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Could not send the account pairing decision');
  return (await response.json() as { result: AccountPairingResult }).result;
}
