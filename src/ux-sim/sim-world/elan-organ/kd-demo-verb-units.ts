import { join } from 'node:path';
import { bindKdVerbHandlers } from '../../../../scripts/demo-kd-event-prep/verb-handlers.js';
import { decideGraphApproval, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KD-DEMO-VERB-UNITS',
  title: 'The demo calls seven verbs and sends one conflict back for rework',
  async run(ctx) {
    const path = join(import.meta.dir, '../../../../graphs/demo/kd-event-prep/kd-event-prep.yaml');
    const root = ctx.universeRoot;
    const graphId = 'kd-event-prep';
    const approvalNode = 'edit-request';
    const steps = [
      'watch-rfp', 'rfp-analyze', 'proposal-draft', 'booth-image', 'budget-plan', 'booth-image-edit',
      'booth-3d-layout', 'booth-3d-rework', 'promo-video', 'consistency', 'resolve-conflicts',
      'cover-note', 'remember-lessons', 'publish', 'prop-generate', 'prop-render', 'prop-verify',
    ];
    let checks = 0;
    const handlers = bindKdVerbHandlers(Object.fromEntries(steps.map(step => [step, () => {
      const outcome = step === 'consistency' && ++checks === 1 ? 'conflict'
        : step === 'resolve-conflicts' ? 'send-back' : step === 'booth-image' ? 'fail' : 'ok';
      ctx.recorder.event('demo.step-result', { step, outcome });
      return { ok: outcome !== 'fail', outcome, result: { step } };
    }])));
    const options = {
      input: { rfp: 'Synthetic exhibition RFP' },
      quiet: true,
      routeGraphEvents: false,
      deps: {
        root, inProcessHandlers: handlers,
        runBash: async () => ({ stdout: '{"outcome":"ok"}', stderr: '', exitCode: 0 }),
      },
    };
    const waiting = await runGraph(path, options);
    if (waiting.status !== 'awaiting-approval' || waiting.pending?.nodeId !== approvalNode) {
      return { ok: false, diff: `Expected edit approval after fan-out. Path: ${waiting.path.join(', ')}` };
    }
    ctx.recorder.event('demo.approval', { node: approvalNode, decision: 'approved' });
    decideGraphApproval(graphId, waiting.runId, 'approved', 'Move the display to the entrance.', root);
    const run = await runGraph(path, { ...options, resumeRunId: waiting.runId });
    const branches = Object.values(run.fanOuts ?? {}).flatMap(batch => Object.values(batch.branches));
    const calls = [...(run.unitCalls ?? []), ...branches.flatMap(branch =>
      readGraphRun(graphId, branch.runId, root).unitCalls ?? [])];
    const verbs = [...new Set(calls.map(call => call.unit))].sort();
    const verifyExits = calls.filter(call => call.node === 'consistency').map(call => call.exit);
    const failedImage = calls.some(call => call.node === 'booth-image' && call.unit === 'verb-make' && call.exit === 'failed');
    ctx.recorder.event('demo.verb-calls', { verbs, verifyExits, failedImage, path: run.path, status: run.status });
    const expected = ['verb-decide', 'verb-execute', 'verb-make', 'verb-remember', 'verb-research', 'verb-verify', 'verb-watch'];
    return run.status === 'done' && failedImage && run.path.includes('booth-3d-rework')
      && verifyExits.join(',') === 'rework,done' && verbs.join(',') === expected.join(',')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ verbs, verifyExits, failedImage, path: run.path, status: run.status }) };
  },
}];
