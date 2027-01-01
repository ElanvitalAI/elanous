// WORKER-UNIFY-V2 core · hand driver — a hand tab (els pane running eln · codex · claude · agy) as a fleet worker.
// Interactive tabs use els requests. Declared graph jobs use the managed hand capability and collect graph outputs.
// Tab operations: spawn = `new` (+ the goal queued with `do`) · send = `do` (delivered when the tab is
// idle — the mailbox) · steer = `send` (typed now) · collect = `read` (screen tail) · stop = `close`. The registry row is the
// one els writes for the pane (worker-<pane> · ELS-WORKER-LEDGER-LIVE) — the fleet adopts it, so a hand tab is one row
// whether a person, OP or a supervisor opened it.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHandMissionCapabilityRegistry, type HandMissionCapabilityOptions } from '../graph-runner/capability-providers/hand-mission.js';
import type { GraphRunOptions } from '../graph-runner/runner-types.js';
import { childHarnessArgv, childHarnessEndLine, parseChildHarnessTurn, type ChildHarnessContinueResult } from './child-harness-continue.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost } from './fleet-child-harness.js';
import { fleetOrganWorkdir, type FleetOrganWorkdir } from './fleet-organ-workdir.js';
import type { ResidenceReceipt } from './residence.js';
import { withContractEln } from './workdir-contract.js';
import type { ElsResult } from '../els/core.js';
import type { ElsRequest } from '../els/server.js';
import type { WorkerRow } from '../nexus/worker-registry/types.js';
import { fillRuntimeArgv, type FleetDriver, type FleetDriverCollect, type FleetDriverPolicy } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';

export type HandElsRequest = Extract<ElsRequest, { readonly op: 'new' | 'do' | 'send' | 'read' | 'status' | 'close' }>;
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

/** Fleet-only els workspace used on Mac; never a workspace/tab a person uses. */
export const FLEET_HAND_WORKSPACE = 'FLEET';

export interface HandSlicePorts {
  readonly els?: HandElsRequester;
  readonly platform?: NodeJS.Platform;
  readonly pollMs?: number;
  readonly fleetWorkspace?: string;
  /** Headless resident runner used on spots and fixed servers without a screen. */
  readonly runResident?: (body: CapsuleBodyInput, argv: readonly string[]) => Promise<{ readonly exitCode: number; readonly out: string; readonly pid?: number }>;
}

const waitMs = (ms: number, signal: AbortSignal): Promise<void> => new Promise((done) => {
  if (signal.aborted) return done();
  // a cancellable pause between hand-slice polls: abort clears the timer and ends the wait early
  const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); done(); }, ms);
  const onAbort = () => { clearTimeout(timer); done(); };
  signal.addEventListener('abort', onAbort, { once: true });
});

/** Union-member hand driver: shares the child-harness capsule lifecycle (worktree, push check, salvage, cleanup).
 *  On Mac it opens a new fleet-only els tab and always closes it; on spot/fixed servers it runs a screenless resident process. */
export function createHandSliceFleetDriver(
  host: ChildHarnessHost = realChildHarnessHost,
  options: Omit<ChildHarnessDriverOptions, 'runBody'> = {},
  ports: HandSlicePorts = {},
): FleetDriver {
  const isMac = (ports.platform ?? process.platform) === 'darwin';
  const fleetWs = ports.fleetWorkspace ?? FLEET_HAND_WORKSPACE;
  const els = ports.els ?? elsSocketRequester();
  const pollMs = ports.pollMs ?? 1_000;
  const workers = new Map<string, number>();
  const residences = new Map<string, ResidenceReceipt>();
  const openPanes = new Map<string, Set<string>>();

  const execResident = (body: CapsuleBodyInput, argv: readonly string[]): Promise<{ readonly exitCode: number; readonly out: string; readonly pid?: number }> => {
    if (ports.runResident) return ports.runResident(body, argv);
    const [command, ...args] = argv;
    return new Promise((resolvePromise) => {
      const child = execFile(command!, args, {
        cwd: body.cwd, env: body.workdir.env as NodeJS.ProcessEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, signal: body.signal,
      }, (error, stdout, stderr) => {
        const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? 1 : 0;
        resolvePromise({ exitCode: code, out: stdout || stderr || '', ...(child.pid ? { pid: child.pid } : {}) });
      });
      if (child.pid) workers.set(body.workdir.body!.id, child.pid);
    });
  };

  const runBody = async (body: CapsuleBodyInput): Promise<ChildHarnessContinueResult> => {
    const { id: self, scratchDir, artifactsDir } = body.workdir.body!;
    const [cmd, ...head] = body.workdir.eln.argv;
    let turns = 0;
    let sessionId: string | null = body.repair?.sessionId ?? null;
    let lastTurn: ReturnType<typeof parseChildHarnessTurn> | null = null;

    const runMacTab = async (promptText: string): Promise<ReturnType<typeof parseChildHarnessTurn>> => {
      const turnNo = ++turns;
      const promptFile = join(scratchDir, `hand-turn-${turnNo}.md`);
      const outFile = join(scratchDir, `hand-turn-${turnNo}.out.json`);
      writeFileSync(promptFile, promptText);
      const tabCommand = withContractEln(body.workdir, childHarnessArgv([cmd!, ...head, 'agent', '--json', '--prompt-file', promptFile, '--out', outFile], promptText, sessionId));
      const opened = await ask(els, { op: 'new', ws: fleetWs, cwd: body.cwd, workdir: body.workdir, command: tabCommand, title: `fleet-hand-${self}` });
      let pane = '';
      try { pane = text((JSON.parse(opened) as { pane?: unknown }).pane) ?? ''; } catch { pane = ''; }
      if (!pane) throw new Error(`hand tab did not open a pane: ${opened.slice(0, 200)}`);
      const panes = openPanes.get(self) ?? new Set<string>();
      panes.add(pane);
      openPanes.set(self, panes);
      residences.set(self, { kind: 'hand-tab', id: pane });
      try {
        await ask(els, { op: 'do', pane, text: promptText, from: 'fleet-hand' });
        let exitCode: number | null = null;
        for (;;) {
          if (body.signal.aborted) break;
          const st = await els({ op: 'status', pane }).catch(() => null);
          if (st?.exitCode === 0) {
            try {
              const parsed = JSON.parse(st.message) as { pid?: unknown; state?: unknown; exitCode?: unknown };
              if (typeof parsed.pid === 'number' && parsed.pid > 0) workers.set(self, parsed.pid);
              if (typeof parsed.exitCode === 'number') exitCode = parsed.exitCode;
              if (parsed.state === 'idle' || parsed.state === 'exited' || parsed.state === 'done') break;
            } catch { /* non-json status */ }
          }
          if (existsSync(outFile)) break;
          await waitMs(pollMs, body.signal);
        }
        const rawOut = existsSync(outFile) ? readFileSync(outFile, 'utf8') : await ask(els, { op: 'read', pane });
        return parseChildHarnessTurn(rawOut, exitCode);
      } finally {
        await els({ op: 'close', pane }).catch(() => undefined);
        panes.delete(pane);
        if (panes.size === 0) openPanes.delete(self);
      }
    };

    const runHeadlessResident = async (promptText: string): Promise<ReturnType<typeof parseChildHarnessTurn>> => {
      turns += 1;
      const argv = withContractEln(body.workdir, childHarnessArgv([cmd!, ...head, 'agent', '--json', '{goal}'], promptText, sessionId));
      const ran = await execResident(body, argv);
      if (ran.pid && ran.pid > 0) {
        workers.set(self, ran.pid);
        residences.set(self, { kind: 'resident', id: `resident:${ran.pid}` });
      } else {
        residences.set(self, { kind: 'resident', id: `resident:${self}` });
      }
      return parseChildHarnessTurn(ran.out, ran.exitCode);
    };

    const askTurn = (promptText: string) => (isMac ? runMacTab(promptText) : runHeadlessResident(promptText));
    const initialPrompt = body.repair?.feedback
      ?? `${body.goal}\n\nELANOUS_ELAN_ARTIFACTS is the folder ${artifactsDir}. End with one line: CHILD_HARNESS_END done <what you did>, or CHILD_HARNESS_END blocked <reason>.`;

    lastTurn = await askTurn(initialPrompt);
    sessionId = lastTurn.sessionId ?? sessionId;
    let gap: string | null = null;
    for (;;) {
      const said = lastTurn.reply;
      if (body.signal.aborted || childHarnessEndLine(said)?.state === 'blocked') break;
      if (lastTurn.exitCode !== null && lastTurn.exitCode !== 0) break;
      gap = await body.unfinished?.(said, { open: turns <= (body.continues ?? 0) }) ?? null;
      if (!gap || turns > (body.continues ?? 0)) break;
      lastTurn = await askTurn(`The work is not delivered yet: ${gap}\nYour changes are still in ${body.cwd}. Finish what is missing, then end your turn.`);
      sessionId = lastTurn.sessionId ?? sessionId;
    }

    const said = lastTurn.reply;
    const blocked = childHarnessEndLine(said)?.state === 'blocked';
    const failedExit = lastTurn.exitCode !== null && lastTurn.exitCode !== 0;
    const ok = !failedExit && !gap && !blocked && !body.signal.aborted && Boolean(said.trim());
    return {
      state: ok ? 'done' : 'blocked',
      turns,
      sessionId,
      ...(lastTurn.answeredBy ? { brains: [lastTurn.answeredBy] } : {}),
      reply: said,
      reason: ok ? `hand ${isMac ? 'tab' : 'resident'} completed` : `hand ${isMac ? 'tab' : 'resident'}: ${gap ?? (blocked ? said : said || 'failed')}`.slice(0, 400),
    };
  };

  const capsule = createChildHarnessFleetDriver(host, { ...options, runBody });
  return {
    ...capsule,
    id: 'hand',
    async spawn(input, _driverPolicy, emit, fleetPolicy, onPid) {
      const requestedWs = text(input.params?.ws);
      if (requestedWs && requestedWs !== fleetWs) {
        throw new Error(`hand slice never uses a person's workspace (${requestedWs}); only fleet workspace ${fleetWs} is allowed`);
      }
      const shared = fleetPolicy?.drivers['child-harness'];
      if (!shared) throw new Error('A hand body requires the shared child-harness lifecycle policy');
      return capsule.spawn(input, shared, emit, fleetPolicy, onPid);
    },
    async collect(ref, policy, state) {
      const got = await capsule.collect(ref, policy, state);
      const pid = workers.get(ref);
      return got.result?.code && pid ? { ...got, result: { ...got.result, pid } } : got;
    },
    async stop(ref, reason) {
      const panes = openPanes.get(ref);
      if (panes) {
        for (const pane of [...panes]) {
          await els({ op: 'close', pane }).catch(() => undefined);
          panes.delete(pane);
        }
        openPanes.delete(ref);
      }
      return capsule.stop(ref, reason);
    },
    async cleanup(ref, policy) {
      const panes = openPanes.get(ref);
      if (panes) {
        for (const pane of [...panes]) {
          const closed = await els({ op: 'close', pane }).catch(() => undefined);
          if (closed?.exitCode === 0) panes.delete(pane);
        }
        if (panes.size === 0) openPanes.delete(ref);
      }
      const report = (await capsule.cleanup?.(ref, policy)) ?? { salvaged: [], removed: [], left: [] };
      const tabLeft = [...(openPanes.get(ref) ?? [])].map((pane) => ({ path: `els:${pane}`, reason: 'hand tab could not be closed' }));
      return tabLeft.length ? { ...report, left: [...report.left, ...tabLeft] } : report;
    },
    residence: (ref) => residences.get(ref) ?? null,
    rss: async (ref) => { const pid = workers.get(ref); return pid ? host.rssBytes(pid) : null; },
  };
}
