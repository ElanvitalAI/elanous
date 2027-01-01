// HAND-SPAWN-CLI PR2 — the GUARDIAN tick of hand convergence (graphs/triggers/hand-converge.yaml · recipe hand-converge-tick).
// Live wiring only: the plan and the moves are src/kit/hand-spawn/converge.ts; spawn / stop are the kit's own spawnLive / stopHand.
// Writes {stateRoot}/loop-agents/guardian/hand-converge.json (GUARDIAN KPI hands_gap) and appends the managed ledger
// {stateRoot}/hand-spawn/managed.jsonl (the hands this door opened — the only ones it may close).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { planHandSupply, type SupplyFacts } from './supply.js';
import { parse } from 'yaml';
import { distinctPanes, handCandidates, liveHosts, observePlacement, rankHands, type Pressure } from './placement.js';
import { sampleBrains, type BrainHealth } from './spawn-health.js';
import { loadHandsModels, resolveModel, HAND_SPAWN_POLICY_FILE, parseHandSpawnPolicy, readHandSpawnDoc, matchesHand, openCellOf } from './index.js';
import { parseConvergePolicy, runConverge, managedFrom, type ConvergeDeps, type LiveHand } from './converge.js';
import { startedHere } from '../../version/node-script.js';

export function managedLedgerPath(stateRoot: string): string { return join(stateRoot, 'hand-spawn', 'managed.jsonl'); }
export function convergeSnapshotPath(stateRoot: string): string { return join(stateRoot, 'loop-agents', 'guardian', 'hand-converge.json'); }

function readManaged(path: string): Array<{ event: string; seat: string; host?: string }> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as { event: string; seat: string }]; } catch { return []; } });
}

interface TickIo extends Pick<ConvergeDeps, 'desired' | 'spawn' | 'stop' | 'openCell'> {
  spotRoot?: string;
  supply?: SupplyFacts;
  weights?: ConvergeDeps['weights'];
  hosts?: typeof liveHosts;
  ps?(host: string): string;
  stateRoot: string;
  healthRoot: string;
  now(): number;
  panes(): Promise<readonly LiveHand[] | null>;
  federation: { read(): string | null };
}

async function reclaimedSpots(root?: string) {
  const { seatStateRoot } = await import('../../seat/seat-identity.js');
  const { resRoot } = await import('../../res-graphs/burst.js');
  const { loadFleet } = await import('../../res-graphs/spot-workers.js');
  return loadFleet(root ?? resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())).workers
    .filter(w => !w.fixed && (w.state === 'gone' || w.state === 'retired')).map(w => w.host);
}

export async function runHandConvergeTick(io?: TickIo) {
  const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
  const stateRoot = io?.stateRoot ?? elanousStateRoot();
  const doc = readHandSpawnDoc(HAND_SPAWN_POLICY_FILE);
  const policy = parseConvergePolicy(doc);
  const spawnPolicy = parseHandSpawnPolicy(doc);
  const live = await import('./live.js');
  const remote = io ? undefined : await live.liveSpawnDeps({ log: () => {} });
  const deps = io ?? remote!;
  const ledger = managedLedgerPath(stateRoot);
  const out = convergeSnapshotPath(stateRoot);
  const facts = io ? io.hosts?.() ?? [] : liveHosts();
  // Only an explicit terminal fleet row can release a missing hand. A failed census is not a reclaim.
  const reclaimed = new Set(io && !io.spotRoot ? [] : await reclaimedSpots(io?.spotRoot));
  const candidates = handCandidates(facts.filter(f => !reclaimed.has(f.host)), undefined, stateRoot);
  const desired = (io?.desired ?? (() => { try { return (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).phaseValue('GUARDIAN', policy.knob, policy.desiredDefault); } catch { return policy.desiredDefault; } }))();
  const panesBefore = await deps.panes();
  const initial = panesBefore ? distinctPanes(panesBefore).filter(p => matchesHand(p.seat, spawnPolicy.hostCap.match)) : null;
  const stop = io?.stop ?? (async (seat: string) => live.stopHand({ seat }, spawnPolicy, remote!));
  const record: ConvergeDeps['record'] = row => {
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, JSON.stringify({ at: new Date(deps.now()).toISOString(), by: 'GUARDIAN:hand-converge', ...row }) + '\n');
  };
  const harvested: string[] = [];
  const harvestFailed: string[] = [];
  if (initial && reclaimed.size) {
    const latest = new Map(readManaged(ledger).map(row => [row.seat, row]));
    for (const [seat, row] of latest) {
      if (row.event !== 'spawned' || !row.host || !reclaimed.has(row.host) || initial.some(p => p.seat === seat)) continue;
      if (remote && !remote.registry.rows().some(r => r.address === seat && r.host === row.host)) continue;
      const result = await stop(seat);
      if (result.outcome !== 'stopped') { harvestFailed.push(result.line); continue; }
      record({ event: 'stopped', seat, host: row.host });
      harvested.push(seat);
    }
  }
  const supply = planHandSupply(stateRoot, policy.models, desired, initial, deps.federation.read(), deps.now(), io?.supply);
  const snapshot = await runConverge(policy, {
    desired: () => desired,
    live: async () => initial,
    managed: () => managedFrom(readManaged(ledger)),
    openCell: io?.openCell ?? ((seat) => openCellOf(remote!.workEvents(deps.now() - 7 * 24 * 3_600_000), seat)),
    hosts: () => candidates.eligible,
    order: (hosts: readonly string[], placed: readonly LiveHand[]) => {
      const { ranked, refused } = rankHands(hosts, facts, placed, spawnPolicy.hostCap, deps.now());
      return { hosts: ranked.map(r => r.host), refused: [...candidates.refused, ...refused] };
    },
    weights: (!supply.reason && io?.weights) || (() => {
      const next = supply.expires && deps.now() < supply.expires ? supply.queue.shift() : undefined;
      return next ? { [next]: 1 } : {};
    }),
    spawn: io?.spawn ?? (async (host, model) => {
      try { const r = await live.spawnLive({ host, model, account: supply.accounts[model], claimWaitMin: policy.claimWaitMin }); return { outcome: r.outcome, ...(r.seat ? { seat: r.seat } : {}), line: r.line }; }
      catch (e) { return { outcome: 'failed', line: e instanceof Error ? e.message : String(e) }; }
    }),
    stop,
    record,
    now: () => new Date(deps.now()),
  });
  // Sample after moves, so a repaired brain clears the alarm on this tick.
  const panes = await deps.panes();
  const now = deps.now();
  let brains: Record<string, BrainHealth> = {};
  try { brains = observeBrains(deps.healthRoot!, out, panes, deps.federation.read(), now, doc); }
  catch (error) { if (!supply.reason) throw error; }
  let previous: Pressure[] = [];
  try { previous = JSON.parse(readFileSync(out, 'utf8')).pressure ?? []; } catch { /* no continuous observation */ }
  const placement = observePlacement(panes, facts, spawnPolicy.hostCap, now, previous, host => {
    if (io) return io.ps?.(host) ?? '';
    const result = remote!.run([...live.SSH, '--', host, 'ps -Ao pid=,ppid=,pcpu=']);
    return result.status === 0 ? result.stdout : '';
  });
  const handHosts = panes && distinctPanes(panes).filter(p => matchesHand(p.seat, spawnPolicy.hostCap.match)).map(p => p.host);
  const snap = { ...snapshot, ...(supply.reason ? { refused: [...snapshot.refused, supply.reason] } : {}), ...placement, handHosts, harvested, harvestFailed, at: new Date(now).toISOString(), brains };
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(snap, null, 2)}\n`); renameSync(tmp, out);
  return snap;
}

export function observeBrains(root: string, out: string, panes: readonly { seat: string }[] | null, federation: string | null, now: number,
  doc = parse(readFileSync(HAND_SPAWN_POLICY_FILE, 'utf8'))) {
  const spawnPolicy = parseHandSpawnPolicy(doc);
  let seats: Record<string, { runtime?: string; model?: string }> | undefined;
  try { seats = parse(federation ?? '')?.seats; } catch { /* incomplete inventory is unknown */ }
  const models = loadHandsModels();
  const counts: Record<string, number | null> = {};
  const liveSeats = panes?.filter(p => matchesHand(p.seat, spawnPolicy.hostCap.match)).map(p => seats?.[p.seat]);
  for (const word of Object.keys(spawnPolicy.models)) {
    const plan = resolveModel(word, spawnPolicy, models);
    const count = liveSeats?.filter(s => s?.runtime === plan.runtime && s.model === plan.modelId).length;
    counts[word] = count || (seats && liveSeats && liveSeats.every(s => s?.runtime && s.model) ? 0 : null);
  }
  const minutes = doc.converge.zero_hand_minutes;
  if (!Number.isFinite(minutes)) throw new Error('Invalid converge.zero_hand_minutes');
  const windowMs = Math.max(1, Math.min(24 * 60, minutes)) * 60_000;
  let previous: { at: string; brains: Record<string, BrainHealth> } | undefined;
  try { previous = JSON.parse(readFileSync(out, 'utf8')); } catch { /* first or unreadable sample */ }
  return sampleBrains(root, counts, now, windowMs, previous);
}

if (startedHere(import.meta)) {
  runHandConvergeTick().then(
    (s) => console.log(JSON.stringify({ outcome: 'ok', desired: s.desired, live: s.live, gap: s.gap, spawned: s.spawned, stopped: s.stopped, refused: s.refused.length, line: s.why })),
    (e) => { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; },
  );
}
