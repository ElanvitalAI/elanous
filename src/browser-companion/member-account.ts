import { readTuiMemberSession, tuiMemberSessionPath } from '../tui/member-session-contract.js';

/** Verify the machine's private member session with its issuer. The browser never receives it. */
export async function verifyCompanionMemberAccount(configDir: string): Promise<boolean> {
  const path = tuiMemberSessionPath(configDir);
  const session = readTuiMemberSession(path);
  if (!session?.appSlug) return false;
  try {
    const url = new URL('/v1/members/owner', session.nexusUrl);
    url.searchParams.set('appSlug', session.appSlug);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${session.sessionToken}`, accept: 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const owner = await response.json() as { memberId?: unknown } | null;
    const current = readTuiMemberSession(path);
    return typeof owner?.memberId === 'string' && owner.memberId.trim().length > 0
      && current?.sessionToken === session.sessionToken && current.nexusUrl === session.nexusUrl
      && current.appSlug === session.appSlug;
  } catch {
    return false;
  }
}
