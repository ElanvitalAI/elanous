import { DESKTOP_OWN_NEXUS_PATH, desktopOwnNexusAnswer } from '../../boot/desktop-own-nexus-proof.js';
export { DESKTOP_OWN_NEXUS_PATH, desktopOwnNexusAnswer } from '../../boot/desktop-own-nexus-proof.js';
import policy from '../../../graphs/policies/desktop-own-nexus.yaml';
import { hasProxyMarker, isTrustedSameOriginPeer } from '../../boot/check-same-origin.js';
import { verifyDesktopSecretHeader } from '../../boot/desktop-secret.js';

const seen = new Map<string, number>();

export function handleDesktopOwnNexus(req: Request, peer: string | undefined, token: string | undefined, port: number, verify = verifyDesktopSecretHeader): Response {
  const headers = { 'cache-control': 'no-store' };
  if (req.method !== 'GET' || !isTrustedSameOriginPeer(peer) || hasProxyMarker(req) || !verify(req) || !token) {
    return new Response(null, { status: 403, headers });
  }
  const url = new URL(req.url);
  // The Host header is the caller's word. A pretend service could pass our question on and name its own port there, so the answer is
  // given only for the port this Nexus really listens on.
  if (Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== port) return new Response(null, { status: 403, headers });
  const questions = url.searchParams.getAll('question');
  if (questions.length !== 1 || !/^[a-f0-9]{64}$/.test(questions[0]!)) return new Response(null, { status: 400, headers });
  const question = questions[0]!;
  const now = Date.now();
  for (const [q, time] of seen) if (now - time >= policy.question_ttl_ms) seen.delete(q);
  if (seen.has(question)) return new Response(null, { status: 409, headers });
  if (seen.size >= policy.max_questions) return new Response(null, { status: 503, headers });
  seen.set(question, now);
  return Response.json({ answer: desktopOwnNexusAnswer(token, url.host, question) }, { headers });
}
