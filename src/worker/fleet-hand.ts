// WORKER-UNIFY-V2 core · hand driver — a hand tab (els pane running eln · codex · claude · agy) as a fleet worker.
// Interactive tabs use els requests. Declared graph jobs use the managed hand capability and collect graph outputs.
// Tab operations: spawn = `new` (+ the goal queued with `do`) · send = `do` (delivered when the tab is
// idle — the mailbox) · steer = `send` (typed now) · collect = `read` (screen tail) · stop = `close`. The registry row is the
// one els writes for the pane (worker-<pane> · ELS-WORKER-LEDGER-LIVE) — the fleet adopts it, so a hand tab is one row
// whether a person, OP or a supervisor opened it.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createHandMissionCapabilityRegistry, type HandMissionCapabilityOptions } from '../graph-runner/capability-providers/hand-mission.js';
import type { GraphRunOptions } from '../graph-runner/runner-types.js';
import { fleetOrganWorkdir, type FleetOrganWorkdir } from './fleet-organ-workdir.js';
import { withContractEln } from './workdir-contract.js';
import type { ElsResult } from '../els/core.js';
import type { ElsRequest } from '../els/server.js';
import type { WorkerRow } from '../nexus/worker-registry/types.js';
import { fillRuntimeArgv, type FleetDriver, type FleetDriverCollect, type FleetDriverPolicy } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';

export type HandElsRequest = Extract<ElsRequest, { readonly op: 'new' | 'do' | 'send' | 'read' | 'close' }>;
/** One els request → its answer. Production: the els socket (elsSocketRequester) · test universe: an in-process core. */
export type HandElsRequester = (request: HandElsRequest) => Promise<Pick<ElsResult, 'exitCode' | 'message'>>;

/** The registry row id els writes for a pane — the same id as src/els/worker-ledger-live.ts paneWorkerId. */
export const handPaneWorkerId = (paneId: string): string => `worker-${paneId}`;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

async function ask(els: HandElsRequester, request: HandElsRequest): Promise<string> {
  const r = await els(request);
  if (r.exitCode !== 0) throw new Error(r.message);
  return r.message;
}

/** The last `lines` non-empty screen lines. */
export function screenTail(screen: string, lines: number): string {
  const rows = screen.split('\n').map((l) => l.trimEnd());
  while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  return rows.slice(-lines).join('\n');
}

/** The final output line of a stopped hand, bounded by the fleet's collection policy. */
export function handExitScreenReason(screen: string | undefined, policy: FleetDriverPolicy): string | undefined {
  return screenTail(screen?.trimEnd() ?? '', policy.collectTailLines).split('\n').at(-1)?.trim() || undefined;
}

/** A hand job passes params.graph and optional params.input. The host supplies the managed hand transport. */
export interface HandFleetGraphOptions {
  readonly hand: HandMissionCapabilityOptions;
  readonly runOptions?: Pick<GraphRunOptions, 'eventNow' | 'quiet' | 'routeGraphEvents'> & {
    readonly deps?: Omit<NonNullable<GraphRunOptions['deps']>, 'capabilityProviders'>;
  };
}

interface HandGraphRun {
  readonly abort: AbortController;
  settled?: Promise<void>;
  collected?: FleetDriverCollect;
}

function structuredOutput(output: unknown): unknown {
  if (typeof output !== 'string') return output;
  try { return JSON.parse(output) as unknown; } catch { return output; }
}

export function createHandFleetDriver(els: HandElsRequester, graph?: HandFleetGraphOptions): FleetDriver {
  const launches = new Map<string, FleetOrganWorkdir>();
  const unparsed = new Map<string, string>();
  const runs = new Map<string, HandGraphRun>();
  const capabilityProviders = graph && createHandMissionCapabilityRegistry(graph.hand);
  const graphRefPrefix = 'hand-graph:';
  function graphRun(ref: string): HandGraphRun | undefined {
    if (!ref.startsWith(graphRefPrefix)) return undefined;
    const run = runs.get(ref);
    if (!run) throw new Error(`Hand graph run ${ref} is owned by another fleet process`);
    return run;
  }
  return {
    id: 'hand',

    async spawn(input, policy: FleetDriverPolicy, emit, fleetPolicy) {
      const goal = input.goal ? buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy)) : null;
      const params = input.params ?? {};
      if (Object.hasOwn(params, 'graph')) {
        const path = text(params.graph);
        if (!path) throw new Error('a hand graph job needs a non-empty params.graph path');
        if (input.command) throw new Error('a hand graph job cannot take a shell command');
        if (!capabilityProviders) throw new Error('the fleet host has no managed hand transport');
        const extra = params.input ?? {};
        if (typeof extra !== 'object' || Array.isArray(extra)) throw new Error('params.input must be an object');
        const graphInput = { ...extra, ...(goal ? { task: goal, ask: goal } : {}) };
        const { runGraph } = await import('../graph-runner/runner.js');
        const runId = randomUUID();
        const ref = `${graphRefPrefix}${runId}`;
        const run: HandGraphRun = { abort: new AbortController() };
        const workdir = fleetOrganWorkdir(params.workdir, `hand-${runId}`);
        if (workdir) launches.set(ref, workdir);
        runs.set(ref, run);
        run.settled = runGraph(workdir ? resolve(workdir.contract.repo ?? workdir.cwd, path) : path, {
          ...graph?.runOptions,
          ...(workdir ? { workdir: workdir.contract } : {}),
          runId,
          input: graphInput,
          signal: run.abort.signal,
          deps: { ...graph?.runOptions?.deps, capabilityProviders },
        }).then(state => {
          const outputs = Object.fromEntries(state.nodes
            .filter(node => node.output !== undefined && !node.invalidatedByEvent)
            .map(node => [node.nodeId, structuredOutput(node.output)]));
          run.collected = {
            graph: { graphId: state.graphId, runId: state.runId, status: state.status, path: state.path, outputs },
            result: { ok: state.status === 'done' && !run.abort.signal.aborted, summary: state.reason ?? `Graph run ${state.status}` },
          };
        }).catch((error: unknown) => {
          run.collected = { result: { ok: false, summary: error instanceof Error ? error.message : String(error) } };
        }).finally(() => {
          const result = run.collected?.result;
          if (result) emit({ kind: 'result', ok: result.ok, summary: result.summary });
        });
        return { ref, registryId: ref, adopt: false };
      }
      const ws = text(params.ws);
      const legacyCwd = text(params.cwd);
      if (!ws || (!legacyCwd && params.workdir === undefined)) throw new Error('a hand tab needs params.ws and params.cwd');
      let command: readonly string[];
      if (input.command) command = ['sh', '-c', input.command];
      else {
        const runtime = text(params.runtime) ?? policy.defaultRuntime;
        const argv = runtime ? policy.runtimes[runtime] : undefined;
        if (!argv || argv.length === 0) throw new Error(`no hand runtime ${runtime ?? '(none)'} — known: ${Object.keys(policy.runtimes).join(' · ')}`);
        // {model} = params.model (the fleet validated it and refused a {model} runtime without one)
        command = fillRuntimeArgv(argv, { model: text(params.model) });
      }
      const title = text(params.title) ?? (input.cellId ? `${input.cellId}` : undefined);
      const workdir = fleetOrganWorkdir(params.workdir, `hand-${randomUUID()}`);
      const cwd = workdir?.cwd ?? legacyCwd!;
      const opened = await ask(els, { op: 'new', ws, cwd, command: workdir ? withContractEln(workdir.contract, command) : command,
        ...(workdir ? { workdir: workdir.contract } : {}), ...(title ? { title } : {}) }).catch(error => { workdir?.cleanup(); throw error; });
      let pane: string;
      try { pane = text((JSON.parse(opened) as { pane?: unknown }).pane) ?? ''; } catch { pane = ''; }
      if (!pane) {
        // The response does not name a pane, so whether one was created is unknown.
        // Register a failed fleet worker so its checkout is visible to the caller.
        // Never remove it: els may have opened a pane despite the malformed answer.
        const ref = `unparsed:${randomUUID()}`;
        if (workdir) launches.set(ref, workdir);
        const kept = workdir ? ` checkout kept at ${workdir.cwd} (ref ${ref})` : '';
        const summary = `els new answered without a pane: ${opened.slice(0, 200)}${kept}`;
        unparsed.set(ref, summary);
        emit({ kind: 'result', ok: false, summary });
        return { ref, registryId: ref, adopt: false };
      }
      if (goal) {
        try {
          await ask(els, { op: 'do', pane, text: goal, from: input.owner });
        } catch (error) {
          // a tab that never got its goal is closed, not left idle as an unknown worker.
          const closed = await els({ op: 'close', pane }).catch(() => undefined);
          if (closed?.exitCode === 0) workdir?.cleanup();
          throw new Error(`goal not queued to ${pane}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (workdir) launches.set(pane, workdir);
      return { ref: pane, registryId: handPaneWorkerId(pane), paneId: pane, adopt: true };
    },

    async send(pane, envelope) {
      if (graphRun(pane)) throw new Error('a hand graph run has no tab mailbox');
      return ask(els, { op: 'do', pane, text: envelope.body, from: envelope.from });
    },

    async steer(pane, input) {
      if (graphRun(pane)) throw new Error('a hand graph run takes no tab input');
      return ask(els, { op: 'send', pane, text: input, line: true });
    },

    async collect(pane, policy, state) {
      const failed = unparsed.get(pane);
      if (failed) return { result: { ok: false, summary: failed } };
      const run = graphRun(pane);
      if (run) return run.collected ?? {};
      const tail = screenTail(await ask(els, { op: 'read', pane }), policy.collectTailLines);
      if (state !== 'done' && state !== 'failed') return { tail };
      const last = tail.split('\n').filter((l) => l.trim()).at(-1) ?? '';
      return { tail, result: { ok: state === 'done', summary: last } };
    },

    async stop(pane, reason) {
      if (unparsed.has(pane)) return `Hand tab has no known pane: ${reason}`;
      const run = graphRun(pane);
      if (!run) return ask(els, { op: 'close', pane });
      run.abort.abort(new Error(reason));
      await run.settled;
      return `Hand graph stopped: ${reason}`;
    },

    async cleanup(pane) {
      const launch = launches.get(pane);
      if (unparsed.has(pane)) {
        return { salvaged: [], removed: [], left: launch ? [{ path: launch.cwd, reason: 'els response did not identify the pane' }] : [] };
      }
      const run = graphRun(pane);
      if (launch && run && !run.collected) {
        return { salvaged: [], removed: [], left: [{ path: launch.cwd, reason: 'Hand graph is still exiting' }] };
      }
      const report = launch?.cleanup() ?? { salvaged: [], removed: [], left: [] };
      if (report.left.length === 0) launches.delete(pane);
      return report;
    },

    adoptRow(row: WorkerRow) {
      return row.paneId && row.id === handPaneWorkerId(row.paneId) ? row.paneId : null;
    },
  };
}

/** Production binding: the local els server's socket (the caller's pane credential travels with the request). */
export function elsSocketRequester(socketPath?: string): HandElsRequester {
  return async (request) => {
    const [{ requestEls }, { elsSocketPath }] = await Promise.all([import('../els/client.js'), import('../els/server.js')]);
    return requestEls(socketPath ?? elsSocketPath(), request);
  };
}
