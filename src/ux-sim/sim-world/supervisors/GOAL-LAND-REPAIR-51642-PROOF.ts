import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51642-PROOF',
  title: 'A failed conflict scan does not stop the watcher or council',
  async run(ctx) {
    const now = Date.parse('2026-12-23T00:00:00Z');
    const repo = resolve(import.meta.dir, '../../../..');
    for (const mode of ['fail', 'error'] as const) for (const graph of ['flow-council-watch', 'flow-council']) {
      const root = join(ctx.universeRoot, mode, graph);
      const put = (path: string, value: unknown) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
      put('flow-council/conflicts.json', { at: new Date(now - 1000).toISOString(), main: 'a'.repeat(40), closeCandidates: [], unmeasured: [] });
      put('loop-agents/fed-auditor/catch/ticks.jsonl', { at: new Date(now).toISOString(), active: ['Train stalled:land'] });
      const db = openTriggerRegistry(root);
      registerTrigger(db, readTriggerDecl('graphs/triggers/flow-council.yaml', repo), { now: new Date(now) });
      db.close();
      const seen: string[] = [];
      let agenda: unknown;
      const run = await runGraph(join(repo, 'graphs/triggers', graph + '.yaml'), {
        input: { vars: { stateRoot: root } }, quiet: true, deps: { root,
          runBash: async (_command, opts) => {
            const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
            const op = context.nodeInput.operation as string;
            seen.push(op);
            if (op === 'conflicts' && mode === 'error') return { stdout: '', stderr: 'scan process unavailable', exitCode: 1 };
            const result = await runFlowNode(context, now, undefined, undefined, undefined,
              { openPrs: [], gitFree: true, gitSnapshot: null, slug: null },
              { listPrs: async () => { throw Error('inventory unavailable'); }, prNow: async () => null,
                git: () => ({ status: 1, stdout: '', stderr: 'git unavailable' }), post: () => {} });
            if (op === 'gather') agenda = result;
            return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
          },
          callLLM: async () => JSON.stringify({ choice: 'defer', rationale: 'Review the alarm', confidence: 1 }),
        },
      });
      const check = openTriggerRegistry(root);
      const alarms = check.query("SELECT reason FROM graph_trigger_fires WHERE graph_id='flow-council'").all();
      check.close();
      const scan = run.nodes[0];
      ctx.recorder.event('scan-failure', { mode, graph, seen, status: run.status, scan, agenda, alarms });
      if (!seen.includes(graph === 'flow-council-watch' ? 'watch' : 'gather') || run.status !== 'done')
        return { ok: false, reason: 'scan failure stopped the existing flow', diff: JSON.stringify({ mode, graph, seen, status: run.status, scan }) };
      if (graph === 'flow-council-watch' && !alarms.some((a: any) => a.reason === 'Train stalled:land'))
        return { ok: false, reason: 'watch did not queue the alarm', diff: JSON.stringify(alarms) };
      if (mode === 'fail' && !(typeof scan?.output === 'string' && scan.output.includes('"outcome":"fail"')) || mode === 'error' && scan?.ok !== false)
        return { ok: false, reason: 'scan failure was not retained', diff: JSON.stringify(scan) };
      const meeting = agenda as { conflictScan?: unknown; unmeasured?: string[]; hits?: string[] } | undefined;
      if (graph === 'flow-council' && (meeting?.conflictScan !== null || !meeting.unmeasured?.includes('conflict scan') || !meeting.hits?.includes('Train stalled:land') || !seen.includes('act')))
        return { ok: false, reason: 'council did not continue with an unmeasured scan and the alarm', diff: JSON.stringify(meeting) };
    }
    return { ok: true };
  },
}];
