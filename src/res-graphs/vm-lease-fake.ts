/**
 * LEASE-PROVIDER-ADAPTER-AZURE — a fake provider for the sim world and the test universe (ELANOUS_VM_CLOUD_FAKE=<state.json>).
 * Same idempotency contract as the Azure seam (ensure = no duplicate · deleteGroup = no-op when absent). Knobs: `failOnce` fails one
 * step once (resume path) · `evict(group)` plays a spot eviction · `leak` names resources a group delete leaves behind (the E2 path).
 * Never wired to a real provider.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { VmCloud, VmTarget } from './vm-lease.js';

export interface FakeVmState {
  subscription: string | null; egressIp: string | null;
  groups: Record<string, Record<string, string>>;
  /** group → resource names in it */
  resources: Record<string, string[]>;
  /** group → vm power */
  power: Record<string, 'running' | 'deallocated'>;
  /** group → admin rule sources */
  rules: Record<string, string[]>;
  /** a password the seam was handed (only its length — the fake never keeps the value) */
  passwordLengths: number[];
  failOnce: string[]; leak: string[]; calls: string[]; nextIp: number;
}
export const emptyFakeVmState = (): FakeVmState => ({
  subscription: 'sub-sim-0000', egressIp: '198.51.100.7', groups: {}, resources: {}, power: {}, rules: {}, passwordLengths: [], failOnce: [], leak: [], calls: [], nextIp: 20,
});

export function fakeVmCloud(state: FakeVmState, persist: () => void = () => {}): VmCloud & { evict(group: string, how?: 'delete' | 'deallocate'): void } {
  const op = <T>(name: string, fn: () => T): T => {
    state.calls.push(name);
    const i = state.failOnce.indexOf(name);
    if (i >= 0) { state.failOnce.splice(i, 1); persist(); throw new Error(`fake ${name} failed`); }
    const out = fn(); persist(); return out;
  };
  const g = (t: VmTarget) => t.lease.resourceGroup;
  return {
    subscription: () => state.subscription,
    egressIp: () => state.egressIp,
    ensureGroup: (t) => op('group', () => {
      const have = state.groups[g(t)];
      if (have && (have.owner !== 'guardian-lease' || have.lease !== t.lease.id)) throw new Error(`resource group ${g(t)} exists but is not this lease's`);
      state.groups[g(t)] ??= { ...t.tags }; state.resources[g(t)] ??= [];
      return `/subscriptions/${t.shape.subscription}/resourceGroups/${g(t)}`;
    }),
    ensureVm: (t, password) => op('vm', () => {
      if (!state.groups[g(t)]) throw new Error(`group ${g(t)} absent`);
      const list = state.resources[g(t)]!;
      if (!list.includes(t.vmName)) {
        state.passwordLengths.push(password().length);
        for (const r of [t.vmName, `${t.vmName}-nsg`, `${t.vmName}-ip`, `${t.vmName}-vnet`, `${t.vmName}VMNic`, `${t.vmName}_OsDisk`]) if (!list.includes(r)) list.push(r);
        state.power[g(t)] = 'running';
      } else if (state.power[g(t)] === 'deallocated') state.power[g(t)] = 'running';
      return { vm: t.vmName, vmId: `/subscriptions/${t.shape.subscription}/resourceGroups/${g(t)}/providers/Microsoft.Compute/virtualMachines/${t.vmName}`,
        nic: `${t.vmName}VMNic`, publicIp: `${t.vmName}-ip`, ip: `203.0.113.${state.nextIp++}`, nsg: `${t.vmName}-nsg`, disk: `${t.vmName}_OsDisk`, vnet: `${t.vmName}-vnet` };
    }),
    ensureAdminAccess: (t, nsg) => op('access', () => {
      if (!state.resources[g(t)]?.includes(nsg)) throw new Error(`nsg ${nsg} absent`);
      if (!t.lease.adminSources.length) throw new Error('no admin sources');
      state.rules[g(t)] = [...t.lease.adminSources];
      return ['eln-admin'];
    }),
    power: (t) => {
      if (!state.groups[g(t)] || !state.resources[g(t)]?.includes(t.vmName)) return 'absent';
      return state.power[g(t)] ?? 'running';
    },
    deleteGroup: (t) => op('delete', () => {
      if (!state.groups[g(t)]) return;
      const left = (state.resources[g(t)] ?? []).filter((r) => state.leak.includes(r));
      if (left.length) { state.resources[g(t)] = left; return; } // the provider kept something (a locked disk …) — the group stays
      delete state.groups[g(t)]; delete state.resources[g(t)]; delete state.power[g(t)]; delete state.rules[g(t)];
    }),
    leftovers: (t) => {
      if (!state.groups[g(t)]) return [];
      const res = state.resources[g(t)] ?? [];
      return res.length ? res : [`group ${g(t)} (empty)`];
    },
    evict: (group, how = 'delete') => {
      if (how === 'deallocate') { state.power[group] = 'deallocated'; persist(); return; }
      // Delete eviction: the VM, its disk and NIC go (delete options); NSG/IP/VNet stay in the group
      const vm = (state.resources[group] ?? []).find((r) => !/-nsg$|-ip$|-vnet$|VMNic$|_OsDisk$/.test(r));
      state.resources[group] = (state.resources[group] ?? []).filter((r) => r !== vm && !r.endsWith('VMNic') && !r.endsWith('_OsDisk'));
      delete state.power[group]; persist();
    },
  };
}

/** The test universe door: a JSON state file named by ELANOUS_VM_CLOUD_FAKE. */
export function fakeVmCloudFromEnv(path = process.env.ELANOUS_VM_CLOUD_FAKE ?? ''): VmCloud {
  if (!path) throw new Error('ELANOUS_VM_CLOUD_FAKE not set');
  const state: FakeVmState = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : emptyFakeVmState();
  const persist = () => writeFileSync(path, JSON.stringify(state, null, 1), { mode: 0o600 });
  persist();
  return fakeVmCloud(state, persist);
}
