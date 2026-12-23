import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { classifyGateShadow } from '../../../../scripts/release-loop/gate-triage-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C59CD8DC7950E49C8CDF',
  title: 'Release resume validates adaptive repair after a retried gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, `adaptive-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const graph = resolve(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
    const runId = 'adaptive-return-resume-sim';
    const commit = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const failureId = 'src/example.test.ts > introduced regression';
    const regression = { outcome: 'regression' as const, commit, introduced: [failureId], preexisting: 0,
      fixed: null, knownEnv: 0, knownEnvCleared: [], stalledEnv: [], rcNonzeroNoFailures: [], durationMs: 10 };
    let gateVisits = 0;
    let repairVisits = 0;
    const runBash: NonNullable<GraphRunOptions['deps']>['runBash'] = async (command, opts) => {
      if (command.includes('gate-node.ts --json')) {
        gateVisits++;
        return gateVisits < 3
          ? { exitCode: 1, stdout: JSON.stringify(regression), stderr: '' }
          : { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', commit, introduced: [] }), stderr: '' };
      }
      if (command.includes('gate-triage-node.ts')) {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { input: Record<string, unknown> };
        return { exitCode: 0, stdout: JSON.stringify({ ...classifyGateShadow(regression), gateExecutionId: context.input.adaptiveGateExecutionId }), stderr: '' };
      }
      if (command.includes('gate-repair-node.ts')) repairVisits++;
      const outcome = command.includes('gate-cutover-switch-node.ts') ? 'legacy'
        : command.includes('desktop-win-sign-node.ts') ? 'partial' : 'ok';
      return { exitCode: 0, stdout: JSON.stringify({ outcome }), stderr: '' };
    };
    const input = { version: '0.3.7', previousVersion: '0.3.6', gateExecutor: 'pod' };
    const deps = { root, runBash };
    const first = await runGraph(graph, { runId, input, deps, quiet: true });
    const repair = first.path.find(id => /^gate-repair-[a-f0-9]{12}$/.test(id));
    if (first.status !== 'failed' || !repair || first.path.lastIndexOf('gate') !== first.path.indexOf(repair) + 1 || gateVisits !== 2 || repairVisits !== 1)
      return simWorldFailure('first gate retry', JSON.stringify({ status: first.status, path: first.path, gateVisits, repairVisits }));
    const saved = readFileSync(first.statePath, 'utf8');
    const mismatch = JSON.parse(saved) as { subscriptionGraphAppends: Array<{ eventId: string }> };
    mismatch.subscriptionGraphAppends[0]!.eventId = 'mismatched-adaptive-event';
    writeFileSync(first.statePath, JSON.stringify(mismatch));
    let rejected = false;
    try { await runGraph(graph, { resumeRunId: runId, fromNodeId: 'cloud-approval-check', input, deps, quiet: true }); }
    catch (error) { rejected = String(error).includes('saved run path does not follow graph edges'); }
    writeFileSync(first.statePath, saved);
    if (!rejected) return simWorldFailure('invalid edge accepted', 'Expected the mismatched event to be rejected');
    const resumed = await runGraph(graph, { resumeRunId: runId, fromNodeId: 'cloud-approval-check', input, deps, quiet: true });
    if (resumed.runId !== 'adaptive-return-resume-sim' || resumed.status !== 'done' || Number(gateVisits) !== 3 || repairVisits !== 1
      || !resumed.path.includes('desktop-assets-upload') || resumed.path.includes('approve-win-signed-upload'))
      return simWorldFailure('resume', JSON.stringify({ status: resumed.status, path: resumed.path, gateVisits, repairVisits }));
    ctx.recorder.event('adaptive-repair-resume', { first: 'failed', invalidEdge: 'rejected', resumed: 'done', gateVisits, repairVisits });
    return { ok: true };
  },
}];
