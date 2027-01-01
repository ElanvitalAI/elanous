// OP-PULSE live probes — every value comes from an existing ledger/CLI and fails open to «?» (never read as zero):
//   schedule      release-schedule listSchedules()
//   cells         checklist listChecklist(current version) — green/h = cells turned green in the last hour (updatedAt)
//   hands         seat/hand-pool-live liveHandPool() — per home space: hands · idle hands
//   blocked       steward/space/cell-block openBlocks(cell-blocks.jsonl)
//   judge queue   release-loop/green-triage triageGreen() judge rows (age = cell updatedAt)
//   landed/h      git log origin/main --since (squash subjects «(#N)»)
//   budget        budget/unified-usage collectUnifiedUsage() — codex/openrouter rows
//   crown mails   msg store listCreatedBetween(since, now)
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousCliArgv, installedBin } from '../instance/cli-bin.js';
import { median, type PulseMeasure, type SpaceMeasure } from './op-pulse.js';
import type { PulseExtra, PulseProbes } from './op-pulse-run.js';
import type { BurstLaunch, BurstLane } from './op-pulse-burst.js';
import type { BurstActuatorPolicy, BurstActuators, BurstUnit } from './op-pulse-burst-actuate.js';
import { appendSpotLaunchRequest, coalesceSpotLaunchRequests, readSpotLaunchRequests, spotLaunchRequestId } from '../kit/res-organs/world-rows-live.js';
import { UNBOUNDED, type StepBudget } from './step-budget.js';

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 80);
const HOUR = 3_600_000;

function landedSince(sinceMs: number, cwd: string): Set<number> | null {
  const out = spawnSync('git', ['-C', cwd, 'log', 'origin/main', `--since=${new Date(sinceMs).toISOString()}`, '--format=%s'], { encoding: 'utf8', timeout: 20_000 });
  if (out.status !== 0) return null;
  const prs = new Set<number>();
  for (const line of out.stdout.split('\n')) { const m = /\(#(\d+)\)\s*$/u.exec(line); if (m) prs.add(Number(m[1])); }
  return prs;
}

/** One hand-pool read per pulse process (the measure and the throughput controller both read it — one federated pane list). */
type HandPoolRead = () => Promise<import('../seat/hand-pool.js').HandPoolEntry[]>;
function sharedHandPool(): HandPoolRead {
  let once: Promise<import('../seat/hand-pool.js').HandPoolEntry[]> | null = null;
  return () => (once ??= (async () => (await import('../seat/hand-pool-live.js')).liveHandPool({ now: Date.now() }))());
}

/** One `git fetch origin main` per repo per pulse process (the controller runs first and must count fresh lands). */
type FetchOnce = (cwd: string, budget: StepBudget, unmeasured: string[]) => void;
function sharedFetch(): FetchOnce {
  const done = new Set<string>();
  return (cwd, budget, unmeasured) => {
    if (!cwd || done.has(cwd)) return;
    if (budget.skip('git fetch', unmeasured)) return;
    done.add(cwd);
    // Source: one fetch per pulse so landed/h is current · clamped to the step budget left (a slow remote never eats the kill).
    spawnSync('git', ['-C', cwd, 'fetch', '-q', 'origin', 'main'], { timeout: budget.timeout(30_000) });
  };
}

/** The pulse graph's measure step: the live probes plus the OP next-action planner's live snapshot and actuators.
 *  OP-PULSE-MEASURE-WRITER: `budget` = the step's soft deadline (graph YAML) · `throughputBudget` = the verdict row's share
 *  (the controller runs first) · both absent = unbounded (`eln pulse` CLI). */
export function livePulseProbesWithPlanner(roots: { stateRoot: string; seatState: string }, opts: { budget?: StepBudget; throughputBudget?: StepBudget } = {}): PulseProbes {
  const handPool = sharedHandPool(); const fetchOnce = sharedFetch();
  const probes = livePulseProbes({ ...(opts.budget ? { budget: opts.budget } : {}), handPool, fetchOnce });
  let queue: BurstQueue | undefined;
  return {
    ...probes,
    async measure(now) {
      queue = undefined;
      const { measure, extra } = await probes.measure(now);
      if (!(opts.budget ?? UNBOUNDED).skip('burst queues', measure.unmeasured)) {
        try { queue = await readBurstQueue(roots, now); }
        catch (e) { measure.unmeasured.push(`burst queues(${short(e)})`); }
      }
      return { measure, extra: { ...extra, gateWaitMin: queue?.gateWaitMin ?? null, landQueue: queue?.landQueue ?? null } };
    },
    nextActionState: async (now: Date) => (await import('./op-next-action-live.js')).liveNextActionState(roots, now),
    nextActuators: () => (require('./op-next-action-live.js') as typeof import('./op-next-action-live.js')).liveNextActuators(roots),
    throughput: async (now: Date, stage: string) => {
      const tp = await import('./throughput-controller-live.js');
      const repo = tp.resolveDevRepoRoot();
      if (repo) fetchOnce(repo, opts.throughputBudget ?? UNBOUNDED, []);
      const r = await tp.runThroughputLive(roots, now, stage, { ...(opts.throughputBudget ? { budget: opts.throughputBudget } : {}), handPool });
      return { block: r.block, head: r.head };
    },
    // OP-WORLD-LENS — the world card rides the brief (computed fresh · cache refreshed · Δ against OP's last turn, not advanced).
    worldCard: async (now: Date) => (await import('../op-world/world-lens.js')).freshLensLines('OP', now),
    // BURST-ACTUATOR-WIRED — the lane doors a live burst launches through (els new · eln hosts start · els close).
    burstActuators: (policy: BurstActuatorPolicy) => liveBurstActuators(policy, { ...roots, queue }),
  };
}

type BurstRoots = { stateRoot: string; seatState: string };
interface BurstQueue {
  readonly pregates: readonly { pr: number; head: string; sinceMin: number }[];
  readonly gateWaitMin: number | null;
  readonly landQueue: number | null;
}

/** One local read of the train's most recent queue and the shared open-PR snapshot. An old head or any same-head
 * receipt leaves the supply path to the train's existing repair/re-home rules. */
export async function readBurstQueue(roots: BurstRoots, now: Date, target?: import('../kit/gh-governor/open-pr-snapshot.js').SnapshotTarget): Promise<BurstQueue> {
  const { liveGhGovernorPolicy } = await import('../kit/gh-governor/index.js');
  const { readOpenPrSnapshotFile } = await import('../kit/gh-governor/open-pr-snapshot.js');
  const { liveLandRepo } = await import('../land-graph/land-repo.js');
  const { landHome } = await import('../land-graph/land-graph.js');
  const { readLandLedger } = await import('./throughput-controller-live.js');
  const { findSameHeadPregateReceipt } = await import('../kit/receipt/index.js');
  const maxAgeSec = liveGhGovernorPolicy()?.snapshot.staleMaxSec;
  const fresh = (at: number) => maxAgeSec !== undefined && at <= +now && +now - at <= maxAgeSec * 1000;
  const tick = (() => {
    try { return JSON.parse(readFileSync(join(landHome(roots.stateRoot), 'last-tick.json'), 'utf8')) as { at: string; mode: string; readyNotLanded?: number }; }
    catch { return null; }
  })();
  const landQueue = tick?.mode === 'live' && fresh(Date.parse(tick.at)) && Number.isSafeInteger(tick.readyNotLanded) && tick.readyNotLanded! >= 0
    ? tick.readyNotLanded! : null;
  const repo = target ?? liveLandRepo();
  const snapshot = repo.slug ? readOpenPrSnapshotFile(roots.stateRoot, repo) : null;
  if (!snapshot || !fresh(snapshot.fetchedAt)) return { pregates: [], gateWaitMin: null, landQueue };
  const heads = new Map(snapshot.prs.filter(p => p.state === 'OPEN' && p.isDraft === false && p.baseRefName === 'main' && !p.isCrossRepository)
    .map(p => [p.number, p.headRefOid]));
  const { awaiting, readFailed } = readLandLedger(roots.stateRoot, +now, heads);
  if (readFailed || !awaiting) return { pregates: [], gateWaitMin: null, landQueue };
  const pregates = awaiting.map(w => ({ ...w, head: heads.get(w.pr)! }))
    .filter(p => !findSameHeadPregateReceipt(roots.seatState, p.pr, p.head)
      && !findSameHeadPregateReceipt(roots.seatState, p.pr, p.head, { lane: 'PREGATE-RED' }))
    .sort((a, b) => b.sinceMin - a.sinceMin || a.pr - b.pr);
  return { pregates, gateWaitMin: median(pregates.map(p => p.sinceMin)), landQueue };
}

/** HAND-NAME-GENERAL — first-turn readback: a `work next` row for the launched seat at or after the launch (the tail of
 *  <instance>/steward/work-next.jsonl). undefined = the ledger is unreadable (never closes on unknown). */
export function liveFirstTurn(l: BurstLaunch): boolean | undefined {
  if (!l.host) return undefined;
  try {
    const { pullLedgerPath } = require('../steward/space/sources.js') as typeof import('../steward/space/sources.js');
    const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const { datedLedgerFiles } = require('../kit/audit-ledger/dated.js') as typeof import('../kit/audit-ledger/dated.js');
    const files = datedLedgerFiles(pullLedgerPath(effectiveInstanceRoot()));
    if (!files.length) return undefined;
    return files.some(file => firstTurnIn(readTail(file), l));
  } catch { return undefined; }
}

/** Pure: does the work-next ledger text carry a row of `l.host` at or after `l.at`? */
export function firstTurnIn(ledgerText: string, l: Pick<BurstLaunch, 'host' | 'at'>): boolean {
  const since = Date.parse(l.at); const seat = (l.host ?? '').toUpperCase();
  return ledgerText.split('\n').some((line) => {
    if (!line.includes(seat)) return false;
    try { const row = JSON.parse(line) as { seat?: string; at?: string }; return (row.seat ?? '').toUpperCase() === seat && Date.parse(row.at ?? '') >= since; } catch { return false; }
  });
}

function readTail(path: string): string {
  const size = statSync(path).size;
  const want = Math.min(size, TAIL_BYTES);
  const fd = openSync(path, 'r');
  try { const buf = Buffer.alloc(want); readSync(fd, buf, 0, want, size - want); return buf.toString('utf8'); } finally { closeSync(fd); }
}
// Source: work-next.jsonl grows ~7 MB/day (11-29: 23,020 rows); the last 4 MB cover the readback window many times over.
const TAIL_BYTES = 4 * 1024 * 1024;

/** Close one burst launch by its exact id — existing commands only; a lane without one throws (kept as closeFailed). */
export async function liveBurstCloser(l: BurstLaunch): Promise<void> {
  if (l.lane === 'hands' || l.lane === 'remote') {
    // `els pane close` — there is no top-level `els close` (11-29: every hand-pool close failed «too many arguments for 'side'»).
    const r = spawnSync(installedBin('els'), ['pane', 'close', l.id], { encoding: 'utf8', timeout: 30_000 }); // Source: one exact pane close per launch · absolute els (cron PATH)
    if (r.status !== 0) throw new Error(`els close ${l.id} exit ${r.status}: ${String(r.stderr).trim().slice(0, 120)}`);
    return;
  }
  if (l.lane === 'ta' || l.lane === 'review') return; // A harness/review child ends on its own; nothing to kill (in-flight work finishes).
  // TODO(OP-PULSE-BURST-VM-STOP): no `eln hosts stop` yet — the receipt lists the VM so OP stops it by hand.
  throw new Error(`${l.lane} ${l.id}: no stop command wired — stop it by hand`);
}

/** The placement with its hosts from the ledgers: remote = world registry hosts for hand placement (HQ excluded, registry
 *  order) that els/hosts.json registers · HQ ssh name = the registry's HQ host. No host is named in code or YAML. */
async function handPlacement(p: { localMax: number; remoteMax: number }): Promise<{ localMax: number; remoteMax: number; remoteHosts: string[]; hqSsh: string }> {
  try {
    const { hostsFor, hqHosts } = await import('../kit/resource-facts/route.js');
    const { loadHostRegistry, elsHostsPath } = await import('../els/hosts.js');
    const { elanousStateRoot } = await import('../autopilot/state-paths.js');
    const hq = hqHosts();
    const els = new Set(loadHostRegistry(elsHostsPath(elanousStateRoot())).hosts.map((h) => h.name));
    const remoteHosts = hostsFor('hand-placement', { exclude: hq }).filter((h) => els.has(h));
    // No HQ host in the registry = no way back for a remote hand's mail: local only (local_max still caps it).
    return hq[0] ? { ...p, remoteHosts, hqSsh: hq[0] } : { ...p, remoteHosts: [], hqSsh: '' };
  } catch { return { ...p, remoteHosts: [], hqSsh: '' }; } // unread ledgers: local_max still holds, no remote tab
}

/** Live seats on every els host (federated `els ls`: seat or seats/<SEAT> cwd) ⊕ the hand pool's quarantined seats. */
async function remotePlaces(now: Date): Promise<{ remoteLive?: ReadonlySet<string>; quarantined?: ReadonlySet<string> }> {
  const out: { remoteLive?: ReadonlySet<string>; quarantined?: ReadonlySet<string> } = {};
  try {
    const panes = await (await import('../els/federation-client.js')).federationPanesForPool();
    if (panes) {
      const { paneSeatOf } = await import('../seat/hand-pool-live.js');
      out.remoteLive = new Set(panes.filter((p) => (p as { state?: unknown }).state !== 'exited').map((p) => paneSeatOf(p as { seat?: unknown; cwd?: unknown })).filter((s): s is string => !!s));
    }
  } catch { /* unknown liveness */ }
  try {
    const scale = await import('../kit/hand-pool-scale/index.js');
    const { liveHandPoolScalePolicy } = await import('../kit/hand-pool-scale/live.js');
    const { readFacts } = await import('../fed-state/ledger.js');
    const policy = liveHandPoolScalePolicy();
    out.quarantined = scale.quarantinedSeats(readFacts({ since: new Date(now.getTime() - policy.quarantineH * 3_600_000) }).facts, now.getTime(), policy);
  } catch { /* no quarantine read */ }
  return out;
}

/** The hands lane's outside boundaries (els · the host ledgers · ssh/els new on the remote host · the seat registry · the supply
 *  pick) — absent = the live ones. A scene replaces only these and runs the real actuator (#47993 r1 [core scene=remote-actuator-supply]). */
export interface HandLanePorts {
  readonly stateRoot?: () => string;
  readonly elsList?: () => Promise<Awaited<ReturnType<typeof import('../cli/seat-cli.js').liveElsList>>>;
  readonly placement?: (p: { localMax: number; remoteMax: number }) => Promise<{ localMax: number; remoteMax: number; remoteHosts: string[]; hqSsh: string }>;
  readonly remotePlaces?: (now: Date) => Promise<{ remoteLive?: ReadonlySet<string>; quarantined?: ReadonlySet<string> }>;
  readonly newWorkHold?: (host: string) => string | null | undefined;
  readonly remoteRun?: import('../kit/remote-hand/index.js').RemoteHandDeps;
  readonly bindRemote?: typeof import('./msg-wake.js').bindRemoteSeatRow;
  readonly supply?: typeof import('../seat/hand-model-enforce.js').resolveHandSupplyModel;
}

/**
 * BRAIN-SUPPLIER-BYPASS (대표 12-18 18:2x «중앙 LLM 브레인 공급자가 앞에 있는 구조 … 안 지켜지고 있었다») — the remote hand launch
 * of the hands lane. S: every hand opens as a remote els tab (local_max 0) · C: that door opened a bare `eln`, so the hand ran the
 * remote host's own default brain (codex terra on msb1/minim5 · 28 of 29 live eln hands 12-18) and the opened row had no provider
 * (the day budget priced it at the lane rate). A: the brain comes from the implement supply pick (hands.yaml ⊕ mix.yaml pace ·
 * the same pick as a local `els seat` hand) and rides the eln argv · the unit names its provider · no pick or a failed pick =
 * the launch is REFUSED with the reason (r1 ② — never the host default, never an unpriced hand).
 */
export function launchRemoteHandOnSupply(
  input: { seat: string; host: string; ws: string; seatsRoot: string; hqSsh: string; elsBin: string; timeoutSec: number },
  deps: {
    supply: (seat: string) => { readonly provider: string; readonly model: string } | null;
    open: (input: { seat: string; host: string; ws: string; seatsRoot: string; hqSsh: string; elsBin: string; timeoutSec: number; provider: string; model: string }) => { address: string; pane: string };
  },
): { unit: BurstUnit; address: string } | { refused: string } {
  let supply: { readonly provider: string; readonly model: string } | null;
  try { supply = deps.supply(input.seat); } catch (e) { return { refused: `no brain supply — pick failed: ${short(e)}` }; }
  if (!supply) return { refused: 'no brain supply — the implement pick returned none (every subscription and credit route refused)' };
  const made = deps.open({ ...input, provider: supply.provider, model: supply.model });
  const id = made.address.startsWith(`${input.host}:`) ? made.address : `${input.host}:${made.address}`;
  return { unit: { id, host: input.seat, provider: supply.provider }, address: made.address };
}

/**
 * The live doors (graphs/policies/burst-actuators.yaml `lanes`):
 *   hands (els-new)     a federation hand seat with no live pane (hand pool «no-pane», in the burst scope) gets one pane:
 *                       els new --ws <home> --cwd <seat-state root>/../<seats_dir>/<SEAT> --title <SEAT> -- <command…> → the pane id is the unit id
 *   vm (hosts-start)    eln hosts start <host> for the first registry burst host (paidHostsFor) the burst has not started — planScale reaches this
 *                       only when local/LAN are full, the forecast misses and the cloud budget (or a CEO card) covers it
 */
export function liveBurstActuators(policy: BurstActuatorPolicy, options?: (BurstRoots & { queue: BurstQueue | undefined }) | {
  paidHostsFor: typeof import('../kit/resource-facts/route.js').paidHostsFor;
  newWorkHold: typeof import('../kit/resource-facts/route.js').newWorkHold;
  start: (host: string, timeoutMs: number) => { status: number | null };
}, handPorts?: HandLanePorts): BurstActuators {
  const ports = options && 'paidHostsFor' in options ? options : undefined;
  const input = options && 'stateRoot' in options ? options : undefined;
  const up: BurstActuators['up'] = {};
  const hands = policy.lanes.hands;
  if (hands.door === 'seat-open' && hands.seatsDir) {
    up.hands = async ({ count, now }) => {
      const { resolveSeatStateRoot, syncSeatRegistryFromEls } = await import('./msg-wake.js');
      const stateRoot = handPorts?.stateRoot?.() ?? resolveSeatStateRoot();
      const seatsRoot = join(dirname(stateRoot), hands.seatsDir!);
      const { liveElsList } = await import('../cli/seat-cli.js');
      const els = handPorts?.elsList ? await handPorts.elsList() : await liveElsList();
      if (!els) return { units: [], note: 'els unavailable — no live pane list, nothing launched' };
      const contract = await import('../kit/seat-area/contract.js');
      const inputs = contract.liveContractInputs({ seatStateRoot: stateRoot });
      const taken = new Set<string>([...inputs.bindings.flatMap((b) => [b.address, ...((b as { aliases?: string[] }).aliases ?? [])]), ...els.panes.map((p) => p.seat.toUpperCase())]);
      // Hands are one shared pool living in the home workspace (seat-roles.yaml hands.home_workspace) — the burst scope only
      // decides that the burst runs, not where a hand sits or which boards it pulls from.
      // REMOTE-HAND-TABS — remote places: the federated pane list (every host) ⊕ the hand pool's quarantine (fail-soft: unread =
      // unknown, every remote row keeps its place).
      const remote = hands.placement ? await (handPorts?.remotePlaces ?? remotePlaces)(now) : {};
      const place = hands.placement ? await (handPorts?.placement ?? handPlacement)(hands.placement) : undefined;
      const { picks, skipped, homeCreated } = contract.pickBurstHands({ bindings: inputs.bindings, policy: inputs.policy, live: els.panes, taken, workspaces: els.workspaces, count,
        ...(place ? { placement: place } : {}), ...remote });
      const { openSeat } = await import('../els/seat-open.js');
      const { requestEls } = await import('../els/client.js');
      const { elsSocketPath } = await import('../els/protocol.js');
      const units: BurstUnit[] = []; const failed: string[] = [...skipped]; const opened = new Set<string>();
      for (const p of picks) {
        if (p.host) {
          const hold = handPorts?.newWorkHold ? handPorts.newWorkHold(p.host) : (await import('../kit/resource-facts/route.js')).newWorkHold(p.host);
          if (hold) { failed.push(`${p.seat}@${p.host} (newWorkHold: ${hold})`); continue; }
        }
        if (p.mint || p.host) mkdirSync(join(seatsRoot, p.seat), { recursive: true });
        // REMOTE-HAND-TABS — over local_max the hand is a remote els tab: wrapper ⊕ `els new --host` ⊕ the registry row bound there.
        if (p.host && place) {
          try {
            const { openRemoteHand, remoteTargetOf } = await import('../kit/remote-hand/index.js');
            const { resolveHandSupplyModel } = await import('../seat/hand-model-enforce.js');
            const launched = launchRemoteHandOnSupply({ seat: p.seat, host: p.host, ws: inputs.policy.hands?.homeWorkspace ?? p.ws, seatsRoot, hqSsh: place.hqSsh, elsBin: installedBin('els'), timeoutSec: hands.timeoutSec! },
              { supply: (seat) => (handPorts?.supply ?? resolveHandSupplyModel)(seat, { root: dirname(stateRoot) }),
                open: (input) => (handPorts?.remoteRun ? openRemoteHand({ ...input, gateDomain: null }, handPorts.remoteRun) : openRemoteHand(input)) });
            if ('refused' in launched) { failed.push(`${p.seat}@${p.host} (${launched.refused})`); continue; }
            const { bindRemoteSeatRow } = await import('./msg-wake.js');
            (handPorts?.bindRemote ?? bindRemoteSeatRow)(p.seat, p.host, remoteTargetOf(launched.address, p.host), { seatStateRoot: stateRoot });
            units.push(launched.unit);
          } catch (e) { failed.push(`${p.seat}@${p.host} (${short(e)})`); }
          continue;
        }
        // The `els seat` door: runtime / launch command from the seat's registry row (default eln), the canonical seat folder.
        const r = await openSeat(p.seat, stateRoot, (request) => requestEls(elsSocketPath(), request, hands.timeoutSec! * 1000), { ws: p.ws });
        let pane: string | undefined; let provider: string | undefined;
        try {
          const made = r.exitCode === 0 ? JSON.parse(r.message) as { pane?: string; provider?: unknown } : undefined;
          pane = made?.pane; provider = typeof made?.provider === 'string' && made.provider ? made.provider : undefined;
        } catch { pane = undefined; }
        if (!pane) { failed.push(`${p.seat} (${r.message.slice(0, 80)})`); continue; }
        units.push({ id: pane, host: p.seat, ...(provider ? { provider } : {}) }); opened.add(p.seat);
      }
      // PR 3/3 — the registry follows the panes just opened (opt-in for the seats this door opened).
      if (opened.size) { const after = await liveElsList(); if (after) { try { syncSeatRegistryFromEls(after.panes, opened, { seatStateRoot: stateRoot }); } catch (e) { failed.push(`registry sync: ${short(e)}`); } } }
      // The home workspace did not exist: els made it on the first open (its id is now in the els journal).
      const made = homeCreated && units.length ? `home workspace ${inputs.policy.hands?.homeWorkspace} created` : '';
      const note = units.length < count || failed.length || made ? [made, units.length < count || failed.length ? `picked ${picks.length}/${count}${failed.length ? ` · skipped ${failed.join(', ')}` : ''}` : ''].filter(Boolean).join(' · ') : undefined;
      return { units, ...(note ? { note } : {}) };
    };
  }
  const vm = policy.lanes.vm;
  // The pulse and fleet conductor are demand doors only. They append a request
  // row; guardian-spot-workers is the only graph allowed to consume it and
  // launch a spot VM. This also coalesces simultaneous asks into one decision.
  const requestSpot = async (lane: BurstLane, count: number, now: Date, why: string): Promise<{ units: BurstUnit[]; note?: string }> => {
    const { resRoot } = await import('../res-graphs/burst.js');
    const root = resRoot(input?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? '');
    const at = now.toISOString();
    const until = new Date(now.getTime() + 30 * 60_000).toISOString();
    const source = lane === 'vm' ? 'op-pulse' : `op-pulse:${lane}`;
    appendSpotLaunchRequest(root, { id: spotLaunchRequestId(source, at), at, source, extra: count, why, until });
    const chosen = coalesceSpotLaunchRequests(readSpotLaunchRequests(root, now));
    return { units: chosen ? [{ id: chosen.id }] : [], note: 'spot request row written; guardian-spot-workers owns launch' };
  };
  if (policy.lanes.vm.door === 'hosts-start') {
    // A VM lane never starts a host here. The spot graph is the sole spot VM door.
    up.vm = ({ count, now }) => requestSpot('vm', count, now, 'OP burst VM capacity request');
  }
  if (policy.lanes.pregate.door === 'pregate-submit' && input) {
    up.pregate = async ({ count, now }) => {
      const { rehomeDesk } = await import('../land-graph/land-desk.js');
      const { rehomeOne } = await import('../land-graph/receipt-rehome.js');
      const { liveDeskStore, loadJobKinds } = await import('../kit/gate-desk/live.js');
      const store = liveDeskStore(input.stateRoot);
      const desk = rehomeDesk(store, loadJobKinds(), count, () => ({ stranded: false, why: 'burst only fills missing receipts' }), () => +now);
      const units: BurstUnit[] = [];
      let last = 'no current heads waiting for pregate';
      for (const { pr, head, sinceMin } of input.queue?.pregates ?? []) {
        const why = `burst pregate supply: #${pr} waiting ${sinceMin} min`;
        const result = rehomeOne(desk, pr, head, units.length, undefined, why);
        last = result.why;
        if (result.action === 'requested' && result.key) units.push({ id: result.key });
        if (units.length >= count) break;
      }
      return { units, note: units.length < count ? last : 'queued with GATE-DESK' };
    };
  }
  if (policy.lanes.land.door === 'land-wake' && input) {
    up.land = async ({ now }) => {
      if (!input.queue?.landQueue) return { units: [], note: 'no measured ready landing backlog' };
      const { parkedBellPath } = await import('../land-graph/land-graph.js');
      const bell = parkedBellPath(input.stateRoot);
      // The existing state-changed trigger consumes this continuation under its own cooldown and single-flight guard.
      const id = `land-wake:${now.toISOString()}`;
      mkdirSync(dirname(bell), { recursive: true });
      writeFileSync(bell, `${now.toISOString()} ${input.queue.landQueue} ${id}\n`);
      return { units: [{ id }], note: 'rang the land graph continuation bell' };
    };
  }
  return { up, close: liveBurstCloser, ...(hands.door === 'seat-open' ? { firstTurn: liveFirstTurn } : {}) };
}

export function livePulseProbes(opts: { budget?: StepBudget; handPool?: HandPoolRead; fetchOnce?: FetchOnce } = {}): PulseProbes {
  const stepB = opts.budget ?? UNBOUNDED; // not `budget`: measure() keeps its own `budget` rows (unified usage)
  const fetchOnce = opts.fetchOnce ?? sharedFetch();
  return {
    now: () => new Date(),
    localHour: (d) => d.getHours(),
    schedules() {
      try {
        const { listSchedules } = require('../release-loop/release-schedule.js') as typeof import('../release-loop/release-schedule.js');
        return listSchedules().map(s => ({ version: s.version, cutAt: s.cutAt, publishAt: s.publishAt ?? null }));
      } catch { return []; }
    },
    crownMails(sinceIso, now) {
      try {
        const { MsgStore, defaultMsgStorePath } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
        const store = new MsgStore(defaultMsgStorePath());
        try { return store.listCreatedBetween(sinceIso, new Date(now.getTime() + 1000).toISOString()).filter(m => m.crownDirective).map(m => ({ id: m.id, crownDirective: m.crownDirective ?? null, refs: m.refs ?? null, createdAt: m.createdAt })); }
        finally { store.close(); }
      } catch { return []; }
    },
    // OP-TURN-KPI-FIRST — the event-driven pulse: a KPI-drop incident opened since the last pulse (kit/kpi-drop · fail-open null).
    kpiEvent(lastPulseAt) {
      try {
        const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
        return (require('../kit/kpi-drop/live.js') as typeof import('../kit/kpi-drop/live.js')).kpiDropEventSince(effectiveInstanceRoot(), lastPulseAt);
      } catch { return null; }
    },
    async measure(now) {
      const unmeasured: string[] = [];
      const nowMs = now.getTime();
      const { repoRoot } = await import('../domains/schedule-registry.js');
      const cwd = repoRoot();
      fetchOnce(cwd, stepB, unmeasured);
      const landed1h = landedSince(nowMs - HOUR, cwd); const landed3h = landedSince(nowMs - 3 * HOUR, cwd);
      if (!landed1h) unmeasured.push('landed(git log)');
      let version: string | null = null;
      let items: import('../release-loop/checklist.js').ChecklistItem[] | null = null;
      try {
        const { resolveCurrentVersion } = await import('../ops-dashboard/current-version.js');
        const { listChecklist } = await import('../release-loop/checklist.js');
        const { releaseLedgerRoot } = await import('../instance/resolve.js');
        version = resolveCurrentVersion({ hqRoot: join(process.env.HOME ?? '', 'elanous-hq') }).version;
        items = listChecklist(version, releaseLedgerRoot()).items;
      } catch (e) { unmeasured.push(`checklist(${short(e)})`); }
      let pool: Awaited<ReturnType<typeof import('../seat/hand-pool-live.js').liveHandPool>> | null = null;
      try { if (!stepB.skip('hand-pool', unmeasured)) pool = opts.handPool ? await opts.handPool() : await (await import('../seat/hand-pool-live.js')).liveHandPool({ now: nowMs }); } catch (e) { unmeasured.push(`hand-pool(${short(e)})`); }
      const homeOf = new Map((pool ?? []).map(h => [h.seat.toUpperCase(), h.home.toUpperCase()] as const));
      const spaceOf = (owner: string | undefined): string | null => { const seat = (owner ?? '').split(/[/:\s]/u)[0]?.toUpperCase() ?? ''; return seat ? homeOf.get(seat) ?? seat : null; };
      let blocked: Map<string, number> | null = null;
      try {
        const { cellBlocksPath, openBlocks, readCellBlockRows } = await import('../steward/space/cell-block.js');
        const { effectiveInstanceRoot } = await import('../instance/resolve.js');
        if (version) { blocked = new Map(); for (const row of openBlocks(readCellBlockRows(cellBlocksPath(effectiveInstanceRoot())), version).values()) { const s = spaceOf(row.by) ?? '?'; blocked.set(s, (blocked.get(s) ?? 0) + 1); } }
      } catch (e) { unmeasured.push(`cell-blocks(${short(e)})`); }
      let judgeAges: number[] | null = null;
      try {
        if (version && items && !stepB.skip('judge-queue', unmeasured)) {
          const { createDiskReceiptProbe, isVerifiedSignable, PREGATE_GREEN_DIR, readGreenTriageSources, triageGreen } = await import('../release-loop/green-triage.js');
          const { existsSync, readdirSync } = await import('node:fs');
          const lanes = existsSync(PREGATE_GREEN_DIR) ? readdirSync(PREGATE_GREEN_DIR) : [];
          const triage = triageGreen(version, items, readGreenTriageSources({ greenLanes: () => lanes, receiptProbe: createDiskReceiptProbe(PREGATE_GREEN_DIR) }));
          const updated = new Map(items.map(i => [i.id, Date.parse(i.updatedAt)] as const));
          const verifiedRows = triage.rows.judge.filter(r => !r.readiness || isVerifiedSignable(r.readiness));
          const unverifiedCount = triage.rows.judge.filter(r => r.readiness === 'unverified').length;
          if (unverifiedCount > 0) unmeasured.push(`judge-unverified(${unverifiedCount})`);
          judgeAges = verifiedRows.map(r => Math.max(0, (nowMs - (updated.get(r.id) ?? nowMs)) / 60_000));
        }
      } catch (e) { unmeasured.push(`judge-queue(${short(e)})`); }
      const budget: string[] = [];
      if (!stepB.skip('budget', unmeasured)) try {
        const { collectUnifiedUsage } = await import('../budget/unified-usage.js');
        const report = await collectUnifiedUsage();
        for (const r of report.rows) if (r.provider === 'codex' || r.provider === 'openrouter') budget.push(`${r.provider}:${r.accountName} ${JSON.stringify(r.subscription).slice(0, 60)}`);
      } catch (e) { unmeasured.push(`budget(${short(e)})`); }
      const { isSupplyReadyCell } = await import('../kit/supply-ready/index.js');
      const closedIds = new Set((items ?? []).filter(i => i.status === 'green' || i.status === 'done').map(i => i.id));
      const landedPrsBySpace = new Map<string, number>(); const greenBySpace = new Map<string, number>();
      const readyBySpace = new Map<string, number>(); const p0New: number[] = [];
      for (const i of items ?? []) {
        const s = spaceOf(i.owner) ?? 'POOL';
        const t = Date.parse(i.updatedAt);
        if (i.status === 'green' && nowMs - t <= HOUR) greenBySpace.set(s, (greenBySpace.get(s) ?? 0) + 1);
        if (isSupplyReadyCell({ ...i, coordinatorHeld: true }, { closed: closedIds })) readyBySpace.set(s, (readyBySpace.get(s) ?? 0) + 1);
        if (i.priority === 'P0' && nowMs - t <= HOUR) p0New.push(t);
        for (const m of (i.evidence ?? '').matchAll(/#(\d{3,6})\b/g)) if (landed1h?.has(Number(m[1]))) landedPrsBySpace.set(s, (landedPrsBySpace.get(s) ?? 0) + 1);
      }
      const spaces = new Set<string>([...(pool ?? []).map(h => h.home.toUpperCase()), ...readyBySpace.keys()]);
      const spaceRows: SpaceMeasure[] = [...spaces].sort().map(space => {
        const hands = pool ? pool.filter(h => h.home.toUpperCase() === space && h.state !== 'no-pane') : null;
        const ready = items ? readyBySpace.get(space) ?? 0 : null;
        return { space, landedPerH: landed1h ? landedPrsBySpace.get(space) ?? 0 : null, greenPerH: items ? greenBySpace.get(space) ?? 0 : null,
          hands: hands ? hands.length : null, idleWithWork: hands && ready !== null ? (ready > 0 ? hands.filter(h => h.state === 'idle').length : 0) : null,
          readyCells: ready, blockedCells: blocked ? blocked.get(space) ?? 0 : null };
      });
      const measure: PulseMeasure = { at: now.toISOString(), version, landedPerH: landed1h ? landed1h.size : null,
        greenPerH: items ? [...greenBySpace.values()].reduce((a, b) => a + b, 0) : null, judgeQueue: judgeAges ? judgeAges.length : null,
        judgeWaitMedianMin: judgeAges ? median(judgeAges) : null, budget, spaces: spaceRows, unmeasured,
        // WORLD-REGISTRY — every actor in one line (lease ledger); unread stays null, never «all well».
        world: stepB.skip('world', unmeasured) ? null : (await import('../resource-ledger/world-summary.js')).liveWorldDigest(now)?.line ?? null };
      const open = items ? items.filter(i => i.status !== 'green' && i.status !== 'done').length : null;
      const extra: PulseExtra = { landed3hPerH: landed3h ? landed3h.size / 3 : null, green3hPerH: null,
        readyBacklog: items ? [...readyBySpace.values()].reduce((a, b) => a + b, 0) : null, openInScope: open,
        // TODO(OP-PULSE-DEMAND-BASELINE): baseline P0/h and active CEO requirements need the requirement ledger reader; null = not a surge signal.
        demand: { newP0PerH: items ? p0New.length : null, baselineP0PerH: null, activeRequirements: null, readyBacklogGrowthPerH: null },
        // Queue pressure for the graph/CLI pulse is added by livePulseProbesWithPlanner.
        gateWaitMin: null, reviewWaitMin: null, landQueue: null };
      return { measure, extra };
    },
  };
}
