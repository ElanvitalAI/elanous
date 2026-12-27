import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-CHECKS-APPROVAL-AGAIN',
  title: 'Outside effects require approval at run startup',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'plugin-graph.yaml');
    const doc = { apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'approval-check', version: '1.0.0', layer: 'flow', purpose: 'test approval' },
      entry: 'notify', terminal: ['done'],
      nodes: [{ id: 'notify', type: 'notify', with: { text: 'hello' } }],
      edges: [{ from: 'notify', to: 'done' }] };
    writeFileSync(path, stringify(doc));
    let error = '';
    try { await runGraph(path, { quiet: true, deps: { root: join(ctx.universeRoot, 'state') } }); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    if (error !== "This step needs a person's approval on every path: notify")
      return { ok: false, diff: `unapproved run: expected approval refusal, got ${JSON.stringify(error)}` };
    const approved = { ...doc, entry: 'approval', nodes: [
      { id: 'approval', type: 'hitl', hitl: { options: [
        { key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true },
      ] } }, ...doc.nodes,
    ], edges: [{ from: 'approval', on: 'outcome', map: { approved: 'notify', rejected: 'done' } }, ...doc.edges] };
    writeFileSync(path, stringify(approved));
    const run = await runGraph(path, { quiet: true, deps: { root: join(ctx.universeRoot, 'approved-state') } });
    if (run.status !== 'awaiting-approval')
      return { ok: false, diff: `approved graph: expected awaiting-approval, got ${run.status}` };
    const calls: string[] = [];
    const land = createTaExecuteHandler({ executors: { land: async (request) => {
      calls.push(`land:${request.action}`);
      return { ok: true, outcome: 'done', result: { landed: true }, evidence: { receipt: 'sim-land' }, undo: 'reverse-land' };
    } } });
    const landed = await runGraph(resolve('graphs/sim/verified-landing-approval-check.yaml'), {
      quiet: true, input: { ask: 'verify and land', context: {}, prior: {} }, deps: {
        root: join(ctx.universeRoot, 'landing-state'),
        inProcessHandlers: { 'ta-execute': land },
        runBash: async (command) => {
          calls.push(command);
          const outcome = command.includes('verify-envelope') ? 'gate' : 'pass';
          return { stdout: JSON.stringify({ outcome, passed: true, verdict: 'pass', result: { verified: true }, evidence: {} }), stderr: '', exitCode: 0 };
        },
      },
    });
    if (landed.status !== 'done' || JSON.stringify(landed.path) !== JSON.stringify(['verify', 'land', 'done']) || calls.filter(c => c === 'land:land').length !== 1 || JSON.stringify(landed.unitCalls?.map(u => [u.node, u.exit])) !== JSON.stringify([['verify', 'done'], ['land', 'done']]))
      return { ok: false, diff: `verified landing: status=${landed.status} path=${JSON.stringify(landed.path)} calls=${JSON.stringify(calls)} nodes=${JSON.stringify(landed.nodes)} units=${JSON.stringify(landed.unitCalls)}` };
    ctx.recorder.event('verified.landing', { status: landed.status, path: landed.path, calls, units: landed.unitCalls?.map(u => [u.node, u.exit]) });
    return { ok: true };
  },
}];
