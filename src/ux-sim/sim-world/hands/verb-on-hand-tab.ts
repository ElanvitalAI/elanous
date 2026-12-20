import { join, resolve } from 'node:path';
import { paneStatus } from '../../../els/pane-status.js';
import { createVerbOnHandTabHandler, type VerbOnHandTabPorts } from '../../../graph-runner/verb-on-hand-tab.js';
import { lastJsonObject, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenarioContext, SimWorldScenario } from '../types.js';

const graph = resolve(import.meta.dir, '../../../../graphs/work/verb-on-hand-tab.yaml');
export const handVerbCases = [
  ['watch', 'eln'], ['research', 'codex'], ['decide', 'claude'], ['make', 'agy'],
  ['execute', 'eln'], ['verify', 'codex'], ['remember', 'claude'],
] as const;

type Event = 'completed' | 'tab-exited' | 'approval-pending' | 'screen-stalled';
const screens = {
  'tab-exited': '',
  'approval-pending': 'Do you want to proceed?',
  'screen-stalled': 'No new output',
  completed: '',
};

export async function drive(ctx: SimWorldScenarioContext, event: Event, verb: string, runtime: string, fixture?: {
  ask: string;
  brain: unknown;
  inspect: (root: string, evidence: Record<string, unknown>) => void;
}) {
  const root = join(ctx.universeRoot, verb);
  const launch: Parameters<VerbOnHandTabPorts['open']>[0][] = [];
  const pane = 'sim-' + verb;
  let tick = 0;
  let ranUnit = false;
  const ports: VerbOnHandTabPorts = {
    async open(request) { launch.push(request); return { pane, delivered: event !== 'approval-pending' }; },
    async status(id) {
      return paneStatus({ pane: id, alive: event !== 'tab-exited', exited: event === 'tab-exited',
        screen: screens[event], lastOutputAt: 0, now: event === 'screen-stalled' ? 125_000 : tick });
    },
    async readRun(graphId, runId) {
      try { return readGraphRun(graphId, runId, root); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    now: () => tick,
    async wait() {
      tick += 1_000;
      if (event !== 'completed' || ranUnit) throw new Error('Unexpected wait');
      ranUnit = true;
      const command = launch[0]!.command;
      const path = command[3]!;
      const result = { result: { verb, runtime }, evidence: { deliveredBy: pane, brain: fixture?.brain }, ...(verb === 'execute' ? { undo: {} } : {}) };
      const handler: InProcessHandler = async () => ({ ok: true, outcome: 'done', ...result });
      // Only the tab delivery and unit effects are simulated. Both graph runs, launch identity, and the saved receipt are real.
      await runGraph(path, {
        input: JSON.parse(command[command.indexOf('--input') + 1]!) as Record<string, unknown>,
        launchKey: command[command.indexOf('--launch-key') + 1],
        quiet: true,
        deps: {
          root,
          inProcessHandlers: { 'ta-decide': handler, 'ta-execute': handler, 'ta-remember': handler },
          runBash: async recipe => {
            const outcome = recipe.includes('verify-envelope') ? 'gate'
              : recipe.includes('verify-stage.ts') ? 'pass' : 'done';
            return { exitCode: 0, stderr: '', stdout: JSON.stringify({ outcome, ...result }) + '\n' };
          },
        },
      });
    },
  };
  const run = await runGraph(graph, {
    input: { verb, workspace: 'sim', runtime, ask: fixture?.ask ?? 'Handle the synthetic request', context: { workdir: root }, prior: {} },
    quiet: true,
    deps: { root, inProcessHandlers: { 'verb-on-hand-tab': createVerbOnHandTabHandler(ports) } },
  });
  const output = lastJsonObject(readGraphRun(run.graphId, run.runId, root).nodes[0]?.output);
  const evidence = output?.evidence as Record<string, unknown> | undefined;
  if (evidence) fixture?.inspect(root, evidence);
  const expectedTerminal = event === 'completed' ? 'done' : event === 'tab-exited' ? 'failed' : 'needs-human';
  const expectedReason = event === 'completed' ? 'verified-child-receipt' : event;
  const observed = { verb, runtime, event, launches: launch.length, path: run.path, ranUnit, output, error: run.nodes[0]?.error };
  ctx.recorder.event('verb-on-hand-tab.receipt', observed);
  return launch.length === 1 && launch[0]?.runtime === runtime
    && run.path.join('>') === 'hand>' + expectedTerminal && evidence?.pane === pane && evidence.reason === expectedReason
    && (event !== 'completed' || ((output?.result as Record<string, unknown> | undefined)?.verb === verb
      && typeof evidence?.childRunId === 'string' && ranUnit))
    ? { ok: true as const } : { ok: false as const, reason: 'Unexpected hand tab receipt', diff: JSON.stringify(observed) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VERB-ON-HAND-TAB-L1',
    title: 'Seven verb units carry their graph results back from four hand runtimes',
    async run(ctx) {
      for (const [verb, runtime] of handVerbCases) {
        const result = await drive(ctx, 'completed', verb, runtime);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
  ...(['tab-exited', 'approval-pending', 'screen-stalled'] as const).map((event): SimWorldScenario => ({
    id: 'VERB-ON-HAND-TAB-' + event.toUpperCase(),
    title: 'A synthetic hand tab interruption reaches the declared graph exit',
    run: ctx => drive(ctx, event, 'research', 'codex'),
  })),
];
