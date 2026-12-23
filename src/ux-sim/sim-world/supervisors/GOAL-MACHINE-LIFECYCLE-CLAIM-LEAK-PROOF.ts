import { expect } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineLifecycle, policy, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
export function scene(paid = true, preemptible = false, ready = true) {
  const root = mkdtempSync(join(tmpdir(), 'machine-sim-'));
  const calls: string[] = [];
  const h = { host: 'worker', paid, preemptible, paidApproved: true, hq: false, roles: [], health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' } as const;
  const doors: MachineDoors = {
    async provision() { calls.push('launch'); return 'fresh'; },
    async join(name) { calls.push('join ' + name); }, async verify() { calls.push('verify'); return ready; },
    live() { calls.push('live'); }, withdraw() { calls.push('withdraw'); }, busy() { calls.push('work finished'); return false; },
    retire() { calls.push('retired'); }, async deleteDevice() { calls.push('deleted'); },
    async terminate() { calls.push('terminated'); }, async reuse() { calls.push('reuse'); }, escalate(step) { calls.push('fault ' + step); },
  };
  const tick = async (n: number, diskPercent = 96, outcome = 'ready') => (await machineSwitchesOn(root),
    machineLifecycle(root, h, { measuredAt: new Date(n).toISOString(), diskPercent, outcome }, doors));
  const dir = join(root, 'machine-lifecycle');
  const claim = join(dir, h.host + '.json.pending');
  const rows = () => readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { calls, tick, root, doors, dir, claim, rows };
}

export async function claimLeakProof() {
  const s = scene();
  s.doors.provision = async () => {
    s.calls.push('launch');
    throw Error('Tailnet HTTP 401');
  };
  for (const n of [1, 2]) await expect(s.tick(n)).rejects.toThrow('failed at provision');
  expect(s.calls).toEqual(['launch', 'fault provision: Tailnet HTTP 401', 'launch', 'fault provision: Tailnet HTTP 401']);
  expect(s.rows().filter(r => r.step === 'provision').map(r => r.error)).toEqual(['Tailnet HTTP 401', 'Tailnet HTTP 401']);
  expect(s.rows().filter(r => r.step === 'decide').map(r => r.outcome)).toEqual(['replace', 'replace']);
  expect(existsSync(s.claim)).toBe(false);
}

export function ageClaim(path: string) {
  const past = new Date(Date.now() - (policy.drain_seconds + 1) * 1000);
  utimesSync(path, past, past);
}

export async function staleClaimProof() {
  const s = scene();
  mkdirSync(s.dir);
  writeFileSync(s.claim, new Date(0).toISOString());
  await s.tick(1);
  expect(s.calls).toEqual([]);
  expect(existsSync(s.claim)).toBe(true);
  ageClaim(s.claim);
  await s.tick(2);
  expect(s.rows().filter(r => r.step === 'decide').map(r => r.outcome)).toEqual(['keep', 'stale-claim-removed', 'replace']);
  expect(s.calls[0]).toBe('launch');
  expect(existsSync(s.claim)).toBe(false);
}
