import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import rawPolicy from '../../../graphs/policies/union-live.yaml';
import { liveMapReducePorts } from '../../graph-runner/map-reduce-handlers.js';
import { runGraph } from '../../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { runMapReduceMap, type MapReducePorts } from '../../worker/map-reduce.js';
import { HostOfflineError } from '../../worker/subagent-scale-out.js';
import { appendReceiptRow } from '../receipt/index.js';

const goal = 'M5-UNION-LIVE-RUN-5X2';
// Each command child reports its own process and machine after its check passes.
// No test output, host names or environment variables go into the receipt.
const command = `
import { hostname } from 'node:os';
import { createHash } from 'node:crypto';
const [run, timeout, check] = process.argv.slice(1);
const result = Bun.spawnSync([process.execPath, 'test', '--timeout', timeout, check], {stdout:'ignore', stderr:'ignore'});
if (!result.success) process.exit(1);
const host = createHash('sha256').update(hostname().toLowerCase().split('.')[0]).digest('hex');
console.log([run, check, host, process.pid].join('|'));
`;

export async function runUnionVerification(root: string, ports: MapReducePorts, runId: string = randomUUID()) {
  const policy = rawPolicy as { checks: string[]; min_members: number; min_hosts: number; test_timeout_ms: number };
  const checks = [...new Set<string>(policy.checks)];
  const minimum = (n: number, floor: number) => Number.isSafeInteger(n) ? Math.max(floor, n) : floor;
  const membersRequired = minimum(policy.min_members, 5); // M5 contract floor
  const hostsRequired = minimum(policy.min_hosts, 2); // M5 contract floor
  const failures = new Set<string>();
  const lessons = new Set<string>();
  const offline = new Set<string>();
  function failure(key: string) {
    if (failures.has(key)) lessons.add(key);
    failures.add(key);
  }
  const map = await runMapReduceMap({
    description: goal,
    shards: checks.map((payload, i) => ({ id: `${runId}-check-${i}`, payload })),
    run: { kind: 'command', argv: ['bun', '-e', command, runId, String(Math.min(120_000, minimum(policy.test_timeout_ms, 5000))), '{shard}'] },
    ports: {
      ...ports,
      // Reserve one local member. Send the rest through the live overflow door.
      localCeiling: Math.min(ports.localCeiling, 1),
      hosts: () => ports.hosts().filter(h => !offline.has(h.name)),
      async runLocal(env, signal) {
        try {
          const result = await ports.runLocal(env, signal);
          if (!result.ok) failure(env.argv!.at(-1)!);
          return result;
        } catch (error) {
          failure(env.argv!.at(-1)!);
          throw error;
        }
      },
      async runRemote(env, host, ...args) {
        try {
          const result = await ports.runRemote(env, host, ...args);
          if (!result.ok) failure(env.argv!.at(-1)!);
          return result;
        } catch (error) {
          if (error instanceof HostOfflineError) {
            offline.add(host);
            failure('offline:' + host);
          } else failure(env.argv!.at(-1)!);
          throw error;
        }
      },
    },
  });
  const members = new Set<string>();
  const hosts = new Set<string>();
  const missing: string[] = [];
  for (const [i, check] of checks.entries()) {
    const row = map.rows.find(r => r.shard === `${runId}-check-${i}`);
    const [run, task, host, pid, extra] = row?.output.trim().split('|') ?? [];
    if (!row?.ok || run !== runId || task !== check || !host || !/^[a-f0-9]{64}$/.test(host)
        || !pid || !/^[1-9]\d*$/.test(pid) || extra !== undefined) {
      missing.push(check);
      continue;
    }
    members.add(`${host}/${pid}`);
    hosts.add(host);
  }
  const summary = { goal, runId, members: members.size, hosts: hosts.size, repeatedFailures: lessons.size,
    leasesLeft: map.leasesLeft, missing };
  if (missing.length || lessons.size || map.cancelled || map.leasesLeft) {
    const state = await runGraph(join(import.meta.dir, '../../../graphs/units/autopsy.yaml'), {
      runId: `${runId}-autopsy`, deps: { root }, quiet: true,
      input: { ask: goal, prior: {}, context: offline.size
        ? { death: { kind: 'run-died', ref: runId, cls: 'pod-vanished', text: missing.join(', ') } }
        : { run: { taskId: runId, feature: goal, status: 'failed', stage: 'gate-failed' } } },
    });
    // A repeated failure exhausts automatic recovery even if the classifier suggests retry.
    return { ...summary, ok: false, autopsy: state.path.at(-1), next: lessons.size ? 'needs-human' : state.path.at(-1) };
  }
  if (members.size < membersRequired || hosts.size < hostsRequired) {
    return { ...summary, ok: false, next: 'Restore worker capacity and rerun the goal.' };
  }
  appendReceiptRow(join(root, 'union-receipts.jsonl'), { ...summary, kind: 'union', status: 'PASS',
    workers: [...members], at: new Date().toISOString() });
  return { ...summary, ok: true };
}

if (import.meta.main) {
  const result = await runUnionVerification(effectiveInstanceRoot(), await liveMapReducePorts());
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
