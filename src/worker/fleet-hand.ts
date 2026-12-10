// WORKER-UNIFY-V2 core · hand driver — a hand tab (els pane running eln · codex · claude · agy) as a fleet worker.
// Every operation is one els request: spawn = `new` (+ the goal queued with `do`) · send = `do` (delivered when the tab is
// idle — the mailbox) · steer = `send` (typed now) · collect = `read` (screen tail) · stop = `close`. The registry row is the
// one els writes for the pane (worker-<pane> · ELS-WORKER-LEDGER-LIVE) — the fleet adopts it, so a hand tab is one row
// whether a person, OP or a supervisor opened it.
import type { ElsResult } from '../els/core.js';
import type { ElsRequest } from '../els/server.js';
import type { WorkerRow } from '../nexus/worker-registry/types.js';
import { fillRuntimeArgv, type FleetDriver, type FleetDriverPolicy } from './fleet.js';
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

export function createHandFleetDriver(els: HandElsRequester): FleetDriver {
  return {
    id: 'hand',

    async spawn(input, policy: FleetDriverPolicy, _emit, fleetPolicy) {
      const goal = input.goal ? buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy)) : null;
      const params = input.params ?? {};
      const ws = text(params.ws);
      const cwd = text(params.cwd);
      if (!ws || !cwd) throw new Error('a hand tab needs params.ws and params.cwd');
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
      const opened = await ask(els, { op: 'new', ws, cwd, command, ...(title ? { title } : {}) });
      let pane: string;
      try { pane = (JSON.parse(opened) as { pane?: string }).pane ?? ''; } catch { pane = ''; }
      if (!pane) throw new Error(`els new answered without a pane: ${opened.slice(0, 200)}`);
      if (goal) {
        try {
          await ask(els, { op: 'do', pane, text: goal, from: input.owner });
        } catch (error) {
          // a tab that never got its goal is closed, not left idle as an unknown worker.
          await els({ op: 'close', pane }).catch(() => undefined);
          throw new Error(`goal not queued to ${pane}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return { ref: pane, registryId: handPaneWorkerId(pane), paneId: pane, adopt: true };
    },

    send: (pane, envelope) => ask(els, { op: 'do', pane, text: envelope.body, from: envelope.from }),

    steer: (pane, input) => ask(els, { op: 'send', pane, text: input, line: true }),

    async collect(pane, policy, state) {
      const tail = screenTail(await ask(els, { op: 'read', pane }), policy.collectTailLines);
      if (state !== 'done' && state !== 'failed') return { tail };
      const last = tail.split('\n').filter((l) => l.trim()).at(-1) ?? '';
      return { tail, result: { ok: state === 'done', summary: last } };
    },

    stop: (pane) => ask(els, { op: 'close', pane }),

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
