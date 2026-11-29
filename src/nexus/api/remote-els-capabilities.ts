import { createHash, randomBytes } from 'node:crypto';

/** Per-listener, memory-only grants. A Nexus restart invalidates every grant. */
export function createRemoteElsCapabilities(now: () => number = Date.now) {
  type Binding = { memberId: string; sessionDigest: string };
  const grants = new Map<string, { id: string; origin: string; binding: Binding; expiresAt: number }>();
  const ttlMs = 60_000;
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');
  return {
    issue(origin: string, binding: Binding) {
      const time = now();
      for (const [key, grant] of grants) if (grant.expiresAt <= time) grants.delete(key);
      if (grants.size >= 32) throw new Error('remote ELS grant capacity reached');
      const token = `elrh_${randomBytes(32).toString('base64url')}`;
      const id = randomBytes(8).toString('hex');
      const expiresAt = time + ttlMs;
      grants.set(digest(token), { id, origin, binding, expiresAt });
      return { id, token, expiresAt: new Date(expiresAt).toISOString() };
    },
    bindingFor(token: string, origin: string, method: string, path: string): Binding | undefined {
      if (!/^elrh_[A-Za-z0-9_-]{43}$/.test(token) || method !== 'GET' || path !== '/v1/els/remote-hosts') return undefined;
      const grant = grants.get(digest(token));
      return grant && grant.origin === origin && grant.expiresAt > now() ? grant.binding : undefined;
    },
    revoke(id: string, origin: string, binding: Binding): boolean {
      if (!/^[a-f0-9]{16}$/.test(id)) return false;
      for (const [key, grant] of grants) {
        if (grant.id === id && grant.origin === origin && grant.binding.memberId === binding.memberId
          && grant.binding.sessionDigest === binding.sessionDigest) {
          grants.delete(key);
          return true;
        }
      }
      return false;
    },
  };
}

export type RemoteElsCapabilities = ReturnType<typeof createRemoteElsCapabilities>;
