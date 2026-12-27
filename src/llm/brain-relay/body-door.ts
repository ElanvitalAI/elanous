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

/** RELAY-BODY-CHILD-HARNESS-DETACHED (pure): HQ identity is unknown here (a spot capsule's test universe carries no world facts —
 *  body-door :46 «no hq row»), but the launcher already pinned this process to the relay: `ELANOUS_LLM_MODEL=hq:<backend>` ⊕
 *  `ELANOUS_BRAIN_RELAY_URL` (the fleet conductor's relayPin — written only for a body it placed off HQ). That pin IS the placement:
 *  remote. Without both halves the placement stays unknown (own brain — a `remote` policy never relays an HQ body by mistake). */
export function placementWithInheritedPin(where: { onHq: boolean | null; why: string }, env: Readonly<Record<string, string | undefined>>): { onHq: boolean | null; why: string } {
  if (where.onHq !== null) return where;
  const pin = parseHqRelayRef(env.ELANOUS_LLM_MODEL?.trim());
  const url = env.ELANOUS_BRAIN_RELAY_URL?.trim();
  if (!pin || !url) return where;
  return { onHq: false, why: `${where.why} · the launcher pinned hq:${pin.backend} via ${url} — a remote body` };
}

/** Pure: the body's own brain (the relay fallback) — the named prior model, or else the fallback its launcher already pinned
 *  (a relayed parent's `ELANOUS_BRAIN_RELAY_FALLBACK_MODEL`; its `ELANOUS_LLM_MODEL` is the hq: ref, never a brain of its own). */
export function ownBrainFor(priorModel: string | null | undefined, env: Readonly<Record<string, string | undefined>>): string | null {
  const prior = priorModel?.trim();
  if (prior && !parseHqRelayRef(prior)) return prior;
  return env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL?.trim() || null;
}

/** FLEET-CHILD-RELAY-PIN-LOST (pure): the HQ relay pin this process was launched with, as the env a child body keeps — or null
 *  with why. 12-11 spot: a fleet batch the conductor placed with `hq:<backend>` ⊕ `ELANOUS_BRAIN_RELAY_URL` ⊕ the fallback ran its
 *  brain check (the supply ladder → codex) and overwrote the pin, so every capsule child thought with codex (`relayed:false`).
 *  A pin counts only when it is whole (hq ref ⊕ URL; a fallback is optional: a body without one waits for the relay), the relay token is readable here,
 *  and hq_relay.bodies names one of `kinds` as on for a body off HQ. No pin = null and the launcher keeps its old brain check. */
export function inheritedRelayPin(env: Readonly<Record<string, string | undefined>>, policy: RelayPolicy, kinds: readonly string[], hasToken: boolean):
  { env: Record<string, string>; backend: string; why: string } | { env: null; why: string } {
  const pin = parseHqRelayRef(env.ELANOUS_LLM_MODEL?.trim());
  if (!pin) return { env: null, why: 'no hq relay pin in this env' };
  if (!Object.hasOwn(policy.backends, pin.backend) || !policy.backends[pin.backend]?.enabled)
    return { env: null, why: `hq:${pin.backend} is not an enabled relay backend` };
  const url = env.ELANOUS_BRAIN_RELAY_URL?.trim();
  if (!url) return { env: null, why: `hq:${pin.backend} pinned but no ELANOUS_BRAIN_RELAY_URL` };
  const fallback = env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL?.trim();
  if (parseHqRelayRef(fallback)) return { env: null, why: `hq:${pin.backend} pinned with another relay brain as its fallback (ELANOUS_BRAIN_RELAY_FALLBACK_MODEL)` };
  const on = kinds.map(k => ({ k, pick: relayBrainFor(policy, k, false) })).find(x => x.pick.model);
  if (!on) return { env: null, why: `hq:${pin.backend} pinned but ${kinds.map(k => relayBrainFor(policy, k, false).why).join(' · ')}` };
  if (!hasToken) return { env: null, why: `hq:${pin.backend} pinned but no brain-relay token here (eln secret lease brain-relay)` };
  const provider = env.ELANOUS_LLM_PROVIDER?.trim();
  return {
    env: { ELANOUS_LLM_MODEL: `hq:${pin.backend}`, ELANOUS_BRAIN_RELAY_URL: url, ...(fallback ? { ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: fallback } : {}), ...(provider ? { ELANOUS_LLM_PROVIDER: provider } : {}) },
    backend: pin.backend,
    why: `launcher pinned hq:${pin.backend} via ${url} · ${on.pick.why} · fallback ${fallback || 'none'}`,
  };
}

/** The live answer of inheritedRelayPin for this process (mix.yaml hq_relay ⊕ process.env ⊕ the key cache). Never throws. */
export function liveInheritedRelayPin(kinds: readonly string[], ports?: Pick<BodyDoorPorts, 'policy' | 'env' | 'hasToken'>): ReturnType<typeof inheritedRelayPin> {
  try {
    const p = ports ?? livePorts();
    return inheritedRelayPin(p.env, p.policy(), kinds, p.hasToken());
  } catch (e) {
    return { env: null, why: `error: ${String((e as Error)?.message ?? e).slice(0, 160)}` };
  }
}

/** The live ports of the brain door — injectable so a scene drives the real composition (placement ⊕ pin ⊕ own brain ⊕ log). */
export interface BodyDoorPorts {
  policy(): RelayPolicy;
  placement(): { onHq: boolean | null; why: string };
  env: Readonly<Record<string, string | undefined>>;
  /** the advertised relay URL file on this host (used only when the env names none) */
  advertisedUrl(): string | null;
  hasToken(): boolean;
}

function livePorts(): BodyDoorPorts {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { liveRelayPolicy } = require('./policy.js') as typeof import('./policy.js');
  const { hqHosts } = require('../../kit/resource-facts/route.js') as typeof import('../../kit/resource-facts/route.js');
  const { resourceFacts } = require('../../kit/resource-facts/facts.js') as typeof import('../../kit/resource-facts/facts.js');
  const { thisHost } = require('../../kit/brain-door/live.js') as typeof import('../../kit/brain-door/live.js');
  const { keyFromCacheOrEnv } = require('../../config.js') as typeof import('../../config.js');
  const facts = require('./serve-facts.js') as typeof import('./serve-facts.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    policy: () => liveRelayPolicy().policy,
    placement: () => hostPlacement(() => resourceFacts(), hqHosts, thisHost),
    env: process.env,
    advertisedUrl: () => {
      let text: string | null = null;
      try { text = readFileSync(facts.relayUrlFile(), 'utf8'); } catch { text = null; }
      return facts.readRelayUrl(text, (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } }).url ?? facts.readKitRelayUrl(text);
    },
    hasToken: () => !!keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN'),
  };
}

/** The live answer for a body launched from this process. Never throws: any failure = {} (the body keeps its own brain).
 *  Known edge (review #45209): on HQ with world facts unreadable, a child of an HQ body launched with `bodies.<parent> = all`
 *  inherits a full pin and is placed remote — it then relays through HQ's own relay (a relayed turn, not a lost one). */
export function liveRelayBodyEnv(kind: string, priorModel: string | null | undefined, ports?: BodyDoorPorts): Record<string, string> {
  try {
    const p = ports ?? livePorts();
    const policy = p.policy();
    // HQ identity unknown (no world facts · no HQ row) and no launcher pin → own brain: a `remote` policy must never send an HQ body by mistake
    const placed = p.placement();
    const where = placementWithInheritedPin(placed, p.env);
    if (where.onHq === null) {
      debug.log('brain.relay', 'body-door', { kind, relayed: false, placement: where.why, why: `${where.why} — own brain` }, { level: 'warn' });
      return {};
    }
    const url = p.env.ELANOUS_BRAIN_RELAY_URL?.trim() || p.advertisedUrl();
    // FLEET-CHILD-RELAY-PIN-LOST: placed remote by the launcher's pin (HQ identity unknown here) → the launcher's fallback brain is the
    // body's own brain, not a model this body's config names (a spot has no codex login — 12-11 the fallback must be the pin's)
    const inherited = placed.onHq === null ? p.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL?.trim() : undefined;
    const own = inherited && !parseHqRelayRef(inherited) ? inherited : ownBrainFor(priorModel, p.env);
    const r = relayBodyEnv({ policy, kind, onHq: where.onHq, url, hasToken: p.hasToken(), priorModel: own });
    // A launcher pin is already a choice, not another request to draw from the policy order.
    // Only preserve a declared, enabled backend, and only when the normal door admits this body.
    const pinned = parseHqRelayRef(p.env.ELANOUS_LLM_MODEL);
    if (r.env.ELANOUS_LLM_MODEL && pinned) {
      // Do not replace an unknown pin with an unrelated backend. The inherited-pin
      // launch check refuses it with its name; an already running body keeps it.
      if (!Object.hasOwn(policy.backends, pinned.backend) || !policy.backends[pinned.backend]?.enabled) return {};
      r.env.ELANOUS_LLM_MODEL = p.env.ELANOUS_LLM_MODEL!;
    }
    debug.log('brain.relay', 'body-door', { kind, onHq: where.onHq, relayed: !!r.env.ELANOUS_LLM_MODEL, placement: where.why, why: r.why }, { level: 'info' });
    return r.env;
  } catch (e) {
    try { debug.log('brain.relay', 'body-door', { kind, relayed: false, why: `error: ${String((e as Error)?.message ?? e).slice(0, 160)}` }, { level: 'warn' }); } catch { /* never blocks */ }
    return {};
  }
}
