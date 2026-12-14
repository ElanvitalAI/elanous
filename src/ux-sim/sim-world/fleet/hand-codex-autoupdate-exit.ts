import { join, resolve } from 'node:path';
import { paneStatus } from '../../../els/pane-status.js';
import { createVerbOnHandTabHandler, type VerbOnHandTabPorts } from '../../../graph-runner/verb-on-hand-tab.js';
import { lastJsonObject, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const graph = resolve(import.meta.dir, '../../../../graphs/work/verb-on-hand-tab.yaml');
const restartLine = '🎉 Update ran successfully! Please restart Codex.';
const updateScreen = 'Updating Codex via npm install -g @openai/codex…\n' + restartLine;

export async function driveHandUpdate(root: string, mode: 'recover' | 'repeat' | 'ordinary') {
  const launches: Parameters<VerbOnHandTabPorts['open']>[0][] = [];
  const ports = {
    async open(request: Parameters<VerbOnHandTabPorts['open']>[0]) {
      launches.push(request);
      return { pane: 'pane-' + launches.length, delivered: launches.length > 1 };
    },
    async readScreen() {
      return mode === 'ordinary' ? 'Codex exited unexpectedly' : updateScreen;
    },
    async status(pane: string) {
      const exited = launches.length === 1 || mode !== 'recover';
      return paneStatus({ pane, alive: !exited, exited, screen: await ports.readScreen(), lastOutputAt: 0, now: 0 });
    },
    async readRun(graphId: string, runId: string) {
      try { return readGraphRun(graphId, runId, root); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    now: () => 0,
    async wait() {
      const command = launches.at(-1)!.command;
      const configIndex = command.indexOf('--config-dir');
      const runIndex = command.indexOf('run');
      if (command[configIndex + 1] !== root || runIndex < 0) throw new Error('Expected isolated graph command');
      await runGraph(command[runIndex + 1]!, {
        input: JSON.parse(command[command.indexOf('--input') + 1]!),
        launchKey: command[command.indexOf('--launch-key') + 1],
        quiet: true,
        deps: {
          root,
          runBash: async () => ({ exitCode: 0, stderr: '', stdout: JSON.stringify({
            outcome: 'done', result: { recovered: true }, evidence: { deliveredBy: 'pane-2' },
          }) + '\n' }),
        },
      });
    },
  };
  const state = await runGraph(graph, {
    input: { verb: 'research', workspace: 'sim', runtime: 'codex', ask: 'Handle the synthetic request',
      context: { workdir: root }, prior: {} },
    quiet: true,
    deps: { root, inProcessHandlers: { 'verb-on-hand-tab': createVerbOnHandTabHandler(ports, root) } },
  });
  const output = lastJsonObject(state.nodes[0]?.output);
  const evidence = output?.evidence as Record<string, unknown> | undefined;
  const sameLaunch = JSON.stringify(launches[0]) === JSON.stringify(launches[1]);
  const observed = { mode, launches: launches.length, sameLaunch, path: state.path, output };
  const ok = mode === 'recover'
    ? launches.length === 2 && sameLaunch && state.path.at(-1) === 'done' &&
      evidence?.pane === 'pane-2' && evidence.reason === 'verified-child-receipt'
    : mode === 'repeat'
      ? launches.length === 2 && sameLaunch && state.path.at(-1) === 'failed' &&
        evidence?.pane === 'pane-2' && evidence.reason === 'tab-exited' && evidence.screenReason === restartLine
      : launches.length === 1 && state.path.at(-1) === 'failed' &&
        evidence?.pane === 'pane-1' && evidence.reason === 'tab-exited' && !Object.hasOwn(evidence, 'screenReason');
  return { ok, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-CODEX-AUTOUPDATE-EXIT',
  title: 'Recover a Codex startup update once and retain evidence of a repeated exit',
  async run(ctx: SimWorldScenarioContext) {
    const cases = await Promise.all((['recover', 'repeat', 'ordinary'] as const)
      .map(mode => driveHandUpdate(join(ctx.universeRoot, mode), mode)));
    const observed = cases.map(result => result.observed);
    ctx.recorder.event('hand-codex-autoupdate-exit.receipts', { cases: observed });
    return cases.every(result => result.ok) ? { ok: true } :
      { ok: false, reason: 'Unexpected hand update recovery', diff: JSON.stringify(observed) };
  },
}];
