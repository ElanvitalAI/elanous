// FLEET-MISSION-BRAIN-BY-PACE — a fleet mission asks the brain door (src/kit/brain-door · graphs/policies/brain-door.yaml) who thinks.
// S: missions were launched on codex whenever the goal named no agent (12-22: 22 of 24 running batches), whatever its windows said.
// Q: how does a mission use the one door, only where that brain can really work, and wait instead of falling back to one vendor?
// A: the door's `implement` chain, each brain through the doors this host has: its own CLI there (native), else the HQ relay session
//    of the same vendor, before the next vendor. The door orders and filters; this file only says which bodies exist and probes them.
// 세 얼굴: 관측 = batch.brain / brainWhy / brainPace ⊕ the `placed` event / 판단 근거 = the door's answer (every skip with its reason) /
//          수복과 인계 = nobody left → the goal stays queued with `brainWait` · each probe result goes back to the door's ledger.
import { brainKey } from './account-pin.js';
import type { StaticLeaseRecord } from '../../secret/static-lease.js';
import type { BodySpec } from '../body-login/index.js';
import { catalogCandidate, type BrainCandidate, type BrainDoor, type BrainNeeds } from '../brain-door/index.js';

/** Which doors this goal may use on this host · `agent` = the goal's own or a resumed mission's agent, never swapped. */
export interface MissionAsk { readonly host: string; readonly native: boolean; readonly relay: boolean; readonly agent?: string; readonly named?: boolean; readonly needs?: BrainNeeds;
  /** runs already on each `<payer>:<account>` (BrainAsk.running) */ readonly running?: Readonly<Record<string, number>>;
  /** goals running now per payer, in the body asked for (BrainAsk.inBody) */ readonly inBody?: Readonly<Record<string, number>>;
  /** a capsule thinks in the elan's own loop, so a provider without a mission body (a key plan) is a candidate too */ readonly capsule?: boolean;
  /** subscriptions (`payer` or `payer:account`) left out of this draw */ readonly avoid?: readonly string[] }
export interface MissionBrain { readonly door: 'native' | 'relay'; /** `eln mission run --agent`, or the hq_relay backend */ readonly agent: string;
  readonly route: string | null; readonly payer: string | null; readonly model: string | null; readonly account: string | null; readonly pace: number | null; readonly why: string; readonly relayUrl?: string;
  /** the native routes ranked after it, in order, that need no account pin — the worker's ladder when its tool ping fails */ readonly next?: readonly string[] }
export interface MissionBodies {
  /** hq_relay backends (graphs/policies/llm/mix.yaml) in use now: id ⊕ the usage provider it burns. */
  readonly backends: readonly { readonly id: string; readonly provider: string; readonly route?: string }[];
  readonly hqHost: string;
  /** Can this agent run on the host now (binary · login · mission door)? null = yes. Codex is the native door's own bundle. */
  readonly probe: (host: string, agent: string) => string | null;
  /** Can this named account be pinned on the host now? absent / null = yes. */
  readonly account?: (host: string, provider: string, account: string) => string | null;
  /** Capsules: the worker's own answer for this exact route (kit/brain-door/capsule-ready) · undefined = it did not answer, `probe` decides. */
  readonly ready?: (host: string, c: BrainCandidate) => string | null | undefined;
  /** The relay door of the host: its URL, or why it is shut (quota · not serving · no lease). Asked only when a relay brain is next. */
  readonly relay: (host: string, backend?: string) => { readonly url: string } | { readonly why: string };
}
type Door = Pick<BrainDoor, 'policy' | 'candidatesFor' | 'ask' | 'signin'>;
const RELAY = 'hq-relay/';
export const MISSION_ROLE = 'implement';

/** The brain of one mission, from the door · `wait` = nobody can think there now, with every reason. */
export function missionBrainFor(door: Door, bodies: MissionBodies, ask: MissionAsk): MissionBrain | { readonly wait: string } {
  const providers = Object.values(door.policy().policy?.providers ?? {});
  const agentOf = (provider: string): string | null => providers.find(p => p.usage === provider)?.mission ?? (ask.capsule ? provider : null);
  const backendOf = (provider: string): string | null => bodies.backends.find(b => b.provider === provider)?.id ?? null;
  const chain = door.candidatesFor(MISSION_ROLE);
  const candidates = chain.flatMap((c): BrainCandidate[] => {
    if (c.unresolved) return [c];
    const agent = agentOf(c.provider), backend = backendOf(c.provider);
    if (ask.agent && agent !== ask.agent) return [];
    const out: BrainCandidate[] = [];
    // A route of a named account is the native door's own guardian bundle (B-MISSION: binary · login · mirror); every other agent is probed.
    if (ask.native && !c.relayOnly) out.push(agent ? { ...c, probed: !c.accounts.length } : { ...c, unresolved: `${c.provider} has no mission body (brain-door.yaml providers.*.mission)` });
    // A relay turn runs on HQ's login of that vendor; it cannot be held to one named account, so an account route never goes there from a
    // host with logins of its own. A host without them has the relay only: there an account route stands for the relay's brain while that
    // account is allowed and has room (as in nextRelayBrain), and the relay picks the account. A relay-only account goes there from every host.
    if (ask.relay && !ask.agent && backend && (!c.accounts.length || !ask.native || c.relayOnly)) out.push({ ...c, id: `${RELAY}${c.id}`, route: c.id, host: bodies.hqHost });
    return out;
  });
  // An agent outside the chain (a goal that names `subagent`) is the goal's own choice: nothing to pick, nothing to measure.
  if (ask.named && ask.agent && !candidates.length) return { door: 'native', agent: ask.agent, route: null, payer: null, model: null, account: null, pace: null, why: 'named by the goal' };
  // A relay batch is counted under its vendor alone: HQ picks the account.
  const spread = (c: BrainCandidate): string | null => ask.avoid?.includes(brainKey(c.provider, c.accounts[0])) || (c.host && ask.avoid?.includes(c.provider)) ? `${brainKey(c.provider, c.accounts[0])} already thinks for the code subagents that are out` : null;
  let relayUrl: string | undefined;
  const choice = door.ask({ role: MISSION_ROLE, host: ask.host, candidates, ...(ask.needs ? { needs: ask.needs } : {}), ...(ask.running ? { running: ask.running } : {}), ...(ask.inBody ? { inBody: ask.inBody } : {}), admit: c => {
    const taken = spread(c); if (taken) return taken;
    if (c.host) {
      const r = bodies.relay(ask.host, backendOf(c.provider) ?? undefined);
      if ('why' in r) return `HQ relay: ${r.why}`;
      relayUrl = r.url;
      return null;
    }
    const pinned = !c.probed && c.accounts[0] ? bodies.account?.(ask.host, c.provider, c.accounts[0]) ?? null : null;
    if (pinned) return pinned;
    const ready = ask.capsule ? bodies.ready?.(ask.host, c) : undefined;
    if (ready !== undefined) return ready;
    if (!c.probed) return null;
    return bodies.probe(ask.host, agentOf(c.provider)!);
  } });
  const lead = ask.named ? 'named by the goal' : ask.agent ? 'resumed mission keeps its brain' : null;
  const reasons = choice.skipped.filter(s => !s.why.startsWith('ranked after')).map(s => `${s.id}: ${s.why}`).join(' · ');
  if (!choice.ok) return { wait: `no mission brain${ask.agent ? ` (${ask.named ? 'named' : 'resumed on'} ${ask.agent})` : ''}: ${reasons || choice.refused}` };
  const relay = choice.id.startsWith(RELAY);
  // Who could think here too and why it came later: without this a brain that lost on pace reads as one that was never a candidate.
  const later = choice.skipped.filter(s => s.why.startsWith('ranked after')).map(s => `${s.id}${s.why.replace(/^ranked after \S+/, '')}`).join(', ');
  const next = choice.skipped.filter(s => s.why.startsWith('ranked after')).map(s => s.id)
    .filter(id => candidates.some(c => c.id === id && !c.host && !c.accounts.length));
  return { door: relay ? 'relay' : 'native', agent: relay ? backendOf(choice.provider)! : agentOf(choice.provider)!, route: choice.id.replace(RELAY, ''), payer: choice.provider,
    model: choice.model, account: relay ? null : choice.account, pace: choice.pace ?? null, ...(relay ? { relayUrl } : {}), ...(ask.capsule ? { next } : {}),
    why: [lead, choice.why, reasons ? `skipped: ${reasons}` : null, later ? `ranked after: ${later}` : null].filter(Boolean).join(' | ') };
}

const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
/** The shell setup and test that ask a vendor CLI whether it is signed in (body-login.yaml `probe`). Without its login file the answer is
 *  no at once: agy with no login waits a minute for a browser. */
export function bodySigninTest(spec: BodySpec): { readonly setup: readonly string[]; readonly test: string } {
  const dirs = [...new Set((spec.binCandidates ?? []).map(p => p.replace(/\/[^/]+$/, '').replace(/^~/, '$HOME')))];
  return {
    setup: [...(dirs.length ? [`export PATH="${dirs.join(':')}:$PATH"`] : []), ...(spec.envUnset.length ? [`unset ${spec.envUnset.join(' ')}`] : [])],
    test: (spec.tokenFile ? `[ -e "${spec.tokenFile.replace(/^~/, '$HOME')}" ] && ` : '') + `{ ${spec.probe.map(cmd => `{ out=$(${cmd} </dev/null 2>&1) && printf '%s' "$out" | grep -Eiq ${quote(spec.probeOkPattern)}${
      spec.probeFailPattern ? ` && ! printf '%s' "$out" | grep -Eiq ${quote(spec.probeFailPattern)}` : ''}; }`).join(' || ')}; }`,
  };
}
/** One script: binary → sign-in → `eln mission run` accepts the agent. Only a fixed word leaves the host. PATH = the mission's own, plus
 *  the policy's declared places for that binary (the mission resolves them the same way). */
export function missionAgentProbe(agent: string, spec: BodySpec, pathEnv: string): string {
  const { setup, test } = bodySigninTest(spec);
  return [pathEnv, ...setup,
    `if ! command -v ${quote(spec.bin)} >/dev/null 2>&1; then echo missing`,
    `elif ! { ${test}; }; then echo signed-out`,
    `elif ! eln mission --usage 2>/dev/null | grep -Eq -- ${quote(`--agent ([a-z-]+[|])*${agent}([^a-z-]|$)`)}; then echo no-door`,
    'else echo ready; fi'].join('\n');
}
const PROBE_WHY: Readonly<Record<string, string>> = { missing: 'binary not installed', 'signed-out': 'not signed in', 'no-door': 'eln mission has no such agent' };
/** Pure: the probe's answer → null (ready) or the reason. Silence is never «ready». */
export function missionAgentVerdict(host: string, answer: string | null): string | null {
  const word = answer?.trim().split('\n').at(-1) ?? '';
  return word === 'ready' ? null : `${PROBE_WHY[word] ?? 'readiness probe did not answer'} on ${host}`;
}

/** Pure: may this host think on a key plan (no CLI login to probe)? Only the owner's live lease of that key to it says so. */
export function keyLeaseVerdict(host: string, provider: string, rows: readonly Pick<StaticLeaseRecord, 'id' | 'target' | 'targetType' | 'expiresAt' | 'issuedAt' | 'revokedAt'>[], nowMs: number): string | null {
  const last = rows.filter(r => r.id === provider && r.targetType === 'host' && r.target === host.toLowerCase()).sort((a, b) => Date.parse(a.issuedAt) - Date.parse(b.issuedAt)).pop();
  return last && !last.revokedAt && Date.parse(last.expiresAt) > nowMs ? null : `no live ${provider} key lease on ${host}`;
}
/** Live: HQ reads its own key cache, every other host the lease ledger (names and times only — never a key). */
export function keyReady(host: string, provider: string, here: string): string | null {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { readStaticLeaseRecords } = require('../../secret/static-lease.js') as typeof import('../../secret/static-lease.js');
    const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
    const { keyFromCacheOrEnv } = require('../../config.js') as typeof import('../../config.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const rows = readStaticLeaseRecords(getElanousConfigDir());
    const own = host === here ? rows.find(r => r.id === provider)?.envName : undefined;
    return own && keyFromCacheOrEnv(own) ? null : keyLeaseVerdict(host, provider, rows, Date.now());
  } catch { return `the key lease ledger could not be read for ${host}`; }
}

/** Live: the relay backends of llm/mix.yaml hq_relay.order that are enabled, with the usage provider each burns. */
export function liveRelayBackends(door: Door): { id: string; provider: string; route: string }[] {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { policy } = (require('../../llm/brain-relay/policy.js') as typeof import('../../llm/brain-relay/policy.js')).liveRelayPolicy();
  const { usageOf } = require('../brain-door/index.js') as typeof import('../brain-door/index.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const own = door.policy().policy;
  return own && policy.enabled ? policy.order.map(id => policy.backends[id]!).filter(b => b.enabled).map(b => ({ id: b.id, provider: usageOf(own, b.payer.split(':')[0]!), route: b.route })) : [];
}

/** The next HQ relay session for a turn whose brain had no room: the brain door's order and reasons, only over the relay's own brains. */
export function nextRelayBrain(tried: readonly { id: string; why: string }[],
  door: Door = (require('../brain-door/index.js') as typeof import('../brain-door/index.js')).liveBrainDoor(), relays: readonly { id: string; provider: string; route?: string }[] = liveRelayBackends(door), host?: string, open?: readonly string[]): { id: string; why: string } | null { // eslint-disable-line @typescript-eslint/no-require-imports
  const { policy } = door.policy();
  if (!policy) return null;
  // The relay picks the account itself, by the same account policy the door judges here — so an account route stands for the relay's
  // brain when that account is allowed and has room, and an account the policy bans never opens it.
  // Match each relay backend by its actual catalog route (model and quota pool), not provider alone, so a full pool never passes under another pool's name.
  const candidates = door.candidatesFor(MISSION_ROLE).flatMap((c): BrainCandidate[] => {
    if (c.unresolved) return [];
    return relays.flatMap((r): BrainCandidate[] => {
      if (r.provider !== c.provider || open && !open.includes(r.id)) return [];
      const actual = r.route ? catalogCandidate(policy, r.route) : null;
      if (actual && (actual.model !== c.model || (actual.pool ?? null) !== (c.pool ?? null))) return [];
      return [{ ...c, relayOnly: false, id: r.id, route: r.route ?? c.route ?? c.id, ...(actual ? { model: actual.model, pool: actual.pool } : {}) }];
    });
  });
  const choice = door.ask({ role: MISSION_ROLE, ...(host ? { host } : {}), candidates, tried: tried.map(t => ({ id: t.id, error: t.why })), quiet: true });
  return choice.ok ? { id: choice.id, why: choice.why } : null;
}
