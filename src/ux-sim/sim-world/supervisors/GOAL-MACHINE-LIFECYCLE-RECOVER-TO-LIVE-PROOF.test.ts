import { expect, test } from 'bun:test';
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

function scene() {
  const root = mkdtempSync('/tmp/recover-machine-');
  const ledgerPath = resourceLedgerPath(root), policyFile = join(root, 'facts.json');
  const w = spotWorld(root, { now: new Date(), worldLedgerPath: ledgerPath, placedBatches: () => ({}) });
  const d = w.deps(), host = 'synthetic-worker';
  d.deskJobs = () => [];
  d.onboardSafety = { sourceTree: d.onboardSafety!.sourceTree };
  d.facts.register = (name, row) => editFactsPolicy(policyFile, rows => { rows[name] = row; });
  const ms = Date.now(), epoch = Math.floor(ms / 1000);
  const { maxPatchLag, mirrorMaxMainAgeS } = loadReadinessContract();
  d.readiness = { policyFile, tipEpoch: epoch, role: { hqVersion: null, maxPatchLag, mirrorMaxMainAgeS, main: null }, ssh: async () => ({
    status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/work', 'modules=/work', 'native=ok', 'disk_free_kb=209715200', 'mem_total_kb=33554432',
      'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'tailnet_addrs=192.0.2.1', 'remote_peer=ok', 'gate_mirror=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'work_tree=true', 'git_name=sim', 'git_email=sim@example.invalid',
      'epoch=' + epoch, 'head_epoch=' + epoch, 'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'gate_mirror_main_epoch=' + epoch, 'gate_mirror_now=' + epoch, 'origin_url=https://example.invalid/sim.git',
    ].join('\n'),
  }) };
  const hosts = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts;
  const file = join(root, 'machine-lifecycle/ledger.jsonl');
  mkdirSync(join(root, 'machine-lifecycle'));
  mkdirSync(join(root, 'host-readiness'));
  const tick = async (outcome?: string) => {
    if (outcome) d.now = new Date(Math.max(Date.now(), d.now.getTime() + 1));
    const results = outcome ? [{ host, outcome, measuredAt: d.now.toISOString() }] : [];
    writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({ results }));
    return machineTrigger({ input: { stage: 'live', vars: { stateRoot: root } } }, false, d, hosts);
  };
  const set = async (key: string, value: number) => expect((await setOpsValue({
    key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'Synthetic recovery',
  }, { stateRoot: root })).ok).toBe(true);
  return { root, d, host, w, hosts, file, tick, set, ledgerPath, close() { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); } };
}

test('fixed repair → later pass → live → load-scored placement', async () => {
  const { root, host, w, hosts, tick, set, ledgerPath, file, close } = scene();
  try {
    await set('readiness_failures', 1);
    expect(writeHost({ host, op: 'add', kind: 'vm', health: 'degraded', by: 'loop:guardian', reason: 'Synthetic failure',
      addTags: ['role:test-shard', 'role:gate', 'billing:ondemand'] }, { ledgerPath }).result).toBe('applied');
    editFactsPolicy(join(root, 'facts.json'), rows => { rows[host] = { paid: true, paidApproved: true, roles: ['test-shard', 'gate'] }; });
    const place = () => gatePlacement(Date.now(), { event() {} }, root, { slots: null,
      facts: hosts().map(h => ({ ...h, loadAt: new Date(Date.now() - 1000).toISOString(), load1: 1, ncpu: 32, memAvailGb: 64, diskFreeMb: 65536 })),
    })({ kind: 'tsc', purpose: 'tsc', candidates: [{ host }] });
    expect(place()).toEqual([]);
    expect((await tick('not-ready')).failed).toEqual([]);
    expect(w.calls).toContain('version:' + host);
    expect((await tick('ready')).failed).toEqual([]);
    expect(readFileSync(file, 'utf8')).toContain('"step":"live","outcome":"recover"');
    expect(place()).toEqual([host]);
  } finally { close(); }
}, 30000);

for (const passes of [true, false]) test('failed verification without sweep membership → ' + (passes ? 'live' : 'checked again later, never deleted'), async () => {
  const { d, host, w, hosts, tick, set, file, close } = scene();
  try {
    await set('recovery_min', 1);
    const offer = d.policy.replaceOffers.find(o => o.market === 'on-demand')!;
    const at = d.now.toISOString();
    saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, offerId: offer.id, host, instanceId: 'synthetic-id', publicIp: null,
      tailnetIp: '192.0.2.1', hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: at, stateAt: at, roles: ['gate'] }] });
    writeFileSync(file, JSON.stringify({ at, step: 'autopsy', fault: 'verify', old: 'original', fresh: host }) + '\n');
    if (!passes) d.readiness!.ssh = async () => ({ status: 255, stderr: '', stdout: '', startMs: 0, endMs: 1 });
    expect((await tick()).failed).toEqual(passes ? [] : [host]);
    expect(w.calls).toContain('version:' + host);
    expect(w.calls).not.toContain('terminate:' + host);
    if (!passes) {
      d.now = new Date(Date.parse(at) + 59000);
      expect((await tick()).plan).toEqual([]);
      expect(w.calls).not.toContain('terminate:' + host);
    }
    d.now = new Date(Date.parse(at) + 60000);
    expect((await tick()).failed).toEqual(passes ? [] : [host]);
    if (passes) {
      expect(hosts().find(h => h.host === host)?.registryHealth).toBe('ready');
      expect(w.fleet().workers[0]?.state).toBe('ready');
      expect(readFileSync(file, 'utf8')).toContain('"step":"live","outcome":"salvage"');
    } else {
      expect(w.calls).not.toContain('terminate:' + host);
      expect(w.fleet().workers[0]?.endedAt).toBeUndefined();
    }
    expect((await tick()).plan).toEqual([]);
  } finally { close(); }
}, 30000);
