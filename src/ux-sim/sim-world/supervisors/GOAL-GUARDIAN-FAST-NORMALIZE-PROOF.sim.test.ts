import { spawnSync } from 'node:child_process';
import { brainProbe, liveApply } from '../../../kit/host-readiness/normalize.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sweepStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { type HostFact } from '../../../kit/resource-facts/types.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { watchFacts } from '../../../loops/guardian-facts-watch.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { emptyFleet, nodeRetire, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const roots: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'guardian-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('one graph sweep repairs identity and access independently and publishes only verified checks', async () => {
  const root = temp(), now = new Date(), calls: string[] = [];
  const host = (name: string, approved = true): HostFact => ({
    host: name, roles: ['hand'], state: 'active', registryHealth: 'onboarding', health: 'healthy',
    tags: ['billing:fixed'], paid: true, paidApproved: approved, hq: false, source: 'ledger', priority: 1, ncpu: null, note: null,
  });
  const result = await sweepStep(root, {
    hosts: [host('joining'), host('held'), host('unauthorized', false)], now: () => now, tipEpoch: null, done: null,
    tabRoots: { root, seatRoot: root },
    ssh: async name => {
      const fixed = calls.includes(name + '/fixed-kit') && name !== 'held';
      const stdout = Object.entries({ epoch: +now / 1000, tailnet: 'ok', node: 'v26.0.0', bun: '1', git: '2',
        disk_free_kb: 1e9, mem_total_kb: 1e8, native: 'ok', repo: '/repo', work_tree: 'true', origin_url: 'https://example.invalid/repo.git', codex: 'ok',
        gate_runtime: fixed ? 'ok' : 'missing:guard', git_name: fixed ? 'worker' : '', git_email: fixed ? 'worker@example.invalid' : '',
        brain_auth: calls.includes(name + '/brain-auth') ? 'ok' : 'missing' }).map(([k, v]) => k + '=' + v).join('\n');
      return { stdout, stderr: '', status: 0, startMs: +now, endMs: +now };
    },
    apply: async (action, h) => {
      calls.push(h.host + '/' + action);
      if (h.host === 'held' && action === 'fixed-kit') throw Error('held');
      return true;
    },
    writeRows: rows => rows.length,
  });
  expect(calls.sort()).toEqual(['held/brain-auth', 'held/fixed-kit', 'joining/brain-auth', 'joining/fixed-kit']);
  expect(result.outcome).toBe('fail');
  expect(result.unverified).toEqual(['held']);
  // source: #64081 (READINESS-ONE-SERVER-IS-NOT-THE-ROUND, graphs/loop-agents/guardian/nodes/host-readiness-report.ts):
  // one unverified host does not fail the entire round in verifyStep, so verifyStep reports outcome='ok' while
  // explicitly naming the unverified host in `attention` rather than passing silently.
  const verified = verifyStep(root, +now);
  expect(verified).toMatchObject({ outcome: 'ok', measured: 3 });
  expect(String(verified.attention)).toContain('held: repair not confirmed');
  const report = JSON.parse(readFileSync(join(root, 'host-readiness/last.json'), 'utf8'));
  expect(report.results[0].checks.find((check: { id: string }) => check.id === 'eln_version')).toMatchObject({
    ok: false, value: 'unmeasured — HQ version unavailable',
  });
  expect(report.results[0].passed).toContain('git_identity');
  expect(report.results[0].passed).toContain('brain_auth');
  expect(report.results[0].brainAuth).toBe('ok');
  expect(report.results[1].passed).not.toContain('git_identity');
});

test('saturated HQ and both survival slots still admit the facts runner within one minute', async () => {
  const root = temp(), repo = resolve(import.meta.dir, '../../../..'), db = openTriggerRegistry(root);
  const now = new Date(), starts: string[] = [];
  const holders = ['busy'];
  const deps = tickDeps({ now: () => now, hqGate: null, isolate: null, postCard: async () => 'sent',
    launcher: { root: repo, timeouts: { ...loadRunTimeoutPolicy(), hqMax: holders.length, reserve: undefined,
      startRate: { max: holders.length, windowSec: loadRunTimeoutPolicy().startRate!.windowSec } }, load: () => ({ load1: 38, ncpu: 18 }), // 출처: GUARDIAN-FAST-NORMALIZE HQ observation, one start fills the synthetic lane
      alive: () => true, stop: () => 'stopped',
      async start(row) { return { pid: 1000 + starts.push(row.graphId), pidStartedAt: now.toISOString() }; },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  try {
    for (const id of [...holders, 'guardian-vm-lease', 'guardian-survival', 'guardian', 'ordinary']) {
      const source = id.startsWith('guardian') ? id : 'guardian-vm-lease';
      const decl = readTriggerDecl('graphs/triggers/' + source + '.yaml', repo);
      registerTrigger(db, { ...decl, graphId: id }, { now, packageRoot: repo });
      requestFire(db, id, now);
      await tickTriggers(db, deps, { only: id });
    }
    expect(starts).toEqual(['busy', 'guardian-vm-lease', 'guardian-survival', 'guardian']);
  } finally { db.close(); }
}, 30000);

test('independent watchdog opens one incident at the ledger deadline and closes on successful write', async () => {
  const root = temp(), now = new Date(), at = now.toISOString();
  const io = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
  const dir = join(root, 'loop-agents/guardian');
  mkdirSync(dir, { recursive: true });
  const write = (lastWrite: string) => writeFileSync(join(dir, 'facts-freshness.json'), JSON.stringify({ at, lastWrite }));
  write(new Date(+now - 120000).toISOString());
  watchFacts(root, now, at, io);
  expect(readIncidents(io)).toHaveLength(0);
  expect((await setOpsValue({ key: 'host-availability.yaml#availability.facts_no_write_min', value: '2',
    by: 'GUARDIAN', why: 'exercise deadline' }, { stateRoot: root })).ok).toBe(true);
  watchFacts(root, now, at, io);
  watchFacts(root, now, at, io);
  expect(readIncidents(io).map(i => i.key)).toEqual(['guardian-facts-stall']);
  write(at);
  watchFacts(root, now, at, io);
  expect(readIncidents(io)[0]?.state).toBe('resolved');
});

test('a held idle retirement cannot prevent cleanup of a failed VM', async () => {
  const w = spotWorld(temp()), d = w.deps(), offer = d.policy.offers.find(o => o.market === 'spot')!;
  const at = w.now.toISOString();
  const workers = (['ready', 'failed'] as const).map(state => {
    const host = d.newHost!(offer);
    w.cloud[host] = { state: 'running' };
    w.registry[host] = {};
    return { host, state, offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market,
      zone: offer.zone, type: offer.type, instanceId: host, launchedAt: at, stateAt: at, hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: null };
  });
  saveFleet(d, { ...emptyFleet(), workers });
  writeFileSync(join(d.root, 'spot-workers/decision.json'), JSON.stringify({ choice: 'retire', host: workers[0]!.host }));
  d.lifecycleIdle = async () => { throw Error('idle hold'); };
  expect(await nodeRetire(d)).toMatchObject({ held: [workers[0]!.host], done: [workers[1]!.host] });
  expect(w.cloud[workers[0]!.host]?.state).toBe('running');
});

test('live kit installs portable runtime files and fills only missing identity fields in an isolated home', async () => {
  const home = temp(), source = temp(), policy = loadReadinessPolicy();
  const h: HostFact = { host: 'joining', roles: ['hand'], hq: false, paid: true, paidApproved: true,
    health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' };
  const run = (script: string) => spawnSync('sh', ['-c', script], {
    cwd: home, env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8',
  });
  const tools = policy.gateRuntimeFiles.filter(f => !f.startsWith('.bun/'));
  for (const file of tools) {
    mkdirSync(join(source, file, '..'), { recursive: true });
    writeFileSync(join(source, file), 'fixture');
  }
  const apply = liveApply(policy, async (_, script) => ({ ...run(script), startMs: 0, endMs: 0 }), source);
  expect(run('git config --global user.name existing').status).toBe(0);
  expect(await apply('fixed-kit', h, ['git_identity', 'gate_runtime'])).toBe(true);
  expect(run('git config --global user.name').stdout.trim()).toBe('existing');
  expect(run('git config --global user.email').stdout).toContain('@');
  for (const file of tools) expect(readFileSync(join(home, file), 'utf8')).toBe('fixture');
  expect(run(brainProbe(h)).stdout.trim()).toBe('brain_auth=missing');
  expect(brainProbe({ ...h, preemptible: true })).toContain('brain relay status');
});
