// Contract scene: exercise the shipped registry, guardian round and allocator, not a mock allocator.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { hostRowOf } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-KEEPS-THE-TEST-MACHINES',
  title: 'The guardian keeps test machines available without touching personal machines',
  async run(ctx) {
    const root = mkdtempSync('/tmp/test-machines-scene-');
    try {
      const product = await import('../../../kit/test-machines/index.js');
      const file = join(root, 'machines.json');
      const machines = [
        { id: 'prl', kind: 'windows', processor: 'arm64', carrier: 'mac', entry: { prlctl: 'Windows 11' }, purposes: ['landing'], snapshot: 'clean', owner: 'guardian' },
        { id: 'cloud', kind: 'windows', processor: 'x64', entry: { ssh: 'cloud' }, purposes: ['landing'], snapshot: 'clean', owner: 'guardian', cloud: true },
        { id: 'personal', kind: 'windows', processor: 'arm64', carrier: 'mac', entry: { prlctl: 'Personal' }, purposes: ['landing'], snapshot: 'clean', owner: 'person', personal: true },
      ];
      writeFileSync(file, JSON.stringify(machines));
      const now = new Date(Date.UTC(2026, 11, 27) + ctx.seed * 1000);
      const check = (v: unknown, message: string) => { if (!v) throw new Error(message); };
      let current = now;
      const registry = await product.openTestMachines({ root, clock: () => current });
      await registry.importFile(file);
      check((await registry.list()).length === 3, 'first import must retain every row');
      check(machines.every(m => !hostRowOf(foldWorld(readResourceLedger(resourceLedgerPath(root)), now).actors, m.id)), 'test rows must never enter ordinary fleet');
      const observations = { mac: { reachable: true, vms: ['Windows 11', 'Personal', 'Unregistered'] }, cloud: { reachable: true } };
      const gaps = await registry.round(observations, ['windows', 'tablet']);
      check(gaps.filter((g: { code: string; owner: string }) => g.code === 'unregistered-vm' && g.owner).length === 1, 'one owned unregistered VM gap');
      check(gaps.filter((g: { code: string; owner: string }) => g.code === 'no-free-kind' && g.owner).length === 1, 'one owned missing kind gap');
      const first = await registry.acquire({ kind: 'windows', purpose: 'landing', asker: 'one' });
      check(first?.row.id === 'prl', 'Windows selects free Parallels');
      const second = await registry.acquire({ kind: 'windows', processor: 'x64', purpose: 'landing', realX64: true, asker: 'two' });
      check(second?.row.id === 'cloud' && second.reason, 'real x64 selects cloud with reason');
      check(first?.row.id !== second?.row.id, 'leases must be exclusive');
      check(!(await registry.acquire({ kind: 'windows', purpose: 'landing', asker: 'three' })), 'personal machine cannot be leased');
      check(!(foldWorld(readResourceLedger(resourceLedgerPath(root)), now).actors.find(a => a.id === 'test-machine:personal')?.meta.testMachineSeen), 'personal machine was not observed or changed');
      writeFileSync(file, JSON.stringify([...machines, { id: 'tablet', kind: 'tablet', processor: 'arm64', entry: { mcp: 'tablet' }, purposes: ['landing'], snapshot: 'clean', owner: 'guardian' }]));
      await registry.importFile(file);
      check((await registry.round({ mac: { reachable: true, vms: ['Windows 11', 'Personal'] }, cloud: { reachable: true }, tablet: { reachable: true } }, ['tablet'])).length === 0, 'repaired gaps end');
      // A dead requester cannot hold a machine after the policy TTL.
      current = new Date(+current + 31 * 60_000);
      check((await registry.acquire({ kind: 'windows', purpose: 'landing', asker: 'after-expiry' }))?.row.id === 'prl', 'expired lease is free');
      current = new Date(+current + 31 * 60_000);
      writeFileSync(file, JSON.stringify([...machines, { id: 'prl-backup', kind: 'windows', processor: 'arm64', carrier: 'laptop', entry: { prlctl: 'Windows 11' }, purposes: ['landing'], snapshot: 'clean', owner: 'guardian' }]));
      await registry.importFile(file);
      await registry.round({ mac: { reachable: false }, laptop: { reachable: true, vms: ['Windows 11'] }, cloud: { reachable: true }, tablet: { reachable: true } }, []);
      check((await registry.list()).some(r => r.id === 'prl'), 'sleeping carrier row retained');
      check((await registry.acquire({ kind: 'windows', purpose: 'landing', asker: 'asleep' }))?.row.id === 'prl-backup', 'sleeping carrier skipped for next free Parallels');
      await registry.round({ mac: { reachable: true, vms: ['Windows 11', 'Personal'] }, laptop: { reachable: true, vms: ['Windows 11'] }, cloud: { reachable: true }, tablet: { reachable: true } }, []);
      check((await registry.acquire({ kind: 'windows', purpose: 'landing', asker: 'woken' }))?.row.entry.prlctl === 'Windows 11', 'spaced VM name survives registry and observation');
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
