// kit/stage-ledger/rail live ports — rail.yaml ⊕ the instance state root ⊕ this machine's host key (host registry alias → key) ⊕
// the incident port (kit/incident · ladder starts at the rail owner). A rail.yaml that does not parse refuses the door
// (fail-closed: an install with no ledger shape is the bug this stage removes).
import { defaultHost, loadRailPolicy, projectRail, readRailRows, reconcileDeadRailRequests, resolveActor, terminalOf, throughDoor,
  type RailIo, type RailOutcome, type RailPolicy, type RailProjection, type RailRequestInput } from './rail.js';

/** An env map (process.env or a literal one in sims). */
export type RailEnv = Readonly<Record<string, string | undefined>>;
/** Seams for sims and tests: a fixed host · a captured incident port (the live one mails through the msg store) · the terminal. */
export interface RailSeams { readonly stateRoot?: string; readonly host?: string; readonly incident?: RailIo['incident']; readonly terminal?: { tty: boolean; user: string | null } }

export function liveHost(): string {
  try { return (require('../../resource-ledger/world-register.js') as typeof import('../../resource-ledger/world-register.js')).localWorldHost(); }
  catch { return defaultHost(); }
}

/** What this computer is called in the registry, when its operating system calls it something else. An unreadable name file adds no name. */
export function liveOwnNames(): string[] {
  try { return [(require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName()]; } catch { return []; }
}

export function liveStateRoot(): string {
  return (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();
}

/** The live rail io. Null = rail.yaml is refused (the caller refuses the door and says why). */
export function liveRailIo(opts: RailSeams = {}): { io: RailIo | null; errors: string[] } {
  const { policy, errors } = loadRailPolicy();
  if (!policy) return { io: null, errors };
  const stateRoot = opts.stateRoot ?? liveStateRoot();
  return { errors: [], io: { stateRoot, policy, host: opts.host ?? liveHost(),
    incident: opts.incident ?? ((i) => {
      const k = require('../incident/index.js') as typeof import('../incident/index.js');
      const live = require('../incident/live.js') as typeof import('../incident/live.js');
      const inc = live.liveIncidentIo(stateRoot, live.msgStoreMail('STAGE-LEDGER'));
      if (inc) k.raise(inc, { key: i.key, owner: i.owner, severity: i.severity, detail: i.detail, by: 'STAGE-LEDGER', refs: i.refs }, new Date());
    }) } };
}

/** The actor of this process (env names from rail.yaml · a terminal person when the YAML allows). */
export function liveActor(policy: RailPolicy, env: RailEnv = process.env, terminal: { tty: boolean; user: string | null } = terminalOf()): { actor: string; basis: string } | null {
  return resolveActor(policy, env, terminal);
}

/** One request through the rail door from this process: actor ⊕ reason (ELANOUS_WHY) ⊕ approval (ELANOUS_APPROVAL) from env.
 *  `fallbackActor` = the door's own actor when neither the caller, env nor a terminal names one (the scheduled `--auto` service
 *  installed before RAIL-ACTOR-LEDGER has no ELANOUS_ACTOR in its plist/unit — it must not be refused on every run). */
export async function liveRailDoor<T>(input: Omit<RailRequestInput, 'actor' | 'why' | 'approval'> & { actor?: string | null; why?: string | null; fallbackActor?: string | null },
  work: (id: string) => Promise<{ value: T; rc: number | null; detail?: string | null; target?: string | null; outcome?: RailOutcome;
    patchPaths?: readonly { host: string; patchPath: string }[]; isolatedHosts?: readonly import('./rail.js').RailIsolatedHost[]; failedHosts?: readonly import('./rail.js').RailFailedHost[]; oldScreens?: readonly import('./rail.js').RailOldScreen[]; brokenWork?: import('./rail-broken-work.js').InstallBrokenWork }>,
  opts: RailSeams & { env?: RailEnv; now?: () => Date } = {}): Promise<{ refused: true; reason: string; id: string | null; incidentKey: string | null } | { refused: false; id: string; value: T }> {
  const env = opts.env ?? process.env;
  const { io, errors } = liveRailIo(opts);
  if (!io) return { refused: true, reason: `rail ledger policy refused: ${errors.slice(0, 3).join(' · ')}`, id: null, incidentKey: null };
  const actor = input.actor ? { actor: input.actor, basis: 'caller' }
    : liveActor(io.policy, env, opts.terminal ?? terminalOf()) ?? (input.fallbackActor ? { actor: input.fallbackActor, basis: 'fallback' } : null);
  return throughDoor(io, { kind: input.kind, door: input.door, target: input.target ?? null, namedHosts: input.namedHosts, actor,
    why: input.why ?? env.ELANOUS_WHY ?? null, approval: env.ELANOUS_APPROVAL ?? null }, work, opts.now);
}

export function liveRailProjection(filter: { host?: string | null; localHost?: string } = {}, stateRoot: string = liveStateRoot()): RailProjection {
  reconcileDeadRailRequests(stateRoot, { localHost: filter.localHost ?? liveHost() });
  return projectRail(readRailRows(stateRoot), filter);
}
