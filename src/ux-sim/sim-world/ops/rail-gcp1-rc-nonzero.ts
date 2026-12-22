import { healthyRailHandlers } from '../../../kit/ops-work/rail-fixture.js';
// RAIL-GCP1-RC-NONZERO: two regular ticks through the shipped rail graph.
// Only the shell boundary is synthetic; the graph runner, step adapter, ledger,
// incident detail, lock, and done marker are the real product paths.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GRAPH = join(REPO, 'graphs/ops/rail.yaml');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-GCP1-RC-NONZERO',
  title: 'Rail ledger names the failed update-all step without failing the window, then the next regular tick finishes rc=0',
  async run(ctx) {
    const root = join(ctx.universeRoot, `rail-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const incidents: Array<{ detail: string; owner: string }> = [];
    const calls: Array<{ tick: number; node: string }> = [];
    let tick = 1;
    const shell: ShellPort = async (_body, options) => {
      const node = String(options.env.OPS_NODE);
      calls.push({ tick, node });
      return { rc: tick === 1 && node === 'update-all' ? 1 : 0,
        stdout: node === 'install' ? 'installed=synthetic-sha\n' : `${node} ok\n`,
        stderr: tick === 1 && node === 'update-all' ? 'operator seat unavailable\n' : '', timedOut: false };
    };
    const deps = { root, inProcessHandlers: healthyRailHandlers, runBash: async (_body: string, options: { env?: NodeJS.ProcessEnv }) => {
      const env = { ...process.env, ...options.env, ELANOUS_ACTOR: 'cron:rail-regular-2h' };
      const { ctx: step, doc } = readStepContext(env);
      const result = await runOpsStep(step, doc, { shell, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header,
        env, now: () => new Date('2026-12-02T12:00:00Z'),
        vars: { stateRoot: root, seatState: join(root, 'seat-state'), runtime: REPO },
        raise: incident => { incidents.push({ detail: incident.detail, owner: incident.owner }); return 'opened'; },
        pidAlive: pid => pid === process.pid });
      return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
    } } as never;

    const expected = ['fetch', 'install', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart', 'all-hosts'];
    // Graph rule (graphs/ops/rail.yaml, update-all edge): ledger-rc already verified the install, so a failed update-all
    // does not fail the rail — the step ledger keeps its rc=1 and the window still finishes (els-restart → done).
    const first = await runGraph(GRAPH, { quiet: true, deps });
    const marker = join(root, 'ops-graphs/rail.done');
    const ledgerRows = (): Array<{ runId: string; nodeId: string; rc: number; event?: string }> =>
      readFileSync(join(root, 'ops-graphs/rail.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { runId: string; nodeId: string; rc: number; event?: string });
    const firstUpdateAll = ledgerRows().find(row => row.runId === first.runId && row.nodeId === expected[4]);
    if (first.status !== 'done' || !existsSync(marker) || incidents.length !== 0 || firstUpdateAll?.rc !== 1)
      return fail('failed tick', JSON.stringify({ status: first.status, marker: existsSync(marker), incidents, firstUpdateAll }));
    tick = 2;
    const second = await runGraph(GRAPH, { quiet: true, deps });
    const rows = ledgerRows();
    const secondRows = rows.filter(row => row.runId === second.runId);
    const secondCalls = calls.filter(call => call.tick === 2).map(call => call.node);
    if (second.status !== 'done' || !existsSync(marker)
      || existsSync(join(root, 'ops-graphs/locks/rail')) || incidents.length !== 0
      || JSON.stringify(secondCalls) !== JSON.stringify(expected)
      || secondRows.find(row => row.nodeId === expected[4])?.rc !== 0
      || !secondRows.some(row => row.rc === 0 && row.event === 'done'))
      return fail('next regular tick', JSON.stringify({ status: second.status, marker: existsSync(marker), secondCalls, secondRows }));
    ctx.recorder.event('rail.regular.receipt', { first: 'update-all(fail rc=1)', next: 'done rc=0', synthetic: true });
    return { ok: true };
  },
}];
