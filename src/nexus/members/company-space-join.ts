import { MEMBER_ORG_CODE_PATH } from '../api/rest-route-paths.js';
import type { TuiMemberSession } from '../../tui/member-session-contract.js';

function reply(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });
}

/** Private daemon bridge. The browser never receives the device's member credential. */
export async function forwardCompanySpaceJoin(
  request: Request,
  session: TuiMemberSession | undefined,
  send: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST' && request.method !== 'GET') return reply('method-not-allowed', 405);
  if (!session) return reply('member-connection-required', 403);
  if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') {
    return reply('invalid-request', 400);
  }
  try {
    const upstream = await send(new URL(MEMBER_ORG_CODE_PATH, session.nexusUrl), {
      method: request.method,
      headers: { authorization: `Bearer ${session.sessionToken}`, 'content-type': 'application/json' },
      body: request.method === 'POST' ? request.body : undefined,
      credentials: 'omit',
      redirect: 'error',
    });
    if (upstream.status === 401) {
      await upstream.body?.cancel();
      return reply('member-connection-required', 403);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  } catch {
    return reply('member-service-unavailable', 502);
  }
}
