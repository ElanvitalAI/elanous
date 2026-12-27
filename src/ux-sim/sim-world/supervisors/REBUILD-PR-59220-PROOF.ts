import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { editFactsPolicy, emptyFleet, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

function same(value: unknown, expected: unknown) {
  return JSON.stringify(value) === JSON.stringify(expected);
}

async function failedEnrollmentProof(parent: string, passes: boolean) {
  const dir = mkdtempSync(join(parent, 'failed-enrollment-'));
  const ledgerPath = resourceLedgerPath(dir), policyFile = join(dir, 'facts.json');
  const world = spotWorld(dir, { now: new Date(), worldLedgerPath: ledgerPath, placedBatches: () => ({}) });
  const d = world.deps(), host = 'synthetic-worker';
  d.deskJobs = () => [];
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const ms = Date.now(), epoch = Math.floor(ms / 1000), { maxPatchLag, mirrorMaxMainAgeS } = loadReadinessContract();
  d.readiness = { policyFile, tipEpoch: epoch, role: { hqVersion: null, maxPatchLag, mirrorMaxMainAgeS, main: null }, ssh: async () => ({
    status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/work', 'modules=/work', 'native=ok', 'disk_free_kb=209715200', 'mem_total_kb=33554432',
      'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok', 'gate_mirror=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'git_name=sim', 'git_email=sim@example.invalid',
      'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'gate_mirror_main_epoch=1000', 'gate_mirror_now=1001', 'epoch=' + epoch, 'head_epoch=' + epoch,
    ].join('\n'),
  }) };
  const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
  const file = join(dir, 'machine-lifecycle/ledger.jsonl');
  mkdirSync(join(dir, 'machine-lifecycle')); mkdirSync(join(dir, 'host-readiness'));
  const tick = async () => {
    writeFileSync(join(dir, 'host-readiness/last.json'), JSON.stringify({ results: [] }));
    return machineTrigger({ input: { stage: 'live', vars: { stateRoot: dir } } }, false, d, hosts);
  };
  const failures: string[] = [], at = d.now.toISOString();
  try {
    checkResult(await setOpsValue({ key: 'machine-lifecycle.yaml#recovery_min', value: 1, by: 'GUARDIAN', why: 'Synthetic recovery' }, { stateRoot: dir })).pushTo(failures, 'set recovery_min');
    const offer = d.policy.replaceOffers.find(o => o.market === 'on-demand')!;
    saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: 'synthetic-id', publicIp: null, tailnetIp: '192.0.2.1', hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: at, stateAt: at, roles: ['gate'] }] });
    writeFileSync(file, JSON.stringify({ at, step: 'autopsy', fault: 'verify', old: 'original', fresh: host }) + '\n');
    if (!passes) d.readiness!.ssh = async () => ({ status: 255, stderr: '', stdout: '', startMs: 0, endMs: 1 });
    const result = await tick();
    if (!same(result.failed, passes ? [] : [host])) failures.push('failed-enrollment recovery result');
    if (!world.calls.includes('version:' + host)) failures.push('failed enrollment measured the host');
    if (world.calls.includes('terminate:' + host)) failures.push('failed enrollment terminated');
    if (!passes) {
      d.now = new Date(Date.parse(at) + 59000);
      if (!same((await tick()).plan, [])) failures.push('failed enrollment waits before retry');
      if (world.calls.includes('terminate:' + host)) failures.push('failed enrollment terminated while waiting');
    }
    d.now = new Date(Date.parse(at) + 60000);
    if (!same((await tick()).failed, passes ? [] : [host])) failures.push('failed enrollment later result');
    if (passes) {
      if (hosts().find(h => h.host === host)?.registryHealth !== 'ready') failures.push('salvaged worker is ready');
      if (world.fleet().workers[0]?.state !== 'ready') failures.push('salvaged fleet row is ready');
      if (!readFileSync(file, 'utf8').includes('"step":"live","outcome":"salvage"')) failures.push('salvage reached live');
    } else {
      if (world.calls.includes('terminate:' + host)) failures.push('failed verification terminated');
      if (world.fleet().workers[0]?.endedAt !== undefined) failures.push('failed verification ended worker');
    }
    if (!same((await tick()).plan, [])) failures.push('recovery has duplicate plan');
    return failures.length ? { ok: false as const, reason: 'RECOVERY proof boundary failed', diff: failures.join('; ') } : { ok: true as const };
  } finally { world.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
}

function checkResult(result: { ok: boolean }) {
  return { pushTo(target: string[], label: string) { if (!result.ok) target.push(label); } };
}

async function recoveryProof(root: string) {
  const dir = mkdtempSync(join(root, 'machine-recovery-'));
  const ledgerPath = resourceLedgerPath(dir), policyFile = join(dir, 'facts.json');
  const world = spotWorld(dir, { now: new Date(), worldLedgerPath: ledgerPath, placedBatches: () => ({}) });
  const d = world.deps(), host = 'synthetic-worker';
  d.deskJobs = () => [];
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const ms = Date.now(), epoch = Math.floor(ms / 1000);
  const { maxPatchLag, mirrorMaxMainAgeS } = loadReadinessContract();
  d.readiness = { policyFile, tipEpoch: epoch, role: { hqVersion: null, maxPatchLag, mirrorMaxMainAgeS, main: null }, ssh: async () => ({
    status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/work', 'modules=/work', 'native=ok', 'disk_free_kb=209715200', 'mem_total_kb=33554432',
      'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok', 'gate_mirror=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'git_name=sim', 'git_email=sim@example.invalid',
      'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'gate_mirror_main_epoch=1000', 'gate_mirror_now=1001',
      'epoch=' + epoch, 'head_epoch=' + epoch,
    ].join('\n'),
  }) };
  const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
  const file = join(dir, 'machine-lifecycle/ledger.jsonl');
  mkdirSync(join(dir, 'machine-lifecycle'));
  mkdirSync(join(dir, 'host-readiness'));
  const tick = async (outcome?: string) => {
    if (outcome) d.now = new Date(Math.max(Date.now(), d.now.getTime() + 1));
    const results = outcome ? [{ host, outcome, measuredAt: d.now.toISOString() }] : [];
    writeFileSync(join(dir, 'host-readiness/last.json'), JSON.stringify({ results }));
    return machineTrigger({ input: { stage: 'live', vars: { stateRoot: dir } } }, false, d, hosts);
  };
  const set = async (key: string, value: number) => (await setOpsValue({
    key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'Synthetic recovery',
  }, { stateRoot: dir })).ok;
  const failures: string[] = [];
  const check = (condition: boolean, label: string) => { if (!condition) failures.push(label); };
  try {
    check(await set('readiness_failures', 1), 'set readiness_failures');
    check(writeHost({ host, op: 'add', kind: 'vm', health: 'degraded', by: 'loop:guardian', reason: 'Synthetic failure',
      addTags: ['role:test-shard', 'role:gate', 'billing:ondemand'] }, { ledgerPath }).result === 'applied', 'register degraded host');
    editFactsPolicy(policyFile, rows => { rows[host] = { paid: true, paidApproved: true, roles: ['test-shard', 'gate'] }; });
    const place = () => gatePlacement(Date.now(), { event() {} }, dir, { slots: null,
      facts: hosts().map(h => ({ ...h, loadAt: new Date(Date.now() - 1000).toISOString(), load1: 1, ncpu: 32, memAvailGb: 64, diskFreeMb: 65536 })),
    })({ kind: 'tsc', purpose: 'tsc', candidates: [{ host }] });
    check(same(place(), []), 'degraded host is not placed');
    check(same((await tick('not-ready')).failed, []), 'first repair tick');
    check(world.calls.includes('version:' + host), 'repair measured the host');
    check(same((await tick('ready')).failed, []), 'recovery tick');
    check(readFileSync(file, 'utf8').includes('"step":"live","outcome":"recover"'), 'recovery reached live');
    check(same(place(), [host]), 'recovered host is placeable');

    for (const passes of [true, false]) {
      const result = await failedEnrollmentProof(root, passes);
      if (!result.ok) failures.push(result.diff);
    }
    return failures.length ? { ok: false as const, reason: 'RECOVERY proof boundary failed', diff: failures.join('; ') } : { ok: true as const };
  } finally {
    world.restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59220-PROOF',
  title: 'Machine recovery returns repaired and salvaged workers to live without deleting failed enrollment',
  async run(ctx) {
    const result = await recoveryProof(ctx.universeRoot);
    ctx.recorder.event('machine-recovery.boundaries', { pass: result.ok });
    return result;
  },
}];
