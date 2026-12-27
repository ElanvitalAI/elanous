import type { FleetConductorPolicy } from './index.js';
import { PAID_FALLBACK_ENV, paysCredits, surelyPaid } from '../resource-facts/paid-provider.js';
import type { MissionBrain } from './mission-brain.js';

const SAFE = /^[A-Za-z0-9._-]+$/;

/** The brain a batch ran on (catalog route ⊕ usage payer) — harvest reports each capsule's result to the host's brain door ·
 *  `relay` = HQ's session thought, so the worker host's record says nothing about it. */
export interface CapsuleBrain { route: string; payer: string; model?: string; account?: string; relay?: true }
/** Subscriptions that think for the code subagents already out: `full` are not taken at all, `busy` last — but only while the brain door's
 *  own pick is not behind its pace (spreadBrain). */
export interface BrainSpread { readonly busy: readonly string[]; readonly full: readonly string[]; /** goals running in capsules now, per payer */ readonly inBody?: Readonly<Record<string, number>>;
  /** a goal of the batch names a security class (BrainNeeds.guarded) */ readonly guarded?: boolean }
export const brainKey = (payer: string, account?: string | null): string => account ? `${payer}:${account}` : payer;
/** GEMINI-KEEPS-ITS-SUBAGENTS: the brain of the next code subagent. S: a subscription with one subagent out came after every one with none, so
 *  the work spread. C: 12-25 09:44 a fresh codex account opened, and the next 26 subagents all went to codex while the Gemini plan stood at
 *  8 % with two days left. Q: when is a spread worth more than the door's order? A: only when the door's pick already burns at or over its pace.
 *  Its plain ceiling (`full`) still holds. Observation: the batch's `brain` and `brainPace`. */
export function spreadBrain<B extends { readonly pace: number | null } | { readonly wait: string }>(think: (avoid: readonly string[]) => B, spread?: BrainSpread): B {
  // `think` already walks every subscription past a refused, full or signed-out one, so its `wait` means that nobody can: with more to avoid nobody can either.
  const first = think(spread?.full ?? []);
  if (!spread?.busy.length || 'wait' in first || (first.pace !== null && first.pace < 1)) return first;
  const other = think([...spread.busy, ...spread.full]);
  return 'wait' in other ? first : other;
}
export interface CapsulePin { account: string | null; why: string; env?: Record<string, string>; brain?: CapsuleBrain; pace?: number | null;
  /** the routes the worker may try, in the door's order (its ladder) */ ladder?: readonly string[];
  /** nobody can think there now, with every reason — the goals stay queued */ wait?: string }

type PinPick = { verdict: string; provider: string | null; account: string | null; model: string | null; why: string; runtimeProvider?: string | null };

/** SPOT-IMPLEMENT-ROLE ⊕ CAPSULE-BRAIN-BY-DOOR: the placement pin of one host. A preemptible host (resource fact) thinks with an HQ
 *  relay session, else the `preemptible` provider's brain env. A permanent host carries the brain door's answer (`brain` · the same
 *  `implement` ask as a mission): an HQ relay session · a named codex account · any other route as the env the brain-supply receipt
 *  uses · nobody = `wait`, never codex by default. `brain` absent = a world without the door (sims): the policy account. */
export function accountPinFor(preemptible: boolean, acc: FleetConductorPolicy['placement']['account'],
  pick: (provider: string) => PinPick, relay?: RelayPinFacts, brain?: MissionBrain | { readonly wait: string }, requireBrain = false): CapsulePin {
  if (requireBrain && (!brain || 'wait' in brain)) {
    const why = brain && 'wait' in brain ? brain.wait : 'no verified capsule brain';
    return { account: null, why, wait: why };
  }
  const said = brain && !('wait' in brain) ? { brain: { route: brain.route!, payer: brain.payer!, ...(brain.model ? { model: brain.model } : {}), ...(brain.account ? { account: brain.account } : {}),
    ...(brain.door === 'relay' ? { relay: true as const } : {}) }, pace: brain.pace } : {};
  if (preemptible && acc.preemptible.provider === ACP_HQ_RELAY) {
    const pin = relayPin(acc.preemptible, pick, relay);
    if (requireBrain && !pin.env?.ELANOUS_BRAIN_RELAY_URL) return { account: null, why: pin.why, wait: pin.why };
    return pin.env?.ELANOUS_BRAIN_RELAY_URL ? { ...pin, ...said } : pin;
  }
  if (preemptible && requireBrain) return { account: null, why: 'gateway requires an HQ relay brain', wait: 'gateway requires an HQ relay brain' };
  if (preemptible) return preemptiblePin(pick(acc.preemptible.provider), acc.preemptible);
  if (!brain) {
    const p = pick(acc.provider);
    return { account: p.verdict !== 'refused' && p.account && SAFE.test(p.account) ? p.account : null, why: p.why };
  }
  if ('wait' in brain) return { account: null, why: brain.wait, wait: brain.wait };
  const ladder = brain.next ?? [];
  if (brain.door === 'relay') {
    const pin = relayPin(acc.preemptible, pick, { url: brain.relayUrl ?? null, backend: brain.agent, why: brain.why });
    return pin.env?.ELANOUS_BRAIN_RELAY_URL ? { ...pin, why: brain.why, ladder, ...said } : { account: null, why: pin.why, wait: pin.why };
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { resolveBrain, seedBrainEnv } = require('../brain-supply/live.js') as typeof import('../brain-supply/live.js');
  const entry = resolveBrain(brain.route!);
  const stays: Record<string, string> = surelyPaid(entry?.provider ?? brain.payer!) ? {} : { [PAID_FALLBACK_ENV]: '0' };
  // A named account keeps its pin beside the route: the worker refuses a production capsule whose brain it cannot name (#49850).
  if (brain.account) return { account: brain.account, why: brain.why, ...(entry ? { env: { [acc.env]: brain.account, ...seedBrainEnv(entry), ...stays } } : {}), ladder: [brain.route!, ...ladder], ...said };
  if (!entry || !/^[A-Za-z0-9._:/-]+$/.test(entry.model)) { const wait = `${brain.route}: no capsule brain env for this route`; return { account: null, why: wait, wait }; }
  return { account: null, why: brain.why, env: { ...seedBrainEnv(entry), ...stays }, ladder: [brain.route!, ...ladder], ...said };
}

/** SPOT-IMPLEMENT-ROLE (pure): the pin of a preemptible host — the provider/model the llm-accounts route picked, as the capsule's brain
 *  env · a refused pick (or a model id outside the safe charset) = no env and no codex pin (the launch still names why). */
export function preemptiblePin(pick: { verdict: string; provider: string | null; model: string | null; why: string; runtimeProvider?: string | null },
  pe: { provider: string; providerEnv: string; modelEnv: string }): { account: null; why: string; env?: Record<string, string> } {
  if (pick.verdict === 'refused' || !pick.model || !/^[A-Za-z0-9._:/-]+$/.test(pick.model)) return { account: null, why: `preemptible host · ${pe.provider}: ${pick.why}` };
  return { account: null, why: `preemptible host · ${pe.provider} ${pick.model} · ${pick.why}`, env: { [pe.providerEnv]: pick.runtimeProvider ?? pe.provider, [pe.modelEnv]: pick.model } };
}

/** HQ-ACP-RELAY: the `preemptible.provider` that means «brain = a session HQ holds, tools here» (WORKER-UNIFY §20). */
export const ACP_HQ_RELAY = 'acp-hq-relay';
/** What the live port knows about HQ's relay now: its URL (written by `eln brain relay serve`) and the first backend of hq_relay.order. */
export interface RelayPinFacts { readonly url: string | null; readonly backend: string | null; readonly why: string }

/** HQ-ACP-RELAY (pure): the pin of a preemptible host when the relay is the spot brain — model `hq:<backend>` ⊕ the relay URL ⊕ the
 *  fallback brain (the `fallback_provider` pick) for a refused / failed relayed turn. The body was given a subscription, so a pick that costs
 *  credits is not written at all: a body that knows of a spare it may not use went there at once and died instead of waiting for the relay
 *  (12-23 23:49, two bodies). No relay up = the fallback pin alone (as before). */
export function relayPin(pe: FleetConductorPolicy['placement']['account']['preemptible'],
  pick: (provider: string) => { verdict: string; provider: string | null; model: string | null; why: string }, relay?: RelayPinFacts): { account: null; why: string; env?: Record<string, string> } {
  const fbProvider = pe.fallbackProvider ?? 'openrouter';
  const fb = preemptiblePin(pick(fbProvider), { ...pe, provider: fbProvider });
  if (!relay?.url || !relay.backend || !/^[a-z][a-z0-9-]{0,31}$/.test(relay.backend) || !/^https?:\/\/[A-Za-z0-9.:\[\]-]+\/?$/.test(relay.url))
    return { ...fb, why: `${fb.why} · HQ relay not used: ${relay?.why ?? 'no relay facts'}` };
  const spare = fb.env?.[pe.modelEnv], paid = !!spare && paysCredits(fb.env![pe.providerEnv] ?? fbProvider);
  return {
    account: null,
    why: `preemptible host · brain hq:${relay.backend} via HQ relay · fallback ${!spare ? 'none' : paid ? `none (${fbProvider} costs credits)` : `${fbProvider} ${spare}`}`,
    env: {
      [pe.providerEnv]: fb.env?.[pe.providerEnv] ?? fbProvider,
      [pe.modelEnv]: `hq:${relay.backend}`,
      ELANOUS_BRAIN_RELAY_URL: relay.url, [PAID_FALLBACK_ENV]: '0',
      ...(spare && !paid ? { ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: spare } : {}),
    },
  };
}
