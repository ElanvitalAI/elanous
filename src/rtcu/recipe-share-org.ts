import { createHash } from 'node:crypto';
import type { Revision } from '../cli/browser-demo.js';
import { maxSteps } from '../browser-shared/web-demo.js';
import { webOrigin } from '../browser-shared/page-trust.js';
import { readTuiMemberSession, tuiMemberSessionPath } from '../tui/member-session-contract.js';
import { debug } from '../debug/log.js';
import policy from '../../graphs/policies/desktop-browser-policy.js';

const limits = policy.credential_recipe;
const clamp = (n: number, lo: number, hi: number) => Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.floor(n))) : lo;
const maxBytes = clamp(limits.share_max_bytes, 1024, 1048576);
const timeout = clamp(limits.share_timeout_ms, 1000, 60000);
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex');
const fail = () => { throw new Error('Shared recipe unavailable. Check membership, revision and recipe format.'); };

// Only portable targets cross the organization boundary. Field values and local signing keys never do.
function portable(value: unknown, name: string): Revision {
  const v = value as Revision | undefined;
  if (!v || v.schema !== 'recipe@1' || v.kind !== 'web' || v.source !== 'person'
    || typeof v.origin !== 'string' || webOrigin(v.origin) !== v.origin
    || !Array.isArray(v.steps) || !v.steps.length || v.steps.length > maxSteps) return fail();
  const steps = v.steps.map(s => {
    if (!s || !['click', 'type'].includes(s.verb) || typeof s.target !== 'string'
      || !/^[A-Za-z][\w.-]*$/.test(s.target) || Object.keys(s).some(k => !['verb', 'target'].includes(k))) return fail();
    return { verb: s.verb, target: s.target };
  });
  return { schema: 'recipe@1', kind: 'web', name, source: 'person', origin: v.origin, revision: 1, steps };
}

/** Explicit import trusts only a pinned organization artifact; local replay still requires its own signature and origin. */
export async function exchangeRecipe(action: 'share' | 'import', name: string,
  options: { org?: string; digest?: string }, base: Revision | undefined, root: string,
  send: (request: Request) => Promise<Response> = request => fetch(request)) {
  const org = options.org;
  if (!org || !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(org)) return fail();
  const session = readTuiMemberSession(tuiMemberSessionPath(root));
  if (!session) throw new Error('Connect your member account before sharing recipes.');
  const payload = action === 'share' ? JSON.stringify({ org, body: portable(base, name) }) : undefined;
  const digest = payload === undefined ? options.digest : digestOf(payload);
  if (!digest || !/^[a-f0-9]{64}$/.test(digest) || (payload && Buffer.byteLength(payload) > maxBytes)) return fail();
  const url = new URL(`/v1/orgs/${org}/bucket/files/recipes/web/${digest}.json`, session.nexusUrl);
  let response: Response;
  try {
    response = await send(new Request(url, { method: payload ? 'PUT' : 'GET', body: payload,
      headers: { authorization: `Bearer ${session.sessionToken}`, 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(timeout) }));
  } catch { return fail(); }
  if (!response.ok) {
    const refusal = await response.json().catch(() => null) as { error?: unknown } | null;
    if (refusal?.error === 'company-feature-paused') throw new Error('Sharing with your company is not ready yet.');
    return fail();
  }
  if (payload) {
    debug.log('browser.demo', 'recipe-shared', { org, digest });
    return { digest };
  }
  const reader = response.body?.getReader();
  if (!reader) return fail();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) return fail();
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const text = Buffer.concat(chunks).toString('utf8');
  if (digestOf(text) !== digest) return fail();
  const packet = JSON.parse(text);
  if (packet.org !== org) return fail();
  return { digest, body: portable(packet.body, name) };
}
