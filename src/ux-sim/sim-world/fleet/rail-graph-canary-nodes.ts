import { railLedgerView } from '../../../cli/rail-ledger-cli.js';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { liveShell, readStepContext, runOpsStep } from '../../../kit/ops-work/step.js';
import type { Ports } from '../../../worker/fleet-canary.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';

const runtime = resolve(import.meta.dir, '../../../..');
export async function runCanaryRail(root: string, install: (out: (line: string) => void) => Promise<number>,
  ports: Ports, graphSource?: string, checkLedger = false) {
  const run = await runGraph(join(runtime,'graphs/ops/rail.yaml'), { quiet: true, graphSource, deps: {
    root,
    inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'rail-canary': railCanaryNode(root, ports) },
    runBash: async (_body, opts) => {
      const env = { ...process.env, ...opts.env };
      const { ctx, doc } = readStepContext(env);
      const step = await runOpsStep(ctx, doc, { env, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header,
        vars: { stateRoot: root, seatState: join(root,'seat'), runtime }, now: () => new Date(),
        shell: async (body, options) => {
          const lines: string[] = [];
          if (checkLedger && options.env.OPS_NODE === 'ledger-rc') {
            railLedgerView({ json: true }, { stateRoot: root, out: line => lines.push(line) });
            return liveShell('eln() { echo "$SIM_LEDGER"; }\n' + body,
              { ...options, env: { ...options.env, SIM_LEDGER: lines.join('\n') } });
          }
          const rc = String(ctx.nodeInput.run).includes('eln rail run --world-hosts') ? await install(line => lines.push(line)) : 0;
          return { rc, stdout: lines.join('\n'), stderr: '', timedOut: false };
        } });
      return { stdout: JSON.stringify(step), stderr: '', exitCode: 0 };
    },
  } });
  const start = run.path.indexOf('install');
  if (checkLedger && run.path[start + 1] === 'checked') {
    assert.equal(run.status, 'done');
    return run;
  }
  assert.deepEqual(run.path.slice(start, start + 4), ['install','canary','canary-verify','bulk-gate'],
    JSON.stringify(run.nodes.filter(n => n.error || ['install','canary'].includes(n.nodeId))));
  const fact = run.nodes.find(n => ['bulk-hold','bulk-open'].includes(n.nodeId));
  assert(fact, JSON.stringify(run.path));
  const result = JSON.parse(String(fact.output));
  assert.equal(result.outcome, 'ok', result.result?.why);
  assert.equal(run.status, 'done', JSON.stringify(run.path));
  return run;
}
