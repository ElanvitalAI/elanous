// Replay an exceptional repair dispatch through the production shard runner.
import { existsSync, readFileSync } from 'node:fs';
import { spawnLand } from '../../../cli/land-graph-cli.js';
import { join } from 'node:path';
import { runTriageShards } from '../../../kit/pr-aging/triage-run.js';
import { livePrTriagePolicy, prAgingPolicyPath, type TriagePr } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy, type FleetPr } from '../../../kit/pr-aging/fleet-triage.js';
import { liveJobPorts, standingJobs } from '../../../kit/pr-triage/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-PR-TRIAGE-DOES-NOT-FINISH-2612230520',
  title: 'An exceptional repair dispatch does not stop later PRs',
  async run(ctx) {
    const now = new Date('2026-12-23T05:20:00Z');
    const fleet: FleetPr[] = [1, 2].map(pr => ({ pr, head: String(pr).padEnd(40, 'a'), base: 'main', headRef: `fleet/${pr}`,
      author: 'agent', title: `PR ${pr}`, draft: true, labels: [], idleHours: 100, green: false, triageCls: 'wait',
      cell: null, queued: false, ridingTrain: false, stackParent: false }));
    const inputs: TriagePr[] = fleet.map(f => ({ ...f, green: null, held: false, headAt: null, redSteps: [], olderReceipt: false, landRefusals: [] }));
    const root = join(ctx.universeRoot, 'state');
    const doors = standingJobs(root, now, { door: async () => ({ ok: false }) });
    const sent: number[] = [];
    // External dispatch fails before returning its normal result for the first PR.
    doors.send = async row => {
      sent.push(row.pr);
      if (row.pr === 1) throw new Error('host unavailable');
      return { state: 'launched' as const, why: row.why };
    };
    const out = await runTriageShards({ inputs, fleet, facts: new Map(), policy: livePrTriagePolicy()!,
      fleetPolicy: parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')), now, home: root, doors,
      cleanup: new Map([[1, { action: 'rebase', why: 'repair' }], [2, { action: 'rebase', why: 'repair' }]]),
      effects: { ready: () => ({ ok: false }), close: () => ({ ok: false }), launchPregate: () => ({ ok: false }),
        alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    const log = readFileSync(join(root, 'pr-triage.jsonl'), 'utf8');
    ctx.recorder.event('triage.dispatch', { sent, ledger: out.ledger });
    if (sent.join(',') !== '1,2') return simWorldFailure(`dispatch order ${sent}`);
    if (out.ledger[0]?.state !== 'failed' || !log.includes('host unavailable')) return simWorldFailure('failure not recorded');
    if (out.ledger[1]?.state !== 'launched') return simWorldFailure('second PR did not launch');

    // Exercise the real live repair door and process supervisor. The fake outside process
    // leaves a TERM-resistant child behind; that child would otherwise keep working.
    const marker = join(ctx.universeRoot, 'orphan-work');
    const calls: number[] = [];
    let expired = false;
    const ports = await liveJobPorts(async (_cmd, args) => {
      const n = Number(args[args.indexOf('one') + 1]);
      calls.push(n);
      if (n === 1) {
        const result = await spawnLand('sh', ['-c', '(trap "" TERM; sleep 2; echo late > "$1") & echo started; wait', 'fixture', marker],
          { cwd: ctx.universeRoot, env: process.env, timeoutMs: 200 });
        expired = true;
        return result;
      }
      return { status: 0, stdout: JSON.stringify({ pr: n, head: fleet[n - 1]!.head, result: 'up-to-date' }), stderr: '' };
    });
    const liveRoot = join(ctx.universeRoot, 'live');
    const liveDoors = standingJobs(liveRoot, now, { ...ports, repairHosts: () => [] });
    const started = Date.now();
    const replay = await runTriageShards({ inputs, fleet, facts: new Map(), policy: livePrTriagePolicy()!,
      fleetPolicy: parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')), now, home: liveRoot, doors: liveDoors,
      cleanup: new Map([[1, { action: 'rebase', why: 'repair' }], [2, { action: 'rebase', why: 'repair' }]]),
      effects: { ready: () => ({ ok: false }), close: () => ({ ok: false }), launchPregate: () => ({ ok: false }),
        alive: () => false, incidents: () => null }, jobs: {}, expired: () => expired });
    const elapsed = Date.now() - started;
    await new Promise(resolve => setTimeout(resolve, 2300));
    const liveLog = readFileSync(join(liveRoot, 'pr-triage.jsonl'), 'utf8');
    ctx.recorder.event('triage.timeout', { calls, elapsed, ledger: replay.ledger, orphan: existsSync(marker) });
    if (calls.join(',') !== '1,2') return simWorldFailure(`timeout dispatch order ${calls}`);
    if (elapsed > 5000) return simWorldFailure(`timeout did not end promptly: ${elapsed}ms`);
    if (replay.ledger[0]?.state !== 'failed' || !liveLog.includes('timed out')) return simWorldFailure('timeout not recorded');
    if (replay.ledger[1]?.state !== 'launched') return simWorldFailure('queue stopped after timeout');
    if (existsSync(marker)) return simWorldFailure('timed-out child continued working');
    return { ok: true };
  },
}];
