// UPDATE-ALL-GRAPH: the `cmd:` node entry of graphs/triggers/els-update-all.yaml — `bun update-all-graph-node.ts <step>`.
// Live wiring only (the step logic is src/els/update-all-graph.ts): the graph context (run id · input) from the runner, the
// wave ledger in the instance state root, the rail ledger door (open/close one request row per run), the live engine ports
// from the CLI module, the incident ledger. Prints one {"outcome": …} JSON line for the runner's edge map.
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { join } from 'node:path';
import { retiredSeats } from '../nexus/world/guide/adapters/federation.js';
import { crownSeat, OP_ORGAN } from '../seat/director-seat.js';
import { readFileSync } from 'node:fs';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { closeRequest, openRequest, terminalOf } from '../kit/stage-ledger/rail.js';
import { liveActor, liveRailIo } from '../kit/stage-ledger/rail-live.js';
import { liveUpdateAllIncidentDoor } from './update-all-incident.js';
import { fileWaitingSinceIo } from './remote-waiting-since.js';
import { runUpdateAllStep, worldHostClasses, UPDATE_ALL_STEPS, type RailPort, type UpdateAllGraphInput, type UpdateAllStep } from './update-all-graph.js';
import { fileWaveIo } from './update-all-wave.js';
import { readSeatUpdateHold } from './seat-update-hold.js';
import { requestEls } from './client.js';
import { elsSocketPath } from './server.js';

const DOOR = 'graph els-update-all';

function graphContext(): { runId: string; input: UpdateAllGraphInput } {
  const path = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!path) throw new Error('ELANOUS_GRAPH_CONTEXT missing — run through the graph runner');
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { runId?: unknown; input?: unknown };
  if (typeof raw.runId !== 'string' || !raw.runId) throw new Error('graph context has no runId');
  const input = raw.input && typeof raw.input === 'object' && !Array.isArray(raw.input) ? raw.input as UpdateAllGraphInput : {};
  return { runId: raw.runId, input };
}

function liveRail(): RailPort {
  const { io, errors } = liveRailIo();
  return {
    open: (actor, target) => {
      if (!io) return { ok: false, reason: `rail ledger policy refused: ${errors.slice(0, 3).join(' · ')}`, incidentKey: null };
      const r = openRequest(io, { kind: 'update-all', door: DOOR, target, actor, why: process.env.ELANOUS_WHY ?? null, approval: process.env.ELANOUS_APPROVAL ?? null });
      return r.ok ? { ok: true, id: r.id } : { ok: false, reason: r.reason, incidentKey: r.incidentKey };
    },
    close: (id, actor, r) => { if (io) closeRequest(io, { id, kind: 'update-all', door: DOOR, actor }, r); },
  };
}

async function main(): Promise<void> {
  const step = process.argv[2] as UpdateAllStep;
  if (!UPDATE_ALL_STEPS.includes(step)) throw new Error(`unknown step ${String(step)} (one of ${UPDATE_ALL_STEPS.join(' · ')})`);
  const { runId, input } = graphContext();
  const stateRoot = elanousStateRoot();
  const { buildUpdateAllDeps } = await import('../cli/els-cli.js');
  const result = await runUpdateAllStep(step, {
    wave: fileWaveIo(stateRoot),
    now: () => new Date(),
    runId,
    input,
    liveActor: () => { const { io } = liveRailIo(); return io ? liveActor(io.policy, process.env, terminalOf()) : null; },
    rail: liveRail(),
    deps: (sender, o) => buildUpdateAllDeps({
      sender, approvedTarget: o.expectedDesired, preApproved: o.approved, onInstallStatus: o.onInstall,
      progress: message => process.stderr.write(`els update-all: ${message}\n`),
    }),
    incidents: liveUpdateAllIncidentDoor(stateRoot),
    hold: () => readSeatUpdateHold(stateRoot),
    waitingSince: fileWaitingSinceIo(stateRoot),
    // RAIL-UPDATE-ALL-PARTIAL-HOSTS ②: the same world eligibility the rail install uses (kit/stage-ledger worldRailEligible)
    // facts.hosts = the world's ACTIVE hosts (retired/removed are elsewhere) — eligible by the rail's rule, else deferred
    // r1b m2: facts that own no host row (no ledger · no policy → only source:'default' hosts) are «unreadable» → null = no filter,
    // never an empty map that would ghost every remote host
    worldHosts: () => worldHostClasses(resourceFacts()),
    registry: () => resourceFacts(),
    retiredSeats: () => {
      let text: string | null = null;
      try { text = readFileSync(join(stateRoot, 'federation.yaml'), 'utf8'); } catch { /* no explicit retirements */ }
      const seats = retiredSeats(text);
      // After the registry cutover the former console address names only the organ.
      if (crownSeat() !== OP_ORGAN) seats.add(OP_ORGAN);
      return seats;
    },
    log: line => process.stderr.write(`els update-all: ${line}\n`),
    baton: {
      status: async () => {
        const reply = await requestEls(elsSocketPath(), { op: 'baton', action: 'status' });
        if (reply.exitCode !== 0) throw new Error(reply.message);
        const lease = JSON.parse(reply.message) as { owner?: unknown; acting?: unknown } | null;
        return lease && typeof lease.owner === 'string' && typeof lease.acting === 'string' ? { owner: lease.owner, acting: lease.acting } : null;
      },
      giveBack: async memo => (await requestEls(elsSocketPath(), { op: 'baton', action: 'auto-return', handoff: memo })).exitCode === 0,
    },
  });
  process.stdout.write(`${JSON.stringify({ outcome: result.outcome, step, ...(result.detail ? { detail: result.detail } : {}) })}\n`);
}

if (import.meta.main) {
  main().catch(error => {
    process.stderr.write(`els update-all graph node: ${error instanceof Error ? error.message : String(error)}\n`);
    process.stdout.write(`${JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) })}\n`);
    process.exitCode = 1;
  });
}
