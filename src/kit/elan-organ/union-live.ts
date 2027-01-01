import { unionCard } from './union-card.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import rawPolicy from '../../../graphs/policies/union-live.yaml';
import { liveMapReducePorts } from '../../graph-runner/map-reduce-handlers.js';
import { runGraph } from '../../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { UniverseCapture } from '../../worker/remote-universe.js';
import { runMapReduceMap, type MapReducePorts } from '../../worker/map-reduce.js';
import { HostOfflineError } from '../../worker/subagent-scale-out.js';
import { appendReceiptRow } from '../receipt/index.js';

// Each command child reports its own process and machine after its check passes.
// No test output, host names or environment variables go into the receipt.
const command = `
import { hostname } from 'node:os';
import { createHash } from 'node:crypto';
const [run, timeout, check] = process.argv.slice(1);
const result = Bun.spawnSync([process.execPath, 'test', '--timeout', timeout, check], {stdout:'ignore', stderr:'ignore'});
if (!result.success) process.exit(1);
const host = createHash('sha256').update(hostname().trim().toLowerCase()).digest('hex');
console.log([run, check, host, process.pid].join('|'));
`;

export async function runUnionVerification(root: string, ports: MapReducePorts, runId: string = randomUUID(), profile?: string) {
  const profiles = rawPolicy.profiles as Record<string, { goal: string; min_members: number; min_hosts: number; copies: number }>;
  const selected = profile ? profiles[profile] : undefined;
  if (profile && !selected) throw Error(`Unknown union verification profile: ${profile}`);
  const policy = { ...rawPolicy, ...selected };
  const goal = selected?.goal ?? 'M5-UNION-LIVE-RUN-5X2';
  const copies = selected ? Math.min(10, Math.max(1, Math.trunc(selected.copies) || 1)) : 1;
  const checks = Array.from({ length: copies }, () => [...new Set<string>(policy.checks)]).flat();
  const minimum = (n: number, floor: number) => Number.isSafeInteger(n) ? Math.max(floor, n) : floor;
  const membersRequired = minimum(policy.min_members, 5); // M5 contract floor
  const hostsRequired = minimum(policy.min_hosts, 2); // M5 contract floor
  const failures = new Set<string>();
  const lessons = new Set<string>();
  const offline = new Set<string>();
  const dispatched = new Map<string, number>();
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
      hosts: () => {
        const available = ports.hosts().filter(h => !offline.has(h.name));
        if (!selected) return available;
        const ready = available.filter(h => h.online && h.freeSlots > 0);
        const least = Math.min(...ready.map(h => dispatched.get(h.name) ?? 0));
        return ready.filter(h => (dispatched.get(h.name) ?? 0) === least);
      },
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
      reserveRemote: (host) => {
        dispatched.set(host, (dispatched.get(host) ?? 0) + 1);
      },
      async runRemote(env, host, ...args) {
        try {
          const result = await ports.runRemote(env, host, ...args);
          if (!result.ok) failure(env.argv!.at(-1)!);
          return result;
        } catch (error) {
          if (error instanceof HostOfflineError) {
            offline.add(host);
            // A host is only the recovery signal. The lesson belongs to the
            // check, so the same check failing on another host is repeated.
            failure(env.argv!.at(-1)!);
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

export { runUnionImplementation } from './union-impl.js';

export async function runUnionCli(args: string[], root: string, output: {
  tty: boolean; write: (text: string) => void;
}, ports?: MapReducePorts) {
  const { parseArgs } = await import('node:util');
  const { values } = parseArgs({ args, options: { card: { type: 'boolean' }, json: { type: 'boolean' }, cell: { type: 'string' }, goal: { type: 'string' }, 'dry-run': { type: 'boolean' }, slices: { type: 'string' }, 'verification-profile': { type: 'string' } } });
  if (values.card && values.json) throw Error('Choose either --card or --json');
  if (values['verification-profile'] && values.cell) throw Error('--verification-profile cannot be combined with --cell');
  if ((values['dry-run'] || values.slices) && !values.cell) throw Error('--dry-run and --slices require --cell');
  if (values.goal && !values.cell) throw Error('--goal requires --cell');
  const result = values.cell
    ? await (await import('./union-impl-live.js')).liveUnionImplementation(root, values.cell,
      values.goal ? await Bun.file(values.goal).text() : undefined, process.cwd(),
      { dryRun: values['dry-run'], units: values.slices ? JSON.parse(await Bun.file(values.slices).text()) : undefined })
    : await runUnionVerification(root, ports ?? await liveMapReducePorts('ours'), undefined, values['verification-profile']);
  output.write(values.card || (output.tty && !values.json) ? unionCard(result) : JSON.stringify(result));
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = await runUnionCli(process.argv.slice(2), effectiveInstanceRoot(), {
    tty: !!process.stdout.isTTY, write: text => console.log(text),
  });
}
