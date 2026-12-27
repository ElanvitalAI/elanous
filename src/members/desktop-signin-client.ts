import type { MemberSignupIntent } from '../nexus/members/member-store.js';

export interface DesktopStart extends MemberSignupIntent {
  method: 'google' | 'email';
  redirectUri?: string;
  state: string;
  codeChallenge: string;
  locale: 'ko' | 'en';
  email?: string;
}
export interface DesktopSessionAnswer {
  sessionToken: string;
  tokenType: 'Bearer';
  expiresAt: string;
  memberId: string;
  handle: string | null;
}
export function createDesktopSigninClient(baseUrl: string, fetchImpl: typeof fetch = fetch) {
  const origin = new URL(baseUrl);
  async function post<T>(path: string, body: unknown, token?: string): Promise<T> {
    const response = await fetchImpl(new URL(`/v1/members/desktop/${path}`, origin), {
      method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(typeof answer.error === 'string' ? answer.error : 'Sign-in failed.');
    return answer as T;
  }
  return {
    start: (body: DesktopStart) => post<{ authorizationUrl: string } | { accepted: boolean; binding: string }>('start', body),
    exchange: (body: { code: string; codeVerifier: string; state: string; deviceLabel?: string }) => post<DesktopSessionAnswer>('exchange', body),
    verify: (body: { binding: string; code: string; codeVerifier: string; state: string }) => post<DesktopSessionAnswer>('verify', body),
    logout: (token: string) => post<{ loggedOut: boolean }>('logout', {}, token),
  };
}
