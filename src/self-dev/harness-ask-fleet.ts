import { spawnSync } from 'node:child_process';
import { markUrgent } from '../kit/dispatch/fleet-line.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchSlots, liveBatchHost, loadFleetBatchPolicy, placeRemoteBatch, type BatchHost, type FleetBatchPolicy } from '../worker/fleet-batch.js';
import { liveFleetIdentity, sameFleetHost, type FleetHqIdentity } from '../worker/fleet-hq.js';
import { liveWorkerCensus } from '../worker/census.js';
import type { WorkerFleet } from '../worker/fleet.js';
import type { AskedRow } from '../execution-loop/launch-gate.js';
import type { RunLedgerEntry } from '../self-implement/run-ledger.js';
import { contractFromDocument } from '../kit/goal-contract/index.js';
import { PrinciplesRefusedError, principlesDoor } from '../kit/principles-lint/live.js';

/** What the door of a mission (`eln mission run`, principles-lint @launch) says to this goal text, asked at headquarters before a server is.
 *  S: that door stands on the server. C (12-26): 11 goals of green-hands went to servers, were refused there, and came back with no cause.
 *  A: the same shipped lint, with the proofs read from main as the server's fresh checkout has them. null = the door takes it, or nobody can tell here
 *  (main cannot be read in `repo`): then the server answers as before. */
export function askLaunchDoor(goal: string, repo: string, mainRef = 'refs/remotes/origin/main', onUnreadable?: (reason: string) => void): string | null {
  const main = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${mainRef}^{commit}`], { encoding: 'utf8', timeout: 20_000 });
  if (main.status !== 0 || !main.stdout.trim()) {
    onUnreadable?.(`launch lint unreadable: ${mainRef} not found in ${repo}`);
    return null;
  }
  try { principlesDoor('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(goal), goalText: goal, repoRoot: repo, mainRef }, { warn: () => {} }); return null; }
  catch (e) {
    if (e instanceof PrinciplesRefusedError) return e.message.split('\n')[0]!.slice(0, 600); // not-policy: length of one refusal line in the run ledger
    onUnreadable?.(`launch lint threw: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
    return null;
  }
}

export async function submitAskFleet(input: {
  fleet: Pick<WorkerFleet, 'spawn'>; runId: string; goal: string; host: string; why: string;
  base?: string; seat?: string; correlation?: string; requestId?: string; terms?: import('../kit/fleet-conductor/ask-terms.js').AskTerms | null; append: (entry: RunLedgerEntry) => void;
  /** asked before anything is sent: a sentence = the door of a mission would refuse this goal (askLaunchDoor) */ door?: (goal: string, onUnreadable?: (reason: string) => void) => string | null;
  /** URGENT-IS-A-RULE-NOT-AN-ASK: the asker marks the goal urgent. A mark for DSP (its home `dspDir`), not a place: DSP's policy decides. */
  urgent?: { why: string; by: string; dspDir: string; now?: Date };
}) {
  const recordUnreadable = (reason: string) => {
    input.append({ runId: input.runId, event: 'fleet-lint-unreadable', data: { substrate: 'fleet', reason, ...(input.correlation !== undefined ? { correlation: input.correlation } : {}) } });
  };
  let no: string | null = null;
  try { no = input.door?.(input.goal, recordUnreadable) ?? null; }
  catch (e) { recordUnreadable(`launch lint threw: ${String((e as Error)?.message ?? e).slice(0, 300)}`); }
  if (no) {
    input.append({ runId: input.runId, event: 'fleet-refused', data: { substrate: 'fleet', host: null, reason: no, next: 'repair the contract of the goal and ask again',
      ...(input.correlation !== undefined ? { correlation: input.correlation } : {}) } });
    return { ok: false as const, refused: no, selection: null };
  }
  const result = await input.fleet.spawn({ target: 'child-harness', owner: input.seat ?? 'harness-ask', goal: input.goal,
    params: { askRunId: input.runId, askHost: input.host, ...(input.terms ? { terms: input.terms } : {}), ...(input.base !== undefined ? { base: input.base } : {}),
      ...(input.seat !== undefined ? { seat: input.seat } : {}), ...(input.correlation !== undefined ? { correlation: input.correlation } : {}), ...(input.requestId !== undefined ? { requestId: input.requestId } : {}) } });
  input.append({ runId: input.runId, event: result.ok ? 'fleet-submitted' : 'fleet-refused',
    data: { substrate: 'fleet', host: input.host, hostStatus: 'planned', why: input.why,
      ...(input.correlation !== undefined ? { correlation: input.correlation } : {}),
      ...(result.ok ? { workerId: result.workerId } : { reason: result.refused, next: 'check fleet conductor and retry' }) } });
  if (result.ok && input.urgent) markUrgent(input.urgent.dspDir, { id: result.workerId.replace(/^conductor:/u, '').replace(/#.*$/u, ''), by: input.urgent.by, why: input.urgent.why, at: (input.urgent.now ?? new Date()).toISOString() });
  return result;
}

/** A plan with no host is a refused run: one `fleet-refused` row (reason · next action) under a fresh run id — never a silent
 *  local fallback, and the operator can find it by run id like any submitted ask. */
export function recordAskFleetRefusal(input: { runId: string; why: string; correlation?: string; append: (entry: RunLedgerEntry) => void }): void {
  input.append({ runId: input.runId, event: 'fleet-refused', data: { substrate: 'fleet', host: null, reason: input.why, next: 'check worker census and retry',
    ...(input.correlation !== undefined ? { correlation: input.correlation } : {}) } });
}

export interface AskFleetPlanInput {
  readonly requested: 'local' | 'pod' | 'fleet';
  readonly host: BatchHost;
  readonly hqIdentity?: FleetHqIdentity;
  readonly hqHost: string | null;
  readonly byHost: Readonly<Record<string, { readonly idle: number; readonly working: number }>>;
  readonly policy: FleetBatchPolicy;
  /** The only hosts the fleet conductor places an ask goal on: its placement-purpose hosts spots included. The named host is the
   *  likely one, no tie: `nodePlace` takes whichever has room first. An empty set refuses every host. null = the facts could not be read (no filter). */
  readonly routable?: ReadonlySet<string> | null;
}

export type AskFleetPlan =
  | { readonly substrate: 'local' | 'pod' }
  | { readonly substrate: 'fleet'; readonly host: string | null; readonly why: string };

export async function liveAskFleetPlan(requested: 'local' | 'pod' | 'fleet'): Promise<AskFleetPlan> {
  if (requested === 'pod') return { substrate: 'pod' };
  const host = liveBatchHost();
  const identity = liveFleetIdentity(host.hostname);
  const common = { requested, host, hqHost: identity.hqHost, hqIdentity: identity.hqIdentity, policy: loadFleetBatchPolicy() };
  const initial = planAskFleet({ ...common, byHost: {} });
  if (initial.substrate !== 'fleet') return initial;
  const census = await liveWorkerCensus();
  const byHost = requested === 'fleet' ? census.kpi.byHost : Object.fromEntries(Object.entries(census.kpi.byHost).filter(([name]) => identity.remote(name)));
  return planAskFleet({ ...common, byHost, routable: liveConductorRoutableHosts() });
}

/** The conductor's placement hosts (resource-facts route purpose) · null = the facts could not be read. */
export function liveConductorRoutableHosts(): ReadonlySet<string> | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadFleetConductorPolicy } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
    const purpose = loadFleetConductorPolicy().placement.purpose;
    // an empty list is a fact (the conductor places nowhere → the plan refuses), not «unknown»; only a failed read is null
    return new Set(rf.isRoutePurpose(purpose) ? rf.hostsFor(purpose).map(shortName) : []);
  } catch { return null; }
}
const shortName = (host: string): string => host.trim().toLowerCase().split('.')[0]!;

export function planAskFleet(input: AskFleetPlanInput): AskFleetPlan {
  if (input.requested === 'pod') return { substrate: 'pod' };
  const short = (host: string) => host.trim().toLowerCase().split('.')[0];
  const onHq = input.hqIdentity === 'hq' || (!!input.hqHost && sameFleetHost(input.host.hostname, input.hqHost));
  const slots = batchSlots(input.host, input.policy);
  const overflow = input.requested === 'local' && input.policy.refuseLocalOnHq && onHq && slots.slots === 0;
  if (input.requested === 'local' && !overflow) return { substrate: 'local' };
  const remoteHosts = Object.fromEntries(Object.entries(input.byHost).filter(([name]) => (!input.hqHost || short(name) !== short(input.hqHost))
    && (!input.routable || input.routable.has(short(name)))));
  const placement = placeRemoteBatch(short(input.host.hostname), input.host.hostname, remoteHosts);
  const reason = overflow ? `HQ ${slots.limitedBy}: 0 slots` : 'explicit fleet';
  // The census only guesses who is idle. A server the conductor places on is enough to stand in the line for, also when the census has no name.
  const open = placement.mode === 'placed' ? undefined : [...input.routable ?? []].find(h => ![input.host.hostname, input.hqHost ?? ''].some(x => short(x) === short(h)));
  if (open) return { substrate: 'fleet', host: open, why: `${reason} · ${open} takes fleet work (the worker census names nobody)` };
  if (placement.mode !== 'placed') return { substrate: 'fleet', host: null,
    why: `${reason} · ${overflow && placement.mode === 'refused' ? placement.reason : (input.routable ? 'worker census names no conductor-routable host' : 'worker census names no other host')} · check worker census and retry` };
  return { substrate: 'fleet', host: placement.host, why: overflow ? `${reason} · ${placement.reason}` : `${reason} · remote candidate ${placement.host} (worker census)` };
}

/** The fleet's rows of one request. The goal's own `batch` is taken off when a body gives it back (12-24: 24 of 99 failed goals without a batch
 *  had one), so the batches are asked too, and the servers a goal was tried on. An unreadable ledger throws: the door then keeps its refusal. */
export function askedRowsOf(dir: string, requestId: string): AskedRow[] {
  const l = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; requestId?: string; batch?: string; pr?: number | null; attempts?: number; triedHosts?: string[] }>;
    batches: Record<string, { goals: string[]; state: string }> };
  const mine = Object.entries(l.goals).filter(([, g]) => g.requestId === requestId);
  const { withEnded } = require('../kit/fleet-conductor/ended-batches.js') as typeof import('../kit/fleet-conductor/ended-batches.js');
  const ran = new Set(Object.values(withEnded(dir, l.batches, { goals: new Set(mine.map(([id]) => id)) })).filter(b => b.state !== 'refused').flatMap(b => b.goals));
  return mine
    .map(([id, g]) => ({ status: g.status, started: ran.has(id) || !!g.batch || (g.attempts ?? 0) > 0 || (g.triedHosts?.length ?? 0) > 0, pr: g.pr ?? null }));
}
