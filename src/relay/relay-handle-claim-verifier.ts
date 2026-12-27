import { memberServerPatience } from './relay-member-verifier.js';
import { RELAY_HANDLE_CLAIM_PATH } from '../members/relay-handle-claim-path.js';

/** Ask the configured member authority; the credential is never placed in a URL or log. */
export function createNexusRelayHandleClaimVerifier(origin: string, send: typeof fetch = fetch) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw new Error('relay member Nexus URL must be an HTTPS origin');
  return async (token: string, serverId: string, handle: string): Promise<boolean> => {
    if (!/^emt_[A-Za-z0-9_-]+$/.test(token) || !/^[a-f0-9]{64}$/.test(serverId) || !/^[a-z][a-z0-9]{2,19}$/.test(handle)) return false;
    try {
      const response = await send(new Request(new URL(RELAY_HANDLE_CLAIM_PATH, base), { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-elanous-server-id': serverId, 'x-elanous-handle': handle },
        redirect: 'error', cache: 'no-store', signal: memberServerPatience() }));
      return response.status === 200;
    } catch { return false; }
  };
}

/** Return only the credential owner's live handle; failures and no handle stay closed. */
export function createNexusRelayCurrentHandleReader(origin: string, send: typeof fetch = fetch) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw new Error('relay member Nexus URL must be an HTTPS origin');
  return async (token: string, serverId: string): Promise<string | null> => {
    if (!/^emt_[A-Za-z0-9_-]+$/.test(token) || !/^[a-f0-9]{64}$/.test(serverId)) return null;
    try {
      const response = await send(new Request(new URL(RELAY_HANDLE_CLAIM_PATH, base), { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-elanous-server-id': serverId },
        redirect: 'error', cache: 'no-store', signal: memberServerPatience() }));
      if (!response.ok) return null;
      const body: unknown = await response.json();
      const handle = (body as { handle?: unknown } | null)?.handle;
      return typeof handle === 'string' && /^[a-z][a-z0-9]{2,19}$/.test(handle) ? handle : null;
    } catch { return null; }
  };
}
