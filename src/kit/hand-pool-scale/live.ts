// HAND-POOL-LEDGER-SCALE — the live deps of the hand pool usage view and its standing scale (kit/hand-pool-scale/index.ts).
// Reads: the fed-state ledger (work events ⊕ hand rows) · the hand pool view (src/seat/hand-pool-live.ts) · the policy
// (graphs/policies/burst-actuators.yaml hand_pool ⊕ lanes.hands) · the lane cost (graphs/triggers/op-pulse.rhythm.yaml).
// Doors (live stage only): the burst seat door (loops/op-pulse-live liveBurstActuators · up.hands) · its closer · its
// first-turn readback (liveFirstTurn) · one incident mail per anomaly window (msg store). Every write is a fed-state row.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { registryHostFor } from '../../resource-ledger/host-registry.js';
import type { CloudHostSnapshot } from '../../fleet/cloud-host-inventory.js';
import { activeReservations, liveReservations } from '../resource-facts/availability.js';
import { readWorldActors, resourceFacts } from '../resource-facts/facts.js';
import { loadHostTagSchema } from '../resource-facts/host-tags.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { readFacts, recordFact, type Fact } from '../../fed-state/ledger.js';
import { handUsageEvents } from '../../fed-state/work-event.js';
import { implSignalOf, stageSignals } from '../stage-slots/index.js';
import { liveImplSlots, readStageSignals, recordStageSignal, stageSignalsPath } from '../stage-slots/live.js';
import { carryOpenHands, HAND_POOL_SOURCE, parseHandPoolScalePolicy, poolKpiLine, tickFrom, usageSessions, type HandPoolScalePolicy, type ImplOpenLimit, type PoolHand, type PoolTick } from './index.js';
import type { HandPoolDoors } from './apply.js';
import { factsWithCarryover } from './carryover.js';
import { withOpsValues } from '../ops-values/live.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const handPoolPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'burst-actuators.yaml');
const rhythmPath = (root = repoRoot()): string => join(root, 'graphs', 'triggers', 'op-pulse.rhythm.yaml');
export const handPoolSnapshotPath = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'loop-agents', 'guardian', 'hand-pool.json');

/** OPS-VALUES-LEDGER-DOORS: the YAML default with the ledger overlay on top (`eln ops-value set burst-actuators.yaml#hand_pool.…`) —
 *  max_hands · min_hands · step and the daily budget move without a PR. */
export function liveHandPoolScalePolicy(path = handPoolPolicyPath(), stateRoot?: string): HandPoolScalePolicy {
  return parseHandPoolScalePolicy(withOpsValues('burst-actuators.yaml', parse(readFileSync(path, 'utf8')), { stateRoot }));
}

/** The hands lane $/hand-hour (op-pulse.rhythm.yaml burst.lanes.hands — the one cost figure). */
export async function liveHandCostPerHour(path = rhythmPath()): Promise<number> {
  const { loadRhythmAndBurst } = await import('../../loops/op-pulse-run.js');
  return loadRhythmAndBurst(path).burst.lanes.hands.costPerUnitHourUsd;
}

/**
 * HAND-BUDGET-PER-PROVIDER-COST — the provider an observed pane model (els ls) names, from the LLM catalog: a route name → its
 * provider · a credit route's own model_id (e.g. openrouter `openai/…`) → that route's provider · a bare model id / alias → its
 * routes' provider when they all agree, else its SUBSCRIPTION routes' first provider. An unknown name = undefined (the lane rate).
 * HAND-BUDGET-PROVIDER-ALIAS-MISCOUNT (12-18 18:2x): every live model (terra · luna · opus) also carries a credit route (class
 * code keys · anthropic API) → «two providers» = undefined → 54 subscription hands priced at the lane rate → $1743 «spent» ·
 * blocked budget · 착지 21→8/h with measured hand API spend 0. A credit route is a separate key the runtime only takes when
 * named (route name · its model_id) — a bare model id on a hand pane is its subscription CLI.
 */
export function catalogProviderOfModel(catalog?: import('../resource-facts/llm-catalog.js').LlmCatalog): (model: string) => string | undefined {
  const { loadLlmCatalog, resolveCatalog } = require('../resource-facts/llm-catalog.js') as typeof import('../resource-facts/llm-catalog.js');
  let cat = catalog;
  return (model) => {
    try {
      cat ??= loadLlmCatalog();
      const r = resolveCatalog(model, cat);
      if (r?.route) return r.route.provider;
      if (!r) {
        // A credit route's own wire id (openrouter `openai/gpt-…` · bedrock `global.anthropic.…`) names that billed route.
        const n = model.trim();
        for (const m of cat.models) for (const x of m.routes) if (x.modelId === n && x.modelId !== m.id) return x.provider;
        // `<provider>:<model>` (agy:claude-opus-5-5 · the seat model door's catalog id) → that provider when the catalog routes it.
        const [pfx, rest] = [n.slice(0, n.indexOf(':')), n.slice(n.indexOf(':') + 1)];
        if (pfx && rest && resolveCatalog(rest, cat)?.model.routes.some((x) => x.provider === pfx)) return pfx;
        return undefined;
      }
      const providers = new Set(r.model.routes.map((x) => x.provider));
      if (providers.size === 1) return [...providers][0];
      return r.model.routes.find((x) => x.billing === 'subscription')?.provider;
    } catch { return undefined; }
  };
}

/** Measure (read only): usage ⊕ KPIs ⊕ anomalies ⊕ the scale plan. */
export async function measureHandPool(opts: ImplOpenLimit & { now?: number; windowMin?: number; pool?: readonly PoolHand[]; ledger?: string; stateRoot?: string } = {}): Promise<PoolTick> {
  const now = opts.now ?? Date.now();
  const policy = liveHandPoolScalePolicy();
  // The ledger window = what the rules look back at: today (the day budget) · quarantine_h · the usage window.
  const d = new Date(now);
  const since = Math.min(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), now - policy.quarantineH * 3_600_000, now - (opts.windowMin ?? policy.lowUtilWindowMin) * 60_000);
  // DSP-TICK-READS-ONCE: only `hand` rows before the window are needed for carryover; the window itself uses the
  // reverse-tail / day-segment reader so measureHandPool never slurps the whole fed-state ledger into memory.
  const ledgerOpt = opts.ledger ? { path: opts.ledger } : {};
  const priorHands = readFacts({ until: new Date(since), only: { types: ['hand'] }, ...ledgerOpt }).facts;
  const recent = readFacts({ since: new Date(since), until: new Date(now + 1), ...ledgerOpt }).facts;
  const facts = [...carryOpenHands(priorHands, since), ...recent];
  const pool = opts.pool ?? await (await import('../../seat/hand-pool-live.js')).liveHandPool({ now });
  const implCap = opts.implCap !== undefined ? opts.implCap : (liveImplSlots({ now, ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}) })?.cap ?? null);
  return tickFrom({ now, ...(opts.windowMin !== undefined ? { windowMin: opts.windowMin } : {}), policy, costPerHandHourUsd: await liveHandCostPerHour(), facts, events: handUsageEvents(facts), pool, implCap,
    providerOfModel: catalogProviderOfModel() });
}

/** The live doors: the burst seat door (registry row runtime · HND home · next HAND-<nn>) · its closer · its first-turn
 *  readback · els for a pane id · the msg store (from the guardian's loop-agent seat) · the fed-state ledger. */
export async function liveHandPoolDoors(opts: { ledger?: string } = {}): Promise<HandPoolDoors> {
  const live = await import('../../loops/op-pulse-live.js');
  const { liveBurstActuatorPolicy } = await import('../../loops/op-pulse-burst-actuate.js');
  return {
    firstTurn: (o) => live.liveFirstTurn({ lane: 'hands', id: o.pane, host: o.seat, at: new Date(o.at).toISOString() }),
    async open(count, now) {
      const door = live.liveBurstActuators(liveBurstActuatorPolicy()).up.hands;
      if (!door) return { units: [], note: 'lanes.hands door 없음(burst-actuators.yaml) — 미배선' };
      const at = now.toISOString();
      const state = { id: `hand-pool-${at}`, status: 'active', goal: 'land', preset: null, scope: [], startedAt: at, until: at, by: 'loop:guardian', budgetUsd: 0, spentUsd: 0,
        cloudApprovedUsd: 0, levels: {}, lastChangeAt: {}, launches: [], baseline: { landed: null, green: null }, trigger: HAND_POOL_SOURCE, allIn: false } as unknown as Parameters<typeof door>[0]['state'];
      return door({ lane: 'hands', count, state, now });
    },
    close: (pane) => live.liveBurstCloser({ lane: 'hands', id: pane, at: new Date().toISOString() }),
    async paneOf(seat) {
      const { liveElsList } = await import('../../cli/seat-cli.js');
      return (await liveElsList())?.panes.find((p) => p.seat.toUpperCase() === seat)?.address;
    },
    postIncident(to, body) {
      const { LOOP_AGENT_SEATS, MsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = new MsgStore(defaultMsgStorePath());
      try { return store.post({ from: LOOP_AGENT_SEATS.guardian!, to, kind: 'incident', body }).id; } finally { store.close(); }
    },
    record: (f) => recordFact(f, opts.ledger),
  };
}


// Guardian's planner is synchronous. The census subprocess runs both existing bounded
// provider queries in parallel and uses the same inventory parser as reconciliation.
function handScaleCloudInventory(): CloudHostSnapshot | null {
  const modulePath = resolve(import.meta.dir, '../../fleet/cloud-host-inventory.ts');
  const code = `import { cloudHostInventory } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(await cloudHostInventory()));`;
  const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  return result.status === 0 ? JSON.parse(result.stdout) as CloudHostSnapshot : null;
}

/** Scale proposals require a ledger hand role, ready health and, for cloud hosts, a running instance. */
export function liveHandScaleHosts(now: Date, opts: { ledgerPath?: string; inventory?: () => CloudHostSnapshot | null } = {}): ReadonlySet<string> {
  const eligible = new Set<string>();
  try {
    const schema = loadHostTagSchema();
    const { actors } = readWorldActors(opts.ledgerPath, now);
    const ledgerHosts = new Map<string, NonNullable<typeof actors>[number]>();
    for (const actor of actors ?? []) {
      if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
      const host = actor.host ?? actor.id.replace(/^(host|vm):/u, '');
      // Use the registry's host row when both a host and a VM actor exist.
      if (!ledgerHosts.has(host) || actor.kind === 'host') ledgerHosts.set(host, actor);
    }
    const reservations = new Set(activeReservations(liveReservations(), now).map(r => r.host));
    const { hosts, retiredHosts } = resourceFacts({ now, fresh: true, allowFallback: false, tagSchema: schema, ...(opts.ledgerPath ? { ledgerPath: opts.ledgerPath } : {}) });
    const cloudCandidates = new Map<string, string | undefined>();
    for (const h of hosts) {
      const row = ledgerHosts.get(h.host)?.meta;
      const ledgerHand = (Array.isArray(row?.tags) && row.tags.includes('role:hand'))
        || (Array.isArray(row?.roles) && row.roles.includes('hand'));
      if (!ledgerHand || !h.tags?.includes('role:hand') || h.registryHealth !== 'ready'
        || h.hq || h.health === 'reserved' || h.health === 'unhealthy' || reservations.has(h.host.toLowerCase())) continue;
      const tagged = h.tags.find(t => t.startsWith('cloud:'))?.slice('cloud:'.length);
      const inferred = Object.entries(schema.reconcile.providerHostPrefixes).find(([prefix]) => h.host.startsWith(prefix))?.[1];
      const provider = tagged === 'local' ? inferred : tagged ?? inferred;
      if (provider || h.paid || h.preemptible || h.tags.some(t => t.startsWith('cloud-name:') || t === 'billing:spot')) {
        cloudCandidates.set(h.host, provider);
      } else eligible.add(h.host);
    }
    if (!cloudCandidates.size) return eligible;
    const snapshot = (opts.inventory ?? handScaleCloudInventory)();
    const measured = new Set<string>(snapshot?.providers.filter(p => p.status === 'measured').map(p => p.provider));
    const registry = [...hosts, ...(retiredHosts ?? [])];
    const matches = new Map<string, CloudHostSnapshot['hosts']>();
    for (const instance of snapshot?.hosts ?? []) {
      if (!measured.has(instance.provider) || !schema.reconcile.presentStates.includes(instance.state)) continue;
      const host = registryHostFor(instance, registry, schema);
      if (!host || !cloudCandidates.has(host)) continue;
      const provider = cloudCandidates.get(host);
      if (provider ? provider !== instance.provider : !schema.reconcile.providers.every(p => measured.has(p))) continue;
      const seen = matches.get(host) ?? [];
      seen.push(instance);
      matches.set(host, seen);
    }
    for (const [host, instances] of matches) {
      const [instance] = instances;
      if (instances.length === 1 && instance?.state === 'running' && !instance.protected
        && !schema.reconcile.ignoreNames.includes(instance.name)) eligible.add(host);
    }
    debug.log('hand-pool', 'hand-pool.scale-hosts', { eligible: [...eligible], cloudCandidates: [...cloudCandidates.keys()], measured: [...measured] });
  } catch (error) {
    debug.log('hand-pool', 'hand-pool.scale-hosts-unavailable', { error: String(error) });
  }
  return eligible;
}

/** The guardian's KPI source (agent.yaml kpis from: hand-pool.json). Atomic write; never throws. */
export function writeHandPoolSnapshot(tick: PoolTick, extra: { stage: string; actions: readonly string[] }, path = handPoolSnapshotPath()): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    // OUTCOME-CHECK-ONE (11-30 ⑥ ready/idle 19 with no scale act): the last tick that acted, carried across ticks — the
    // `outcome-kpi-breach-unacted` trigger reads its absence while the KPI is over the line.
    const prev = (() => { try { return (JSON.parse(readFileSync(path, 'utf8')) as { lastActedAt?: unknown }).lastActedAt; } catch { return undefined; } })();
    const lastActedAt = extra.actions.length ? tick.usage.at : typeof prev === 'string' ? prev : null;
    const body = { at: tick.usage.at, stage: extra.stage, line: poolKpiLine(tick.usage), kpi: tick.usage.kpi, waiting: tick.usage.waiting, lastActedAt,
      plan: { up: tick.plan.up, close: tick.plan.close, awaitingRelease: tick.plan.awaitingRelease, quarantined: tick.plan.quarantined, blocked: tick.plan.blocked ?? null, spentTodayUsd: tick.plan.spentTodayUsd, why: tick.plan.why },
      anomalies: tick.usage.anomalies, actions: extra.actions };
    writeFileSync(`${path}.tmp`, `${JSON.stringify(body, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return true;
  } catch { return false; }
}

/** DSP's demand signal row (signal only — the guardian's scale decides). Fail-open. */
export function recordDemandSignal(s: { ready: number; idle: number; hands: number; waitMinutes?: readonly number[] }, path?: string): boolean {
  return recordFact({ type: 'hand', state: 'demand', ready: s.ready, idle: s.idle, hands: s.hands, waitMinutes: s.waitMinutes, source: 'dsp' }, path);
}

/** STAGE-SLOTS-BY-PRESSURE (`impl` stage): emit one `impl` signal row per live hand-pool tick (fail-open). */
export function recordImplStageSignal(tick: PoolTick, actions: readonly string[], opts: { now?: number; stateRoot?: string } = {}): boolean {
  try {
    const now = opts.now ?? Date.parse(tick.usage.at);
    const sigPath = stageSignalsPath(opts.stateRoot);
    const prevRows = stageSignals(readStageSignals(sigPath), 'impl');
    const sinceMs = prevRows.at(-1)?.at ?? now - 5 * 60_000;
    const waiting = tick.usage.waiting.ready ?? 0;
    const cap = tick.implCap ?? tick.policy.step;
    const openedOk = actions.filter((a) => /^늘림 \S+ \(/u.test(a)).length;
    const endedOk = usageSessions(handUsageEvents(tick.facts), tick.facts)
      .filter((s) => s.end !== undefined && s.end > sinceMs && s.end <= now && (s.result === 'green' || s.result === 'pr' || s.result === 'done' || s.result === 'released')).length;
    const factFails = tick.facts.filter((f) => f.type === 'hand' && f.state === 'first-turn-failed' && Date.parse(f.ts) > sinceMs && Date.parse(f.ts) <= now).length;
    const actionFails = actions.filter((a) => /^격리 /u.test(a)).length;
    const firstTurnFail = Math.max(factFails, actionFails);
    const factStalls = tick.facts.filter((f) => f.type === 'hand' && f.state === 'incident' && f.kind === 'working-without-cell' && Date.parse(f.ts) > sinceMs && Date.parse(f.ts) <= now).length;
    const actionStalls = actions.filter((a) => /^Stall reported:/u.test(a)).length;
    const stall = Math.max(factStalls, actionStalls) + (tick.plan.up > 0 && openedOk === 0 ? 1 : 0);
    const refused: Record<string, number> = {};
    if (firstTurnFail > 0) refused['first-turn-fail'] = firstTurnFail;
    if (stall > 0) refused.stall = stall;
    const latestDemand = tick.facts.filter(f => f.type === 'hand' && f.state === 'demand' && Date.parse(f.ts) <= now)
      .reduce<Fact | undefined>((last, f) => !last || Date.parse(f.ts) > Date.parse(last.ts) ? f : last, undefined);
    const waitMinutes = latestDemand && Date.parse(latestDemand.ts) > sinceMs ? latestDemand.waitMinutes : undefined;
    return recordStageSignal({ ...implSignalOf({ waiting, cap, done: endedOk + openedOk, refused, waitMinutes }, new Date(now)), inflight: tick.usage.waiting.working }, { path: sigPath });
  } catch { return false; }
}
