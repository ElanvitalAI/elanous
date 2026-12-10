// COPILOT-ABSORB ④ ⊕ ELAN-CAPTAIN-DECOMPOSE profiles (대표 12-06 20:4x «경동기획은 Codex 계정만 → codex terra·sol·luna 로만 되는
// 프로필») — which brains and bodies a copilot run (a goal, a Practice track) may use on THIS machine.
//
// S: the conductor thought with the `clarify` role brain and could hand parts to any body of its mode; a class machine with only
//    the Codex subscription had no other brain or body to use.
// C: the profile is one policy (graphs/policies/elan-captain.yaml · `profiles`) — the organ's captain and the copilot conductor
//    must read the same one, never a second table.
// Q: given what is installed / configured here, which profile, which captain routes, which bodies, which member routes?
// A: `copilotProfile` = elan-captain `pickProfile('auto', providers)` over the configured providers ⊕ the installed body CLIs
//    (copilot/live.ts presentBodies — launcher detection, no pattern). codex-only → the conductor thinks with the profile's captain
//    routes in order (terra → sol), only the Codex body takes parts, and the member brains map to the profile's codex routes
//    (terra · luna). Any other machine keeps the run as it was (`hq` · null = no narrowing).
//    `routeChainLlm` = one LLM call that walks catalog routes in order (the same walk the organ captain does) — its deps are
//    injectable, so the sim counts every provider call.
//
// 세 얼굴: 관측 = the profile and each route tried are returned / 판단 근거 = the policy file and the provider list it was given /
//          수복과 인계 = a route that is unavailable or fails is skipped with its reason; all failing = one error naming them.
import type { CaptainPolicy } from '../kit/elan-organ/captain-decompose.js';
import type { CopilotBodyId } from './event-schema.js';
import type { CopilotGoalInput, CopilotPorts } from './graph.js';

/** The provider each body CLI bills (a body counts as that provider being on this machine). */
const BODY_PROVIDER: Readonly<Record<Exclude<CopilotBodyId, 'elanous'>, string>> = { codex: 'openai-codex', claude: 'anthropic', agy: 'google' };

export interface CopilotProfile {
  readonly profile: string;
  /** Catalog routes the conductor (clarify · plan · judge) thinks with, in order — null = the run's own role brain. */
  readonly captainRoutes: readonly string[] | null;
  /** The bodies the run may hand parts to — null = the mode's bodies ∩ installed (unchanged). */
  readonly bodies: readonly CopilotBodyId[] | null;
  /** member brain → route under this profile (brain-high → terra · brain-base → luna …). */
  readonly memberRoutes: Readonly<Record<string, string>>;
}

export function copilotProfile(input: { readonly configuredProviders: readonly string[]; readonly installedBodies: readonly CopilotBodyId[] },
  policy: CaptainPolicy, pickProfile: (requested: string, providers: readonly string[], policy: CaptainPolicy) => string): CopilotProfile {
  const external = input.installedBodies.filter((b): b is Exclude<CopilotBodyId, 'elanous'> => b !== 'elanous').map((b) => BODY_PROVIDER[b]);
  const providers = [...new Set([...input.configuredProviders.filter(Boolean), ...external])];
  const profile = pickProfile('auto', providers, policy);
  const p = policy.profiles[profile]!;
  if (profile !== 'codex-only') return { profile, captainRoutes: null, bodies: null, memberRoutes: p.members };
  return { profile, captainRoutes: p.captain.map((s) => s.route), bodies: ['codex'], memberRoutes: p.members };
}

export interface RouteChainDeps {
  readonly route: (name: string) => { readonly provider: string; readonly modelId: string };
  /** null = this provider is not usable here. */
  readonly provider: (provider: string, modelId: string) => unknown | null;
  readonly complete: (provider: unknown, modelId: string, system: string, user: string) => Promise<string>;
}

/** One LLM call over catalog routes in order: the first route that answers wins; each miss is kept for the error. */
export function routeChainLlm(routes: readonly string[], deps: RouteChainDeps): (system: string, user: string) => Promise<string> {
  return async (system, user) => {
    const tried: string[] = [];
    for (const name of routes) {
      try {
        const r = deps.route(name);
        const prov = deps.provider(r.provider, r.modelId);
        if (!prov) { tried.push(`${name}: unavailable`); continue; }
        const text = await deps.complete(prov, r.modelId, system, user);
        if (text.trim()) return text;
        tried.push(`${name}: empty`);
      } catch (e) { tried.push(`${name}: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`); }
    }
    throw new Error(`no route answered (${tried.join(' · ')})`);
  };
}

/** The run under a profile: the conductor's brain becomes the captain route chain, the bodies narrow to the profile's (the same
 *  `panes` narrowing the desktop uses) — what the live door and the sim scene both call. */
export function applyCopilotProfile(input: CopilotGoalInput, ports: CopilotPorts, profile: CopilotProfile, chain: RouteChainDeps): { input: CopilotGoalInput; ports: CopilotPorts } {
  return {
    input: profile.bodies ? { ...input, panes: [...profile.bodies] } : input,
    ports: profile.captainRoutes ? { ...ports, llm: routeChainLlm(profile.captainRoutes, chain) } : ports,
  };
}
