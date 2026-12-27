import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { runOnRemote, resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { basePorts, goalRow } from '../fleet/fleet-place-spot-eligible-first.js';
import { batchHostFromFact, loadFleetConductorPolicy, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const now = Date.now();
const at = new Date(now).toISOString();
const passed = ['repo_fresh', 'data_disk', 'base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'pty_spawn', 'relay_status',
  'gate_mirror', 'gate_role', 'gate_runtime', 'eln_version'];
function fact(host: string, billing: string, load1: number, checks = passed): HostFact {
  const readiness = { verdict: 'ready' as const, at, failed: [], passed: checks, repoLagH: 0 };
  return { host, roles: ['hand', 'gate', 'test'], tags: [billing, 'role:hand', 'role:gate', 'role:test-shard'],
    preemptible: billing !== 'local', paid: billing !== 'local', paidApproved: true, hq: false,
    health: 'healthy', priority: 0, ncpu: 32, loadAt: at, load1, memAvailGb: 128, diskFreeMb: 65536,
    note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) };
}
// Canary evidence: two live spots that passed every check promote the spot-fleet/spot-shard lanes (READINESS-NEW-CHECK-CANARY).
const evidence = [fact('canary-spot-1', 'billing:spot', 0), fact('canary-spot-2', 'billing:spot', 0)].map(f => ({ ...f, registryHealth: 'ready' as const }));
const place = (facts: HostFact[], root: string) => gatePlacement(now, { event() {} }, root, { slots: null, facts, evidence });

test('20 verified cells, local full → relay-bounded warm-up → spot before disposable on-demand', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'fleet-demand-'));
  const root = join(scratch, 'state', 'fleet-conductor');
  mkdirSync(root, { recursive: true });
  const goals = Array.from({ length: 20 }, (_, i) => goalRow('cell-' + i, 'implement', i));
  const lost = { id: 'old', market: 'spot', host: 'gone', state: 'lost', lostAt: new Date(now - 12000).toISOString(), goals: [goals[0]!.id] };
  goals[0]!.batch = lost.id;
  writeFileSync(join(root, 'ledger.json'), JSON.stringify({ batches: { old: lost }, goals: Object.fromEntries(goals.map(g => [g.id, g])) }));
  let slots = 0;
  const w = spotWorld(root, { conductorDir: root, stageSlots: () => ({ stages: { impl: { localRoom: 0, queueDepth: 0 } } }),
    relayRoom: async () => ({ slots }) });
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    expect(w.fleet().workers).toHaveLength(0);
    slots = 6;
    w.tick(1);
    await w.walk('guardian-spot-workers');
    const workers = w.fleet().workers;
    expect(workers.map(h => h.market)).toEqual(['spot', 'spot']);
    expect(w.events().filter(e => e.kind === 'spot-forecast').at(-1)).toMatchObject({ forecast: 20, servable: 6, workers: 2 });
    const spot = fact(workers[0]!.host, 'billing:spot', 6);
    const local = fact('desk', 'local', 8);
    const fixed = fact('fallback', 'billing:ondemand', 0);
    const facts = [fixed, spot, local, { ...fact('spare', 'billing:fixed', 0), priority: 10 }];
    const rank = place(facts, root);
    const candidates = facts.map(({ host }) => ({ host, free: 1 }));
    const req = { kind: 'fleet-batch', purpose: 'ta-launch' as const, candidates };
    expect(rank(req)).toEqual([local.host, spot.host, fixed.host]);
    candidates[2]!.free = 0;
    expect(rank(req)).toEqual([spot.host, fixed.host]);
    const launched: string[] = [];
    const ports = basePorts({
      hosts: (_, request) => request ? rank({ ...req, ...request }) : facts.map(f => f.host),
      batchHost: host => batchHostFromFact(host === local.host ? { ...local, memAvailGb: 0 } : facts.find(f => f.host === host)),
      preemptible: host => host === spot.host,
      market: host => host === spot.host ? 'spot' : 'fixed',
      launch: host => { launched.push(host); return { ok: true, detail: 'accepted' }; },
    });
    nodePlace({ dir: root, now: new Date(now), runId: 'placement', policy: loadFleetConductorPolicy(), ports });
    expect(launched[0]).toBe(spot.host);
    expect(existsSync(join(scratch, 'fleet-canary.sqlite'))).toBe(true);
    expect(Object.values(readLedger({ dir: root }).batches).find(b => b.state === 'placed')?.market).toBe('spot');
    const first = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(e => e.kind === 'placed');
    expect(first).toMatchObject({ market: 'spot', recovered: [{ cell: goals[0]!.id, from: 'gone', recoveryMs: 12000 }] });
    for (const id of ['git_identity', 'work_tree', 'pty_spawn', 'relay_status']) {
      const missing = fact(spot.host, 'billing:spot', 0, passed.filter(x => x !== id));
      expect(place([missing], root)(req)).toEqual([]);
    }
    const native = fact(spot.host, 'billing:spot', 0, [...passed.filter(x => x !== 'relay_status'), 'brain_login']);
    expect(place([native], root)(req)).toEqual([spot.host]);
    expect(rank({ kind: 'review-body', purpose: 'review', candidates: [{ host: spot.host, route: 'hand-placement' }] })).toEqual([spot.host]);
  } finally { w.restoreEnv(); rmSync(scratch, { recursive: true, force: true }); }
});

test('queued tests and pregates ask only for missing room, with no warm-up over budget', async () => {
  for (const overBudget of [true, false]) {
    const root = mkdtempSync(join(tmpdir(), 'gate-demand-'));
    const w = spotWorld(root, { runRateUsd: () => overBudget ? 100 : 0, stageSlots: () => ({ stages: {
      test: { queueDepth: 4, localRoom: 1 }, pregate: { queueDepth: 5, localRoom: 2 },
    } }) });
    try {
      w.setPressure(false);
      await w.walk('guardian-spot-workers');
      expect(w.events().filter(e => e.kind === 'spot-forecast').map(e => [e.stage, e.servable])).toEqual([['test', 3], ['pregate', 3]]);
      expect(w.fleet().workers).toHaveLength(overBudget ? 0 : 2);
    } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  }
});

test('gate role → seed main, push from HQ, run a green remote check, refuse a rejecting mirror', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-receive-'));
  const host = 'worker';
  const bin = join(root, '.bun/bin');
  const repo = join(root, 'repo');
  const mirror = resolveGateRemoteSettings(undefined).mirror;
  const bare = join(root, mirror.slice(2));
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, HOME: root, GIT_SSH_COMMAND: join(bin, 'ssh'), GIT_SSH_VARIANT: 'ssh' };
  function run(cmd: string, args: string[], cwd = root) {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
    return { rc: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  try {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash
case "${'${@: -1}'}" in
  "eln --version") echo "1.0.0 ${'a'.repeat(40)}";;
  "unshare -rn true"*) exit 0;;
  *) cd "$HOME" && exec bash -c "${'${@: -1}'}";;
esac`, { mode: 0o755 });
    writeFileSync(join(bin, 'scp'), '#!/bin/bash\nargs=("${@: -2}"); cp "${args[0]}" "${args[1]#*:}"\n', { mode: 0o755 });
    const git = (...args: string[]) => {
      const r = run('git', args);
      if (r.rc) throw Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-qb', 'main', repo);
    writeFileSync(join(repo, 'package.json'), '{}');
    git('-C', repo, 'add', '.');
    git('-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'seed');
    const { gateMirror, verifyPush, gitIdentity } = catchupArg(loadSpotPolicy(), null, mirror);
    const onboard = () => run('bash', [resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh'), 'version', host,
      JSON.stringify({ gateMirror, verifyPush, gitIdentity, repoDir: repo })]);
    expect(onboard()).toMatchObject({ rc: 0, stderr: '' });
    const copy = readFileSync(join(bin, 'scp'), 'utf8');
    writeFileSync(join(bin, 'scp'), '#!/bin/sh\nexit 1\n');
    expect(onboard().rc).not.toBe(0);
    writeFileSync(join(bin, 'scp'), copy);
    expect(onboard().rc).toBe(0);
    const commit = git('-C', repo, 'rev-parse', 'HEAD');
    git('-C', repo, 'update-ref', 'refs/remotes/origin/main', commit);
    expect(git('-C', bare, 'rev-parse', 'main')).toBe(commit);
    expect(git('-C', bare, 'for-each-ref', 'refs/elanous/readiness')).toBe('');
    const probe = resourceProbes.find(s => s.includes('gate_mirror=ok'))!;
    const measure = () => run('bash', ['-c', 'R="$HOME/repo"; ' + probe]).stdout.trim();
    expect(measure()).toContain('gate_mirror=ok');
    expect(place([fact(host, 'billing:spot', 0)], root)({ purpose: 'pregate', kind: 'pregate', candidates: [{ host }] })).toEqual([host]);
    const result = runOnRemote({ repo, host, mirror, commit, slotDir: join(root, 'slots'), argv: ['test', '-f', 'package.json'] },
      { local: run, ssh: (_, script) => run('bash', ['-c', script.replaceAll('/var/tmp', root)]) });
    expect(result).toMatchObject({ kind: 'ran', rc: 0 });
    writeFileSync(join(bare, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(measure()).not.toContain('gate_mirror=ok');
    expect(onboard().stderr).toContain('gate mirror push verification failed');
    const broken = fact(host, 'billing:spot', 0, passed.filter(x => x !== 'gate_mirror'));
    for (const purpose of ['pregate', 'tsc', 'test-run'] as const) {
      expect(place([broken], root)({ purpose, kind: purpose, candidates: [{ host }] })).toEqual([]);
      const noCanaries = gatePlacement(now, { event() {} }, root, { slots: null, facts: [broken], evidence: [] });
      expect(noCanaries({ purpose, kind: purpose, candidates: [{ host }] })).toEqual([]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
