import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { parse } from 'yaml';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { emptyPoolReason } from '../../../kit/gate-desk/capacity.js';
import { liveReadinessGate, readinessCurrent } from '../../../kit/host-readiness/index.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { liveSsh, liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, PURPOSE_ROLE } from '../../../kit/resource-facts/route.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { editFactsPolicy, emptyFleet, liveDeps, nodeOnboard, saveFleet } from '../../../res-graphs/spot-workers.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { spotFact } from '../ops/host-readiness-sandbox.js';

const repo = resolve(import.meta.dir, '../../../..');
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function universe() {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'readiness-tick-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function answer(native = 'ok') {
  const ms = Date.now();
  const epoch = Math.round(ms / 1000);
  return { status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
    'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
    'repo=/work', 'modules=/work', 'native=' + native, 'disk_free_kb=209715200', 'mem_total_kb=33554432',
    'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'remote_peer=ok', 'gate_mirror=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true', 'git_name=sim', 'git_email=sim@example.invalid',
    'gate_mirror_main=0123456789abcdef0123456789abcdef01234567', 'gate_mirror_main_epoch=' + epoch, 'gate_mirror_now=' + epoch,
    'epoch=' + epoch, 'head_epoch=' + epoch,
  ].join('\n') };
}

const THINK_CHILDREN = 6;
const readinessContract = loadReadinessContract();
const simulatedRole = { hqGeneration: null, hqVersion: null, maxPatchLag: readinessContract.maxPatchLag,
  mirrorMaxMainAgeS: readinessContract.mirrorMaxMainAgeS, main: null };

function clock(root: string, start: () => void) {
  const db = openTriggerRegistry(root);
  cleanup.push(() => db.close());
  const decl = readTriggerDecl('graphs/triggers/host-readiness.yaml', repo);
  const timeouts = loadRunTimeoutPolicy();
  let now = new Date();
  let pid = 1000;
  const stopped: number[] = [];
  const deps = tickDeps({ now: () => now, postCard: async () => 'card', launcher: {
    root: repo, timeouts: { ...timeouts, reserve: undefined, startRate: undefined },
    alive: id => !stopped.includes(id), stop: id => { stopped.push(id); return 'stopped'; },
    async start(row) {
      if (row.graphId === decl.graphId) start();
      return { pid: ++pid, pidStartedAt: now.toISOString() };
    },
  } }, root, repo);
  deps.vars.seatState = root;
  if (deps.tickShort) deps.tickShort = { ...deps.tickShort, max: THINK_CHILDREN, busyMax: THINK_CHILDREN };
  async function fire(graphId = decl.graphId, lane: 'think' | 'reflex' | undefined = decl.lane) {
    registerTrigger(db, { ...decl, graphId, lane: lane === 'think' ? undefined : lane }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  }
  return { fire, stopped, cap: timeouts.reflex!.runTimeoutSec,
    advance(s: number) { now = new Date(now.getTime() + s * 1000); },
    async saturate() {
      for (let i = 0; i < THINK_CHILDREN; i++) {
        const events = await fire('think-' + i, 'think');
        expect(events.some(e => e.event === 'launched')).toBe(true);
      }
    } };
}


async function scene(off: boolean, native = 'ok') {
  const root = universe();
  const ledgerPath = resourceLedgerPath(root);
  const policyFile = join(root, 'facts.json');
  const live = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
  expect(live.readiness?.ssh).toBe(liveSsh);
  const world = spotWorld(root, { now: new Date(), worldLedgerPath: ledgerPath });
  const d = world.deps();
  const offer = d.policy.offers.find(o => o.market === 'spot')!;
  const host = d.newHost!(offer);
  world.cloud[host] = { state: 'running' };
  const facts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts.find(f => f.host === host)!;
  const gate = liveReadinessGate();
  const refusal = () => emptyPoolReason({ lane: 'pregate' }, { gate, hosts: [facts()],
    roles: new Map([['pregate', PURPOSE_ROLE.pregate]]) }, 0, false);
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const observed: string[] = [];
  if (!off) d.readiness = { policyFile, role: simulatedRole, tipEpoch: Math.floor(Date.now() / 1000), ssh: async name => {
    observed.push(name, facts().registryHealth!, refusal().cls);
    return answer(native);
  } };
  const at = d.now.toISOString();
  saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: null, publicIp: null,
    tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'onboarding', launchedAt: at, stateAt: at }] });
  // The periodic run takes its snapshot before the new worker registers. Only the same-pass probe can admit it.
  let sweep: Promise<unknown> | undefined;
  const tick = clock(root, () => { sweep = sweepStep(root, { hosts: [], tipEpoch: null, role: simulatedRole }); });
  await tick.saturate();
  const events = await tick.fire(undefined, off ? 'think' : undefined);
  await sweep;
  expect(await nodeOnboard(d, host)).toMatchObject({ outcome: native === 'ok' ? 'ok' : 'fail' });
  expect(facts().registryHealth).toBe('ready');
  return { ledgerPath, events, observed, host, row: readinessCurrent(facts()), placement: eligibility(facts(), 'pregate'), refusal: refusal() };
}

test('6/6 think children: reflex sweep launches and a later onboarding enters pregate in the same pass', async () => {
  const s = await scene(false);
  expect(s.events.some(e => e.event === 'launched')).toBe(true);
  expect(s.observed).toEqual([
    s.host, 'ready', 'spot-held-readiness',
    s.host, 'ready', 'spot-held-readiness',
  ]);
  expect(s.row?.verdict).toBe('ready');
  expect(s.placement.ok).toBe(true);
  // A slower periodic probe started during onboarding must not supersede the current verdict.
  const prior = { ...s.row!, verdict: 'not-ready' as const, probeHealthRevision: s.placement.fact.registryHealthRevision! - 1 };
  expect(readinessCurrent({ ...s.placement.fact, readiness: prior })).toBeUndefined();
  expect(liveWriteRows([{ host: s.host, row: prior }], s.ledgerPath)).toBe(0);
  expect(liveWriteRows([{ host: s.host, row: prior }], s.ledgerPath)).toBe(0);
  const current = resourceFacts({ ledgerPath: s.ledgerPath, fresh: true }).hosts.find(f => f.host === s.host);
  expect(current && readinessCurrent(current)?.verdict).toBe('ready');
});

test('mutation: think sweep and no onboard probe leave the same worker unmeasured', async () => {
  const s = await scene(true);
  // GUARDIAN-FAST-NORMALIZE: host-readiness owns a dedicated tick-spawn share, so even a think-lane sweep is no longer
  // deferred by 6/6 think children — the periodic snapshot still predates the worker, so without the onboard probe it stays unmeasured.
  expect(s.events.some(e => e.event === 'deferred')).toBe(false);
  expect(s.row).toBeUndefined();
  expect(s.placement.why).toBe('readiness spot-shard unmeasured');
  expect(s.refusal.cls).toBe('spot-held-readiness');
});

test('missing node-pty stays out of pregate and an active relay identified by policy still explains the refusal', async () => {
  const s = await scene(false, 'fail:node-pty');
  expect(s.row?.verdict).toBe('not-ready');
  expect(s.row?.failed).toContain('node_modules');
  expect(s.placement.ok).toBe(false);
  const relay = { ...s.placement.fact, host: 'fixture', preemptible: undefined };
  const spots = { gate: liveReadinessGate(), hosts: [relay], roles: new Map([['pregate', PURPOSE_ROLE.pregate]]) };
  expect(emptyPoolReason({ lane: 'pregate' }, spots, 0, false).cls).toBe('spot-held-readiness');
  expect(emptyPoolReason({ lane: 'pregate' }, { ...spots, hosts: [{ ...relay, state: 'retired' }] }, 0, false).cls).toBe('catalog-empty');
});

test('reflex timeout stops the launch, keeps completed verdicts and rotates the next sweep', async () => {
  const root = universe();
  const ledgerPath = resourceLedgerPath(root);
  const policy = liveReadinessGate().policy!;
  const size = policy.sweep.concurrency;
  const hosts = Array.from({ length: size + 1 }, (_, i) => spotFact('worker-' + i));
  const starts: string[][] = [];
  let run: Promise<unknown> | undefined;
  const tick = clock(root, () => {
    const calls: string[] = [];
    starts.push(calls);
    run = sweepStep(root, { policy, hosts, tipEpoch: null, role: simulatedRole,
      ssh: async host => {
        calls.push(host);
        if (starts.length === 1 && host !== hosts[0]!.host) return new Promise(() => {});
        return answer();
      },
      writeRows: rows => liveWriteRows(rows, ledgerPath),
    });
  });
  const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'));
  const total = ['sweep', 'verify', 'autopsy'].reduce((ms, node) => ms + recipes['host-readiness-' + node].timeout_ms, 0);
  expect(total / 1000).toBeLessThan(tick.cap); // recipe milliseconds vs reflex run_timeout_sec
  const ready = () => resourceFacts({ ledgerPath, fresh: true }).hosts.filter(h => readinessCurrent(h)?.verdict === 'ready').map(h => h.host);
  await tick.fire();
  await new Promise(r => setImmediate(r));
  expect(ready()).toEqual([hosts[0]!.host]);
  tick.advance(tick.cap + 1);
  await tick.fire();
  expect(tick.stopped).toHaveLength(1);
  expect(ready()).toContain(hosts[0]!.host);
  if (starts.length === 1) {
    tick.advance(tick.cap);
    await tick.fire();
  }
  expect(starts[1]?.[0]).toBe(hosts[size]!.host);
  await run;
  expect(ready()).toHaveLength(hosts.length);
});

test('a hung ssh and its TERM-resistant child stop at the probe deadline', async () => {
  const root = universe();
  const path = process.env.PATH;
  writeFileSync(join(root, 'ssh'), `#!/bin/sh
trap '' TERM
sleep 30 &
echo $$ $!
wait
`, { mode: 0o700 });
  let probe;
  try {
    process.env.PATH = root + ':' + path;
    probe = liveSsh('fixture', 'probe', 250);
  } finally { process.env.PATH = path; }
  const result = await probe;
  expect(result.status).toBeNull();
  expect(result.stderr).toContain('timeout');
  const pids = result.stdout.trim().split(' ').map(Number);
  expect(pids).toHaveLength(2);
  for (const pid of pids) {
    expect(Number.isSafeInteger(pid)).toBe(true);
    const ps = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)]);
    expect(ps.stdout.toString().trim()).toMatch(/^(Z.*)?$/);
  }
});
