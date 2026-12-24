// Done-when: A server without the sandbox package gets it from the readiness sweep itself, and the next sweep says so.
// Done-when: Only a server that takes implementation work is changed; any other one is measured and left as it is.
// Done-when: A server where that fails takes no subagent. A server that has it does, and the failing server keeps its other bodies.
//
// SERVER-HAS-THE-SANDBOX (12-23: no server had bubblewrap when the shell of subagents moved into it; every command ended with 127 and the
// conductor went on placing subagents there). The probe line, the install lines the sweep
// sends, the sweep's judge, the capability row and the placement are real. The package
// tool, the root door and the servers are synthetic, so nothing is installed anywhere.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { healMeasurements, sandboxOf } from '../../../kit/host-readiness/capability.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { rowFor, sweepHost, sweepHostSync, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { resourceProbes, sandboxInstall } from '../../../kit/host-readiness/resource-probes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

type Server = 'has-it' | 'gets-it' | 'cannot-get-it';
/** Two sweeps in the shell of a Linux server whose tools are ours. */
async function probe(root: string, server: Server): Promise<{ first: string; said: string; installs: string[] }> {
  const bin = join(root, server); mkdirSync(bin, { recursive: true });
  const log = join(root, `${server}.log`); writeFileSync(log, '');
  const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  symlinkSync('/bin/sh', join(bin, 'sh'));
  tool('uname', 'echo Linux');
  tool('sudo', '[ "$1" = -n ] && shift; exec "$@"');
  tool('timeout', 'shift; exec "$@"');
  tool('apt-get', `echo "$*" >> "${log}"; ${server === 'cannot-get-it' ? 'exit 100' : `case "$*" in *--no-download*) printf '#!/bin/sh\\nexit 0\\n' > "${bin}/bwrap"; /bin/chmod 755 "${bin}/bwrap";; esac`}`);
  tool('true', 'exit 0');
  if (server === 'has-it') tool('bwrap', 'exit 0');
  tool('nohup', 'exec "$@"');
  const line = resourceProbes.find(p => p.includes('bwrap='))!;
  // What the sweep really sends holds the install lines, after the measurements.
  const sentTo = async (f: HostFact): Promise<string> => {
    let sent = '';
    const deps: SweepDeps = { policy: loadReadinessPolicy(), done: null, hosts: [f], writeRows: rows => rows.length, now: () => new Date(), ssh: async (_host, script) => { sent = script; return { status: 0, stdout: 'os=Linux', stderr: '', startMs: 0, endMs: 1 }; } };
    await sweepHost(deps, f);
    return sent;
  };
  const sent = await sentTo(bare(server));
  assert.ok(sent.indexOf(sandboxInstall) > sent.indexOf(line), 'the sweep does not send the install');
  const other = await sentTo({ ...bare(server), roles: ['gate'] });   // a server that takes no implementation work
  assert.ok(other.includes(line) && !other.includes(sandboxInstall), 'a server that takes no implementation work was changed');
  const sweep = (script: string) => spawnSync('/bin/sh', ['-c', script], { env: { PATH: bin } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' }).stdout.trim();
  const first = sweep(line); sweep(`${sandboxInstall}\nwait`);
  return { first, said: sweep(line), installs: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const bare = (host: string): HostFact => ({ host, registeredAt: '2026-12-01T00:00:00Z', roles: ['hand'], tags: [], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 16, note: null, source: 'ledger', state: 'active', registryHealth: 'ready' });
/** The host fact the sweep would write from that answer. */
function measured(host: string, said: string): HostFact {
  const now = new Date(), policy = loadReadinessPolicy();
  const f = bare(host);
  const row = rowFor(sweepHostSync({ policy, done: null, now: () => now }, f, () => ({ status: 0, stdout: said, stderr: '', startMs: +now, endMs: +now })), undefined, policy)!;
  return { ...f, capability: healMeasurements({ verdict: 'ready', at: now.toISOString(), passed: row.passed ?? [], failed: row.failed ?? [], repoLagH: 0 }, null) };
}
/** One placement turn of the real conductor over these servers. */
async function place(root: string, hosts: Record<string, boolean | undefined>, goal: string): Promise<{ host: string; kind?: string }[]> {
  const allowed = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic ceiling' }, { stateRoot: root });
  assert.ok(allowed.ok, JSON.stringify(allowed));
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = new Date('2026-12-23T03:00:00Z'), p = loadFleetConductorPolicy(), sent: { host: string; kind?: string }[] = [];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, waveCanary: { canaries: [], released: true }, goals: { one: { id: 'one', title: 'one', done: '', version: 'sim', kind: 'implement', world: 'fleet',
    priority: 'P0', route: 'goal', why: '', status: 'verified', at: at.toISOString(), attempts: 0, triedHosts: [], goal, isolationTags: ['verb:make'] } } }));
  const ports = { hosts: () => Object.keys(hosts), batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 16 }), sandbox: host => hosts[host],
    accountPin: () => ({ account: null, why: 'synthetic' }), mergedOnMain: () => false,
    launch: (host, _batch, _goals, _env, kind) => { sent.push({ host, ...(kind ? { kind } : {}) }); return { ok: true, detail: 'synthetic' }; } } satisfies Partial<ConductorPorts>;
  nodePlace({ dir, runId: 'sandbox', now: at, policy: { ...p, yield: { ...p.yield, subagentShare: 1 } }, ports: ports as unknown as ConductorPorts });
  return sent;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVER-HAS-THE-SANDBOX',
  title: 'A server installs its missing sandbox by itself; one that cannot takes no subagent and keeps its other bodies',
  async run(ctx) {
    try {
      const got = Object.fromEntries(await Promise.all((['has-it', 'gets-it', 'cannot-get-it'] as const).map(async s => [s, await probe(ctx.universeRoot, s)] as const)));
      const box = Object.fromEntries(Object.entries(got).map(([s, g]) => [s, sandboxOf(measured(s, g.said))]));
      ctx.recorder.event('probe', { got, box });
      assert.deepEqual(box, { 'has-it': true, 'gets-it': true, 'cannot-get-it': false }, JSON.stringify(got));
      assert.equal(got['gets-it']!.first, 'bwrap=failed');
      assert.equal(got['has-it']!.installs.length, 0, 'a server that has it was touched');
      assert.ok(got['gets-it']!.installs.every(c => c.endsWith(' bubblewrap') && c.includes('--no-upgrade')), got['gets-it']!.installs.join(' | '));
      const goal = 'Make the part in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts';
      const alone = await place(join(ctx.universeRoot, 'alone'), { bare: box['cannot-get-it'] }, goal);
      const beside = await place(join(ctx.universeRoot, 'beside'), { boxed: box['gets-it'], bare: box['cannot-get-it'] }, goal);
      const unasked = await place(join(ctx.universeRoot, 'unasked'), { unasked: undefined }, goal);
      ctx.recorder.event('placed', { alone, beside, unasked });
      assert.deepEqual(alone, [{ host: 'bare', kind: 'child-harness' }], `the server without a sandbox lost its other bodies, or took a subagent: ${JSON.stringify(alone)}`);
      assert.deepEqual(beside, [{ host: 'boxed', kind: 'subagent' }], `the subagent did not go to the server that has a sandbox: ${JSON.stringify(beside)}`);
      assert.deepEqual(unasked, [{ host: 'unasked', kind: 'subagent' }], 'a server nobody has asked yet was closed');
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'a subagent was placed where it cannot run a command', diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
