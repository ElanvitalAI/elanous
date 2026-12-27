import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raise as incidentRaise, readIncidents, resolve as incidentResolve, type IncidentIo } from '../../../kit/incident/index.js';
import { evaluatePredicate, parsePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { loadLeases, requestLease, updateLease } from '../../../res-graphs/burst.js';
import { runNode, type NodeContext, type NodeDeps } from '../../../res-graphs/res-nodes.js';
import { loadDrainStopPolicy } from '../../../res-graphs/vm-actuator-one.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MIN = 60_000;

interface GraphTriggerDoc {
  graph_id: string;
  entry_node: string;
  terminal_nodes: string[];
  nodes: Array<{ node_id: string; recipe?: string; input?: Record<string, unknown> }>;
  edges: Array<{ from: string; on: string; map: Record<string, string> }>;
}

function loadBurstLeaseGraph(): GraphTriggerDoc {
  return readGraphFile(join(REPO, 'graphs', 'triggers', 'res-burst-lease.yaml')) as GraphTriggerDoc;
}

function recipeCommand(recipe: string | undefined): string {
  if (!recipe?.startsWith('cmd:res-')) throw new Error(`unexpected recipe: ${String(recipe)}`);
  return recipe.slice('cmd:res-'.length);
}

function walkBurstLeaseGraph(
  graph: GraphTriggerDoc,
  runId: string,
  seat: string,
  state: string,
  deps: NodeDeps,
): string[] {
  const edgeMap = new Map<string, Record<string, string>>();
  for (const e of graph.edges) edgeMap.set(e.from, e.map);
  const nodeMap = new Map(graph.nodes.map(n => [n.node_id, n]));
  const terminal = new Set(graph.terminal_nodes);
  const trace: string[] = [];
  let nodeId = graph.entry_node;
  for (let i = 0; i < 20 && !terminal.has(nodeId); i++) {
    const spec = nodeMap.get(nodeId);
    if (!spec) throw new Error(`unknown node ${nodeId}`);
    const cmd = recipeCommand(spec.recipe);
    const ctx: NodeContext = {
      graphId: graph.graph_id,
      runId,
      input: { window: `w-${runId}`, stage: 'live', vars: { seatState: seat, stateRoot: state } },
      nodeInput: spec.input,
    };
    const out = runNode(cmd, ctx, deps);
    trace.push(`${nodeId}=${out.outcome}`);
    nodeId = edgeMap.get(nodeId)?.[out.outcome] ?? 'failed';
  }
  trace.push(nodeId);
  return trace;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BURST-DRAIN-STUCK-HOST-BLOCKS-REST',
  title: 'A burst host whose stop repeatedly fails backs off and escalates once to its owner so subsequent leases drain cleanly',
  async run(ctx) {
    const graph = loadBurstLeaseGraph();
    const policy = loadDrainStopPolicy();
    const incidentPolicy = loadIncidentPolicy().policy!;
    const base = join(ctx.universeRoot, `burst-drain-${ctx.seed}`);
    const seat = join(base, 'seat-state');
    const state = join(base, 'state');
    const resRoot = join(seat, 'RES', 'graph-state');
    mkdirSync(resRoot, { recursive: true });
    mkdirSync(state, { recursive: true });

    let clock = Date.parse('2026-12-20T00:00:00Z');
    const stuckHost = `sim-stuck-${ctx.seed}`;
    const healthyHost = `sim-healthy-${ctx.seed}`;
    const mails: string[] = [];
    const stopCalls: string[] = [];
    let nullExitMode = false;

    const io: IncidentIo = {
      stateRoot: state,
      policy: incidentPolicy,
      notify: n => { mails.push(`${n.to}:${n.key}`); },
    };

    const deps: NodeDeps = {
      now: () => new Date(clock),
      burstHosts: () => [stuckHost, healthyHost],
      stepdownHold: () => null,
      actuate: (step, host) => {
        if (step === 'inflight') return { status: 0, stdout: '0\n', stderr: '' };
        if (step === 'stop') {
          stopCalls.push(host);
          if (host === stuckHost) {
            return nullExitMode
              ? { status: null, stdout: '', stderr: 'stop timed out (sim)' }
              : { status: 1, stdout: '', stderr: '[cloud-vm] stop failed (sim)' };
          }
          return { status: 0, stdout: '[cloud-vm] stop confirmed state=stopped\n', stderr: '' };
        }
        return { status: 0, stdout: '{"ok":true}\n', stderr: '' };
      },
      incident: {
        raise: (input, now) => incidentRaise(io, input, now).outcome,
        resolve: (key, why, now) => (incidentResolve(io, key, { by: `graph:${graph.graph_id}`, why }, now) ? 'resolved' : 'none'),
      },
    };

    // Seed two active leases whose TTL has expired: stuckHost first, healthyHost second.
    const stuckLease = requestLease(resRoot, { host: stuckHost, ttlMin: 30, reason: 'sim-stuck', requester: 'OP' }, new Date(clock));
    updateLease(resRoot, stuckLease.id, {
      state: 'active',
      startedAt: new Date(clock).toISOString(),
      endsAt: new Date(clock + 30 * MIN).toISOString(),
    });
    const healthyLease = requestLease(resRoot, { host: healthyHost, ttlMin: 30, reason: 'sim-healthy', requester: 'OP' }, new Date(clock + MIN));
    updateLease(resRoot, healthyLease.id, {
      state: 'active',
      startedAt: new Date(clock + MIN).toISOString(),
      endsAt: new Date(clock + 31 * MIN).toISOString(),
    });

    clock += 40 * MIN; // both leases are past TTL

    const probes: ConditionProbes = {
      now: () => new Date(clock),
      watch: async () => null,
      mtimeMs: () => null,
      readJson: () => undefined,
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 0,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => null,
    };
    const expand = (s: string) => s.replaceAll('{seatState}', seat).replaceAll('{stateRoot}', state);
    const duePred = parsePredicate({ kind: 'res', check: 'lease-due' });

    // Run consecutive ticks up to maxAttempts: stuckHost fails stop and escalates once on the threshold attempt.
    for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
      const cond = await evaluatePredicate(duePred, probes, { expand, sinceIso: new Date(clock).toISOString() });
      if (!cond.met) return simWorldFailure(JSON.stringify(cond), `expected lease-due met before attempt ${attempt}`);
      if (attempt === policy.maxAttempts) nullExitMode = true; // also verify null/unknown exit is treated as failure
      const trace = walkBurstLeaseGraph(graph, `tick-${attempt}`, seat, state, deps);
      nullExitMode = false;
      if (trace.at(-1) !== 'failed') {
        return simWorldFailure(JSON.stringify(trace), `expected stuckHost attempt ${attempt} to fail`);
      }
      clock += 5 * MIN;
    }

    if (mails.length !== 1 || mails[0] !== `${policy.incident.owner}:burst-drain-stuck:${stuckLease.id}`) {
      return simWorldFailure(JSON.stringify(mails), 'expected exactly 1 owner notification for stuck lease');
    }

    // Next tick: stuckHost is in backoff/deprioritized, so healthyHost MUST be picked and stopped!
    const condHealthy = await evaluatePredicate(duePred, probes, { expand, sinceIso: new Date(clock).toISOString() });
    if (!condHealthy.met) return simWorldFailure(JSON.stringify(condHealthy), 'expected healthyHost lease-due met');
    const healthyTrace = walkBurstLeaseGraph(graph, 'tick-healthy', seat, state, deps);
    if (healthyTrace.at(-1) !== 'done') {
      return simWorldFailure(JSON.stringify(healthyTrace), 'expected healthyHost drain to succeed while stuckHost is backed off');
    }

    const leasesAfterHealthy = loadLeases(resRoot);
    const healthyRow = leasesAfterHealthy.find(l => l.id === healthyLease.id);
    const stuckRow = leasesAfterHealthy.find(l => l.id === stuckLease.id);
    if (healthyRow?.state !== 'stopped') {
      return simWorldFailure(JSON.stringify(healthyRow), 'expected healthyHost lease to be stopped');
    }
    if (stuckRow?.state !== 'draining' || stuckRow.stopFailures !== policy.maxAttempts || !stuckRow.stopEscalatedAt) {
      return simWorldFailure(JSON.stringify(stuckRow), 'expected stuckHost lease to stay draining with recorded failures and escalation');
    }

    // While still inside backoff_min and with no other due leases, lease-due predicate is quiet (no spin).
    const condQuiet = await evaluatePredicate(duePred, probes, { expand, sinceIso: new Date(clock).toISOString() });
    if (condQuiet.met) return simWorldFailure(JSON.stringify(condQuiet), 'expected lease-due quiet during backoff');

    // Advance past backoff_min: stuckHost retries once, still fails, and owner is NOT notified a second time.
    clock += (policy.backoffMin + 1) * MIN;
    const condRetry = await evaluatePredicate(duePred, probes, { expand, sinceIso: new Date(clock).toISOString() });
    if (!condRetry.met) return simWorldFailure(JSON.stringify(condRetry), 'expected stuckHost retry after backoff');
    const retryTrace = walkBurstLeaseGraph(graph, 'tick-retry', seat, state, deps);
    if (retryTrace.at(-1) !== 'failed') {
      return simWorldFailure(JSON.stringify(retryTrace), 'expected stuckHost retry to fail');
    }
    if (mails.length !== 1) {
      return simWorldFailure(JSON.stringify(mails), 'expected owner to be notified only once across retries');
    }

    // Verify about-to-do receipts and incident state.
    const receiptsPath = join(resRoot, 'receipts.jsonl');
    const receiptsText = existsSync(receiptsPath) ? readFileSync(receiptsPath, 'utf8') : '';
    if (!receiptsText.includes('"kind":"lease-stop-attempt"') || !receiptsText.includes('"kind":"lease-stop-escalating"')) {
      return simWorldFailure(receiptsText, 'missing about-to-do receipts (lease-stop-attempt / lease-stop-escalating)');
    }
    const openIncidents = readIncidents(io).filter(i => i.state !== 'resolved');
    if (openIncidents.length !== 1 || openIncidents[0]?.key !== `burst-drain-stuck:${stuckLease.id}`) {
      return simWorldFailure(JSON.stringify(openIncidents), 'expected 1 open incident for stuck lease');
    }

    ctx.recorder.event('sup:burst-drain-stuck-host-blocks-rest', {
      seed: ctx.seed,
      stopCalls,
      mails,
      healthyState: healthyRow.state,
      stuckState: stuckRow.state,
      stuckFailures: stuckRow.stopFailures,
    });

    return { ok: true };
  },
},
  recoveryScene('MAIN-RED-WAVE-669', 'no-door'),
  recoveryScene('MAIN-RED-WAVE-669-CRASH', 'crash'),
];

function recoveryScene(id: string, mode: 'no-door' | 'crash'): SimWorldScenario {
  return {
    id,
    title: mode === 'no-door' ? 'Retry escalation after the incident door returns' : 'Resolve by lease key after a crash before the marker',
    async run(ctx) {
      const graph = loadBurstLeaseGraph();
      const policy = loadDrainStopPolicy();
      const seat = join(ctx.universeRoot, id, 'seat');
      const stateRoot = join(ctx.universeRoot, id, 'state');
      const root = join(seat, 'RES', 'graph-state');
      mkdirSync(root, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      const round = loadLeases(root).length;
      let clock = Date.UTC(2026, 11, 20 + round);
      const { id: leaseId } = requestLease(root, {
        host: `sim-recovery-${ctx.seed}`, ttlMin: 30, reason: id, requester: 'OP',
      }, new Date(clock));
      updateLease(root, leaseId, { state: 'draining', stopFailures: policy.maxAttempts - 1 });
      const key = `burst-drain-stuck:${leaseId}`;
      const mail: string[] = [];
      const io: IncidentIo = { stateRoot, policy: loadIncidentPolicy().policy!, notify: n => { mail.push(n.key); } };
      const lease = () => loadLeases(root).find(l => l.id === leaseId);
      const incidents = () => readIncidents(io).filter(i => i.key === key);
      const crash = new Error('interrupted after durable raise');
      let stops = 0;
      let raises = 0;
      const tick = (phase: 'first' | 'restore' | 'repeat' | 'success' | 'idle') => {
        clock += (policy.backoffMin + 1) * MIN;
        return walkBurstLeaseGraph(graph, `recovery-${round}-${phase}`, seat, stateRoot, {
          now: () => new Date(clock), stepdownHold: () => null, burstHosts: () => [],
          actuate: step => {
            if (step === 'inflight') return { status: 0, stdout: '0', stderr: '' };
            if (step !== 'stop') throw new Error(`unexpected step ${step}`);
            stops++;
            return phase === 'success' ? { status: 0, stdout: 'stopped', stderr: '' }
              : { status: 1, stdout: '', stderr: 'simulated stop failure' };
          },
          incident: phase === 'first' && mode === 'no-door' ? null : {
            raise(input, now) {
              raises++;
              const result = incidentRaise(io, input, now);
              if (phase === 'first' && mode === 'crash' && result.outcome === 'opened') throw crash;
              return result.outcome;
            },
            resolve: (k, why, now) => incidentResolve(io, k, { by: graph.graph_id, why }, now) ? 'resolved' : 'none',
          },
        });
      };
      const snapshot = () => JSON.stringify({ lease: lease(), incidents: incidents(), mail, stops, raises });
      let interrupted = false;
      let first: string[] = [];
      try { first = tick('first'); }
      catch (err) { if (err !== crash) throw err; interrupted = true; }
      const before = lease();
      if (before?.state !== 'draining' || before.stopFailures !== policy.maxAttempts || before.stopEscalatedAt) {
        return simWorldFailure(snapshot(), 'failure must persist without an escalation marker');
      }
      let failedEscalation: string | undefined;
      if (mode === 'no-door') {
        const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line) as { lease?: string; incident?: string; kind?: string });
        failedEscalation = receipts.find(r => r.lease === leaseId && r.kind === 'lease-stop-escalation-failed')?.incident;
        if (!first.includes('stop=fail') || incidents().length || failedEscalation !== 'no-door') {
          return simWorldFailure(JSON.stringify({ first, receipts }), 'missing failed escalation evidence');
        }
        if (!tick('restore').includes('stop=fail') || lease()?.stopEscalatedAt !== new Date(clock).toISOString()
          || !tick('repeat').includes('stop=fail')) return simWorldFailure(snapshot(), 'expected escalation on restored door');
      } else if (!interrupted) return simWorldFailure(snapshot(), 'did not interrupt after opening');
      const open = incidents();
      if (open.length !== 1 || open[0]?.state === 'resolved' || mail.length !== 1 || mail[0] !== key || raises !== 1) {
        return simWorldFailure(snapshot(), 'expected one open incident and one notification');
      }
      const success = tick('success');
      const idle = tick('idle');
      const closed = incidents();
      if (!success.includes('stop=ok') || success.at(-1) !== 'done' || !idle.includes('route=none')
        || lease()?.state !== 'stopped' || closed.length !== 1 || closed[0]?.state !== 'resolved'
        || stops !== (mode === 'crash' ? 2 : 4) || mail.length !== 1) {
        return simWorldFailure(snapshot(), 'successful retry must close exactly that incident and leave no stop due');
      }
      ctx.recorder.event('sup:drain-recovery', { mode, interrupted, failedEscalation, key, stops, raises, first, success, idle });
      return { ok: true };
    },
  };
}
