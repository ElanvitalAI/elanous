// BRAIN-DOOR (대표 12-06 15:1x «원격이든 본부든 LLM 크레덴셜 문제가 한 번에») — a body's launcher asks one question: does this body
// think through the HQ relay here? 🔗 내부 문서 `WORKER-UNIFY` §20-7.
//
//   yes → the child env carries `ELANOUS_LLM_MODEL=hq:<backend>` ⊕ `ELANOUS_BRAIN_RELAY_URL` ⊕ the body's own brain as
//         `ELANOUS_BRAIN_RELAY_FALLBACK_MODEL` (its provider env stays — that is the fallback's provider). The child looks up no local
//         subscription credential; a refused / failed relayed turn falls back to that brain (client ladder).
//   no  → {} and the body resolves its brain as before (local credentials · OpenRouter). Every answer logs one `brain.relay
//         body-door` row with why (policy off · on HQ with `remote` · no relay URL · no token).
import { readFileSync } from 'node:fs';
import { debug } from '../../debug/log.js';
import { parseHqRelayRef, relayBrainFor, type RelayPolicy } from './policy.js';

export interface BodyDoorInput {
  policy: RelayPolicy;
  kind: string;
  onHq: boolean;
  /** the relay this host reaches (env on a remote host · the advertised url file on HQ) */
  url: string | null;
  /** a relay token is readable here (the `brain-relay` lease in the key cache) */
  hasToken: boolean;
  /** the model the body would think with otherwise (becomes the fallback brain) */
  priorModel: string | null;
}

/** Pure: the env a body gets from the brain door, and why. */
export function relayBodyEnv(i: BodyDoorInput): { env: Record<string, string>; why: string } {
  const pick = relayBrainFor(i.policy, i.kind, i.onHq);
  if (!pick.model) return { env: {}, why: pick.why };
  if (!i.url) return { env: {}, why: `${pick.why} · no relay URL here (ELANOUS_BRAIN_RELAY_URL / <state>/brain-relay/url) — own brain` };
  if (!i.hasToken) return { env: {}, why: `${pick.why} · no brain-relay token here (eln secret lease brain-relay) — own brain` };
  // the body's own brain must be known — it is the fallback when the relay refuses or fails; a body whose own brain cannot be named
  // is not sent to the relay (it resolves its brain as before)
  const fallback = i.priorModel && !parseHqRelayRef(i.priorModel) ? i.priorModel : null;
  if (!fallback) return { env: {}, why: `${pick.why} · the body's own brain is unknown (no model to fall back to) — own brain` };
  return {
    env: { ELANOUS_LLM_MODEL: pick.model, ELANOUS_BRAIN_RELAY_URL: i.url, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: fallback },
    why: `${pick.why} · via ${i.url} · fallback ${fallback}`,
  };
}

/** Pure-ish: is this process on HQ — true · false · null (unknown). Unknown when the world facts cannot be read, name no HQ row, or
 *  do not know this host under the name it reports (a name in another form must not read as «not HQ»). Never throws. */
export function hostPlacement<F extends { hosts: readonly { host: string }[] }>(facts: () => F, hqOf: (f: F) => string[], me: () => string): { onHq: boolean | null; why: string } {
  let f: F; let hq: string[]; let host: string;
  try { f = facts(); hq = hqOf(f); } catch (e) { return { onHq: null, why: `HQ identity unknown (world facts: ${String((e as Error)?.message ?? e).slice(0, 80)})` }; }
  if (!hq.length) return { onHq: null, why: 'HQ identity unknown (no hq row in the world facts)' };
  try { host = me().trim(); } catch { host = ''; }
  if (!host) return { onHq: null, why: 'this host\'s name is unknown' };
  if (!f.hosts.some(h => h.host === host)) return { onHq: null, why: `this host «${host}» is not a host in the world facts (HQ ${hq.join(',')})` };
  return { onHq: hq.includes(host), why: hq.includes(host) ? `on HQ ${host}` : `on ${host} (HQ ${hq.join(',')})` };
}

/** The live answer for a body launched from this process. Never throws: any failure = {} (the body keeps its own brain). */
export function liveRelayBodyEnv(kind: string, priorModel: string | null | undefined): Record<string, string> {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { liveRelayPolicy } = require('./policy.js') as typeof import('./policy.js');
    const { hqHosts } = require('../../kit/resource-facts/route.js') as typeof import('../../kit/resource-facts/route.js');
    const { resourceFacts } = require('../../kit/resource-facts/facts.js') as typeof import('../../kit/resource-facts/facts.js');
    const { thisHost } = require('../../kit/brain-door/live.js') as typeof import('../../kit/brain-door/live.js');
    const { keyFromCacheOrEnv } = require('../../config.js') as typeof import('../../config.js');
    const facts = require('./serve-facts.js') as typeof import('./serve-facts.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const policy = liveRelayPolicy().policy;
    // HQ identity unknown (no world facts · no HQ row) → own brain: a `remote` policy must never send an HQ body by mistake
    const where = hostPlacement(() => resourceFacts(), hqHosts, thisHost);
    if (where.onHq === null) {
      debug.log('brain.relay', 'body-door', { kind, relayed: false, why: `${where.why} — own brain` }, { level: 'warn' });
      return {};
    }
    const onHq = where.onHq;
    let url = process.env.ELANOUS_BRAIN_RELAY_URL?.trim() || null;
    if (!url) {
      let text: string | null = null;
      try { text = readFileSync(facts.relayUrlFile(), 'utf8'); } catch { text = null; }
      url = facts.readRelayUrl(text, (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } }).url;
    }
    const r = relayBodyEnv({ policy, kind, onHq, url, hasToken: !!keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN'), priorModel: priorModel?.trim() || null });
    debug.log('brain.relay', 'body-door', { kind, onHq, relayed: !!r.env.ELANOUS_LLM_MODEL, why: r.why }, { level: 'info' });
    return r.env;
  } catch (e) {
    try { debug.log('brain.relay', 'body-door', { kind, relayed: false, why: `error: ${String((e as Error)?.message ?? e).slice(0, 160)}` }, { level: 'warn' }); } catch { /* never blocks */ }
    return {};
  }
}
