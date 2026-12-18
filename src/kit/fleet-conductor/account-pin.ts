import type { FleetConductorPolicy } from './index.js';

const SAFE = /^[A-Za-z0-9._-]+$/;

/** FLEET-CAPSULE-MIX: the brain a batch ran on (catalog route ⊕ usage payer) — harvest reports each capsule's result to the host's brain door. */
export interface CapsuleBrain { route: string; payer: string }

type PinPick = { verdict: string; provider: string | null; account: string | null; model: string | null; why: string; runtimeProvider?: string | null; alias?: string | null };
/** FLEET-CAPSULE-MIX: the live draw for one host — payers in the order the mix.yaml row (base × pace rubric) drew them, and the brain
 *  door's answer for a picked non-codex brain on that host (null = it can think there · a reason = skip it on this host). */
export interface CapsuleDraw { readonly order: readonly string[]; readonly hostRefusal: (payer: string, pick: PinPick) => string | null }

/** SPOT-IMPLEMENT-ROLE ⊕ FLEET-CAPSULE-MIX (pure): the placement pin of one host — a preemptible host (resource fact) asks the
 *  llm-accounts route for the `preemptible.provider` and launches with its brain env. For a permanent host, the serving HQ relay
 *  gets first choice when the body policy allows it. Otherwise placement walks the drawn payers (`draw.order` ∩ `mix.payers`): codex = the account pin · another payer = its brain env when the route picks
 *  it (window open) and the host's brain door lets it think there · every one refused = the codex pin (the reasons say why). */
export function accountPinFor(preemptible: boolean, acc: FleetConductorPolicy['placement']['account'],
  pick: (provider: string) => PinPick, draw?: CapsuleDraw, relay?: RelayPinFacts): { account: string | null; why: string; env?: Record<string, string>; brain?: CapsuleBrain } {
  if (preemptible && acc.preemptible.provider === ACP_HQ_RELAY) return relayPin(acc.preemptible, pick, relay);
  if (preemptible) return preemptiblePin(pick(acc.preemptible.provider), acc.preemptible);
  let relaySkipped: string | undefined;
  const withRelaySkip = (why: string): string => relaySkipped ? `${why} | skipped: hq-relay: ${relaySkipped}` : why;
  if (relay) {
    if (relay.url && relay.backend) {
      const pin = relayPin(acc.preemptible, pick, relay);
      if (pin.env?.ELANOUS_BRAIN_RELAY_URL) {
        return { ...pin, why: `relay fleet-capsule → ${relay.backend} · ${relay.why}` };
      }
      relaySkipped = 'invalid relay facts';
    } else {
      relaySkipped = relay.why;
    }
  }
  const codexPin = (): { account: string | null; why: string } => {
    const p = pick(acc.provider);
    return p.verdict !== 'refused' && p.account && SAFE.test(p.account) ? { account: p.account, why: p.why } : { account: null, why: p.why };
  };
  const mix = acc.mix;
  if (!mix || !draw) {
    const pin = codexPin();
    return { ...pin, why: withRelaySkip(pin.why) };
  }
  const skipped: string[] = [];
  for (const payer of draw.order) {
    if (!mix.payers.includes(payer)) continue;
    if (payer === acc.provider) {
      const pin = codexPin();
      if (pin.account) return { account: pin.account, why: withRelaySkip(`mix ${mix.use} → ${payer} · ${pin.why}`) };
      skipped.push(`${payer}: ${pin.why}`); continue;
    }
    const p = pick(payer);
    const runtime = p.runtimeProvider ?? p.provider;
    if (p.verdict === 'refused' || !p.model || !runtime || !/^[A-Za-z0-9._:/-]+$/.test(p.model) || !SAFE.test(runtime)) { skipped.push(`${payer}: ${p.why}`); continue; }
    const held = draw.hostRefusal(payer, p);
    if (held) { skipped.push(`${payer}: ${held}`); continue; }
    return { account: null, why: withRelaySkip(`mix ${mix.use} → ${payer} ${p.model} · ${p.why}`), env: { [mix.providerEnv]: runtime, [mix.modelEnv]: p.model }, brain: { route: p.alias ?? runtime, payer } };
  }
  const pin = codexPin();
  return { ...pin, why: withRelaySkip(skipped.length ? `${skipped.join(' · ')} → ${pin.why}` : pin.why) };
}

/** FLEET-CAPSULE-MIX (live): the mix.yaml row drawn for this host now (seeded by host ⊕ minute — two hosts in one tick may differ) →
 *  payers in order (mix.yaml payers · first appearance) · the brain door asked for the picked route on this host. Never throws:
 *  no mix.yaml / no row = the codex payer only. */
export function liveCapsuleDraw(acc: FleetConductorPolicy['placement']['account'], host: string): CapsuleDraw | undefined {
  const mixCfg = acc.mix;
  if (!mixCfg) return undefined;
  let order: string[] = [acc.provider];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js');
    const { policy } = m.loadMix();
    const weights = (m.MIX_USES as readonly string[]).includes(mixCfg.use) ? m.liveMixWeights(mixCfg.use as import('../resource-facts/llm-mix.js').MixUse) : null;
    if (policy && weights) {
      const members = Object.keys(weights);
      const drawn = m.mixedOrder(members, x => x, weights, `${host}:${new Date().toISOString().slice(0, 16)}`).order;
      order = [...new Set(drawn.filter(x => (weights[x] ?? 0) > 0).map(x => policy.payers[x] ?? x))];
    }
  } catch { order = [acc.provider]; }
  return {
    order,
    hostRefusal: (_payer, p) => {
      try {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
        /* eslint-enable @typescript-eslint/no-require-imports */
        const door = live.liveBrainDoor();
        const { policy } = door.policy();
        const c = policy && p.alias ? live.catalogCandidate(policy, p.alias) : null;
        if (!policy || !c) return null;   // no catalog route to ask about — the capsule's result reports back (brainReport)
        // the codex brain rides along as the door's fallback: a held GLM is a skip, never an «all out» card (codex is still there)
        const fallback = door.candidatesFor(mixCfg.brainRole).filter(x => x.id !== c.id);
        const choice = door.ask({ role: mixCfg.brainRole, host, candidates: [c, ...fallback] });
        if (choice.ok && choice.id === c.id) return null;
        return (choice.skipped.find(x => x.id === c.id)?.why ?? (choice.ok ? `${c.id} not chosen on ${host}` : choice.refused)).slice(0, 200);
      } catch { return null; }
    },
  };
}

/** SPOT-IMPLEMENT-ROLE (pure): the pin of a preemptible host — the provider/model the llm-accounts route picked, as the capsule's brain
 *  env · a refused pick (or a model id outside the safe charset) = no env and no codex pin (the launch still names why). */
export function preemptiblePin(pick: { verdict: string; provider: string | null; model: string | null; why: string },
  pe: { provider: string; providerEnv: string; modelEnv: string }): { account: null; why: string; env?: Record<string, string> } {
  if (pick.verdict === 'refused' || !pick.model || !/^[A-Za-z0-9._:/-]+$/.test(pick.model)) return { account: null, why: `preemptible host · ${pe.provider}: ${pick.why}` };
  return { account: null, why: `preemptible host · ${pe.provider} ${pick.model} · ${pick.why}`, env: { [pe.providerEnv]: pe.provider, [pe.modelEnv]: pick.model } };
}

/** HQ-ACP-RELAY: the `preemptible.provider` that means «brain = a session HQ holds, tools here» (WORKER-UNIFY §20). */
export const ACP_HQ_RELAY = 'acp-hq-relay';
/** What the live port knows about HQ's relay now: its URL (written by `eln brain relay serve`) and the first backend of hq_relay.order. */
export interface RelayPinFacts { readonly url: string | null; readonly backend: string | null; readonly why: string }

/** HQ-ACP-RELAY (pure): the pin of a preemptible host when the relay is the spot brain — model `hq:<backend>` ⊕ the relay URL ⊕ the
 *  fallback brain (the `fallback_provider` pick) for a refused / failed relayed turn. No relay up = the fallback pin alone (as before). */
export function relayPin(pe: FleetConductorPolicy['placement']['account']['preemptible'],
  pick: (provider: string) => { verdict: string; provider: string | null; model: string | null; why: string }, relay?: RelayPinFacts): { account: null; why: string; env?: Record<string, string> } {
  const fbProvider = pe.fallbackProvider ?? 'openrouter';
  const fb = preemptiblePin(pick(fbProvider), { ...pe, provider: fbProvider });
  if (!relay?.url || !relay.backend || !/^[a-z][a-z0-9-]{0,31}$/.test(relay.backend) || !/^https?:\/\/[A-Za-z0-9.:\[\]-]+\/?$/.test(relay.url))
    return { ...fb, why: `${fb.why} · HQ relay not used: ${relay?.why ?? 'no relay facts'}` };
  return {
    account: null,
    why: `preemptible host · brain hq:${relay.backend} via HQ relay · fallback ${fb.env ? `${fbProvider} ${fb.env[pe.modelEnv]}` : 'none'}`,
    env: {
      [pe.providerEnv]: fb.env?.[pe.providerEnv] ?? fbProvider,
      [pe.modelEnv]: `hq:${relay.backend}`,
      ELANOUS_BRAIN_RELAY_URL: relay.url,
      ...(fb.env?.[pe.modelEnv] ? { ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: fb.env[pe.modelEnv]! } : {}),
    },
  };
}
