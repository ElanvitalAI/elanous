// Synthetic clock, registry and SSH transport. The sweep, judge, writer and admission checks are live.
// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited fd) is N/A here.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { measuredTags } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract, parseReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { permFact, spotFact } from '../ops/host-readiness-sandbox.js';

// Exercise the shipped contract without the emergency ledger override.
const contract = parseReadinessContract(readFileSync(readinessContractPath(), 'utf8')).contract!;
const loaded = loadReadinessPolicy();
const step = loaded.sweepIntervalMs!;
const start = Date.UTC(2026, 11, 21);
const fixed = permFact('sim-0', { paid: true });
const spot = spotFact('sim-1');

function scene(active = contract) {
  const policy = { ...loaded, lifecycle: active.lifecycle, capabilityAge: active.capabilityAge };
  const rows = new Map<string, ReadinessRow>();
  const hostTags = new Map<string, string[]>([[fixed.host, [...(fixed.tags ?? [])]], [spot.host, [...(spot.tags ?? [])]]]);
  const probes: string[] = [];
  const sweep = async (elapsed: number, lost = false) => {
    const now = start + elapsed;
    probes.length = 0;
    return sweepReadiness({
      policy, done: null, now: () => new Date(now), tipEpoch: start / 1000,
      role: { hqVersion: '1.0.0', maxPatchLag: active.maxPatchLag, mirrorMaxMainAgeS: active.mirrorMaxMainAgeS },
      hosts: [fixed, spot].map(h => ({ ...h, tags: hostTags.get(h.host), readiness: rows.get(h.host) })),
      ssh: async host => {
        probes.push(host);
        const offline = lost && host === spot.host;
        const stdout = ['tailnet=ok', 'bun=1', 'git=git', `node=v${policy.nodeMinMajor}.0`, 'repo=/test',
          'native=ok', 'disk_free_kb=99999999', 'mem_total_kb=99999999', `epoch=${now / 1000}`,
          `head_epoch=${start / 1000}`, 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'git_name=sim', 'git_email=sim@example.invalid',
          'root_free_kb=209715200', 'data_disk=ok', 'tailnet_name=ok', 'remote_peer=ok', 'gate_mirror=ok',
          'gate_mirror_main=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', `gate_mirror_main_epoch=${now / 1000}`, `gate_mirror_now=${now / 1000}`,
          'pty_spawn=ok', 'gate_runtime=ok', 'eln_version=1.0.0', 'brain_auth=ok'].join('\n');
        return { status: offline ? 255 : 0, stdout: offline ? '' : stdout, stderr: '', startMs: now, endMs: now };
      },
      writeRows: batch => {
        for (const { host, row } of batch) {
          rows.set(host, row);
          if (row.passed) hostTags.set(host, measuredTags(hostTags.get(host) ?? [], row.passed));
        }
        return batch.length;
      },
    });
  };
  const block = (lane: string, elapsed: number) =>
    readinessBlocks({ ...spot, readiness: rows.get(spot.host) }, lane, policy, null, active, start + elapsed);
  return { rows, probes, sweep, block };
}

test('ready spot remains eligible for fleet and gate after 20 minutes of unchanged probes', async () => {
  const { sweep, block, rows } = scene();
  const end = 20 * 60_000;
  const writes: number[] = [];
  for (let t = 0; t <= end; t += step) {
    await sweep(t);
    writes.push(Date.parse(rows.get(spot.host)!.at) - start);
  }
  for (const lane of ['ta-launch', 'pregate']) expect(block(lane, end)).toBeNull();
  expect(writes).toEqual([0, step, 2 * step, 3 * step, end]);
  // CAP-LEDGER-SPLIT (#49215): rowFor caps refresh at min(verdictMaxAgeS, ...capability_age_s), so fixed refreshes within 20m too.
  expect(rows.get(fixed.host)!.at).toBe(new Date(start + end).toISOString());
});

test('a reclaimed spot gets the first probe before expiry, never a fresh timestamp on SSH failure', async () => {
  const { sweep, block, rows, probes } = scene();
  await sweep(0);
  expect(probes).toEqual([fixed.host, spot.host]);
  const ttl = contract.lifecycle!.get('spot-vm')!.verdictMaxAgeS * 1000;
  expect(block('ta-launch', 0)).toBeNull();
  await sweep(ttl - step, true);
  expect(probes).toEqual([spot.host, fixed.host]);
  await sweep(ttl, true);
  expect(rows.get(spot.host)!.at).toBe(new Date(start).toISOString());
  for (const lane of ['ta-launch', 'pregate']) expect(block(lane, ttl + 1000)).toContain('readiness stale');
});

test('unchanged fixed VM waits until its own half-life', async () => {
  const { sweep, rows } = scene({ ...contract, capabilityAge: new Map() });
  const half = contract.lifecycle!.get('fixed-vm')!.verdictMaxAgeS * 1000 / 2;
  await sweep(0);
  await sweep(half - step);
  expect(rows.get(fixed.host)!.at).toBe(new Date(start).toISOString());
  await sweep(half);
  expect(rows.get(fixed.host)!.at).toBe(new Date(start + half).toISOString());
});

test('the writer loads the admission lifecycle and follows an adjusted spot window', async () => {
  expect(loaded.lifecycle).toEqual(loadReadinessContract().lifecycle);
  const lifecycle = new Map(contract.lifecycle!);
  lifecycle.set('spot-vm', { ...lifecycle.get('spot-vm')!, verdictMaxAgeS: 4 * step / 1000 });
  const { sweep, rows } = scene({ ...contract, lifecycle, capabilityAge: new Map() });
  await sweep(0);
  await sweep(step);
  expect(rows.get(spot.host)!.at).toBe(new Date(start).toISOString());
  await sweep(2 * step);
  expect(rows.get(spot.host)!.at).toBe(new Date(start + 2 * step).toISOString());
});
