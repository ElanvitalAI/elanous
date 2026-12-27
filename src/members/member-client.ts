import type { MemberDevice } from './member-device-types.js';
import { clearMemberEntitlements, syncMemberEntitlements, type EntitlementDocument, type EntitlementSyncOptions } from './entitlement-sync.js';
export interface BindDeviceInput { publicKey: string; name: string; platform: string; appVersion: string }
export class MemberServerError extends Error {
  constructor(readonly status: number, readonly reason: string, readonly devices?: readonly MemberDevice[]) {
    super(status >= 500 ? '서버에 연결하지 못했습니다.' : '요청을 완료하지 못했습니다.');
    this.name = 'MemberServerError';
  }
}
/** The desktop supplies its connected-device credential or uses its member-session cookie. */
export function createMemberClient(options: { baseUrl: string; credential?: () => string | undefined; fetch?: typeof fetch }) {
  const baseUrl = new URL(options.baseUrl);
  if (baseUrl.protocol !== 'https:' && baseUrl.hostname !== '127.0.0.1' && baseUrl.hostname !== 'localhost') throw new Error('회원 서버 주소를 확인해 주세요.');
  const fetcher = options.fetch ?? fetch;
  let accountEpoch = 0;
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    const credential = options.credential?.();
    try { response = await fetcher(new URL(`/v1/members/${path}`, baseUrl), { method, credentials: 'include', redirect: 'error',
      headers: { ...(credential ? { authorization: `Bearer ${credential}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    catch { throw new MemberServerError(503, 'network-error'); }
    if (!response.ok) {
      let detail: { reason?: string; devices?: MemberDevice[] } = {};
      try { detail = await response.json(); } catch { /* No server details needed. */ }
      throw new MemberServerError(response.status, detail.reason ?? 'request-failed', detail.devices);
    }
    return response.json() as Promise<T>;
  }
  const entitlements = () => request<EntitlementDocument>('GET', 'me/entitlements');
  return {
    async list() { return (await request<{ devices: MemberDevice[] }>('GET', 'devices')).devices; },
    async bind(input: BindDeviceInput) { return (await request<{ device: MemberDevice }>('POST', 'devices', input)).device; },
    async approve(deviceId: string, approverDeviceId: string, signChallenge: (challenge: string) => string | Promise<string>) {
      const path = `devices/${encodeURIComponent(deviceId)}`;
      const challenge = await request<{ challengeId: string; challenge: string; expiresAt: string }>('POST', `${path}/challenge`, { approverDeviceId });
      return (await request<{ device: MemberDevice }>('POST', `${path}/approve`, { approverDeviceId, challengeId: challenge.challengeId, signature: await signChallenge(challenge.challenge) })).device;
    },
    async revoke(deviceId: string) { return (await request<{ device: MemberDevice }>('DELETE', `devices/${encodeURIComponent(deviceId)}`)).device; },
    /** Raw signed evidence; use syncEntitlements to verify before applying a plan. */
    entitlements,
    syncEntitlements(input: Omit<EntitlementSyncOptions, 'fetchEntitlements'>) {
      const epoch = accountEpoch;
      return syncMemberEntitlements({ ...input, fetchEntitlements: async () => {
        const doc = await entitlements();
        if (epoch !== accountEpoch) throw new MemberServerError(401, 'signed-out');
        return doc;
      } });
    },
    /** Call when the local account signs out, even if server logout is unreachable. */
    signOut(ledgerPath?: string) { accountEpoch++; clearMemberEntitlements(ledgerPath); },
  };
}
