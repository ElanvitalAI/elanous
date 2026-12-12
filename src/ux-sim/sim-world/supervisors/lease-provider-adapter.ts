// SIM-WORLD supervisors · LEASE-PROVIDER-ADAPTER (cell LEASE-PROVIDER-ADAPTER-AZURE · 대표 12-10 22:1x «수호자 임대 문에 Azure 공급자가 없다»):
// the guardian lease door's vm shape against the fake provider (src/res-graphs/vm-lease-fake.ts) — zero cost, no cloud.
//   LEASE-PROVIDER-ADAPTER   (C1 · E1 · E2) request → active row holds provider · subscription · RG · vm id · image · NSG; aws/gcp refuse
//                            a Windows OS by name; adopt without a field is refused naming it; a leftover keeps the row open with one card
//   LEASE-PROVIDER-ADAPTER-2 (C2) stop → group delete → 잔재 0 → stopped with hours/cost · expiry stops by itself · spot eviction → retry
//   LEASE-PROVIDER-ADAPTER-3 (C3) adopt with every field → stopped by the same group delete (no cloud-vm.sh fixed RG / host map)
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFakeVmState, fakeVmCloud } from '../../../res-graphs/vm-lease-fake.js';
import { adoptVm, loadVmLeases, loadVmPolicy, requestVm, requestVmStop, tickVmLeases, type VmLease } from '../../../res-graphs/vm-lease.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MS_PER_MINUTE = 60_000; // 출처: ms per minute

function world(ctx: SimWorldScenarioContext, tag: string) {
  const root = mkdtempSync(join(ctx.universeRoot, `vm-lease-${tag}-s${ctx.seed}-`));
  const state = emptyFakeVmState();
  const cloud = fakeVmCloud(state);
  const policy = loadVmPolicy();
  const vault = new Map<string, string>();
  const cards: string[] = [];
  const t0 = new Date(Date.parse('2026-12-21T00:00:00.000Z') + ctx.seed * MS_PER_MINUTE);
  let now = t0;
  const deps = { cloud, policy, now: () => now, card: (l: VmLease) => { cards.push(l.id); },
    secrets: { set: (id: string, v: string) => { vault.set(id, v); }, get: (id: string) => vault.get(id), delete: (id: string) => { vault.delete(id); } } };
  const ask = (provider = 'azure', os: 'linux' | 'windows11' | 'windows-server' = 'windows11', ttlMin = 120) =>
    requestVm(root, policy, { provider, os, ttlMin, reason: `sim seed ${ctx.seed}`, requester: 'OP', subscription: cloud.subscription(), egressIp: cloud.egressIp() }, now);
  return { root, state, cloud, policy, vault, cards, t0, ask, tick: () => tickVmLeases(root, deps) ?? [], rows: () => loadVmLeases(root), at: (d: Date) => { now = d; } };
}
const fail = (reason: string, diff?: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: diff === undefined ? reason : JSON.stringify(diff) });

async function sceneCreate(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'c1');
  const os = (['windows11', 'windows-server', 'linux'] as const)[ctx.seed % 3]!; // 출처: three OS values of res-vm-providers.yaml
  if (!w.ask('azure', os).ok) return fail('request-refused');
  if (w.tick().map((m) => m.to).join() !== 'active') return fail('not-active', w.rows());
  const l = w.rows()[0]!;
  const need = [l.provider === 'azure', !!l.subscription, l.resourceGroup.startsWith('rg-eln-lease-'), !!l.resources.vmId, !!l.image, !!l.resources.nsg, !!l.resources.ip];
  if (need.includes(false)) return fail('row-fields', l);
  if (JSON.stringify(l).includes(w.vault.get(l.adminSecret) ?? '<none>')) return fail('password-in-ledger');
  for (const p of ['aws', 'gcp']) { const r = w.ask(p, 'windows11'); if (r.ok || r.code !== 'os-unsupported') return fail(`${p}-windows-not-refused`, r); }
  try { adoptVm(w.root, w.policy, { provider: 'azure', vm: 'x', os: 'windows11', size: 'Standard_D4s_v5', startedAt: w.t0.toISOString(), endsAt: new Date(w.t0.getTime() + MS_PER_MINUTE).toISOString(), reason: 'r', requester: 'OP' }, w.t0); return fail('adopt-missing-accepted'); }
  catch (e) { if (!String((e as Error).message).includes('--subscription is required')) return fail('adopt-wrong-field', String(e)); }
  w.state.leak.push(`${l.resources.vm}_OsDisk`);
  requestVmStop(w.root, l.id, w.t0); w.tick(); w.tick();
  if (w.rows()[0]!.state !== 'stopping' || w.cards.length !== 1) return fail('leftover-not-held', { state: w.rows()[0]!.state, cards: w.cards });
  ctx.recorder.event('lease-provider-adapter:c1', { seed: ctx.seed, os, group: l.resourceGroup });
  return { ok: true };
}

async function sceneStop(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'c2');
  w.ask(); w.tick();
  const g = w.rows()[0]!.resourceGroup;
  w.cloud.evict(g);
  if (w.tick().map((m) => m.to).join() !== 'active' || w.rows()[0]!.evictions !== 1) return fail('eviction-not-retried', w.rows());
  const end = new Date(w.t0.getTime() + (ctx.seed % 2 === 0 ? 30 : 121) * MS_PER_MINUTE); // 출처: even seeds stop by hand, odd seeds pass the 120-min ttl
  w.at(end);
  if (ctx.seed % 2 === 0) requestVmStop(w.root, w.rows()[0]!.id, end);
  if (w.tick().map((m) => m.to).join() !== 'stopped') return fail('not-stopped', w.rows());
  const l = w.rows()[0]!;
  if (Object.keys(w.state.groups).length || w.vault.size || !(l.costUsd! > 0)) return fail('remnants', { groups: w.state.groups, vault: w.vault.size, cost: l.costUsd });
  if (l.stopReason !== (ctx.seed % 2 === 0 ? 'requester' : 'expired')) return fail('stop-reason', l.stopReason);
  ctx.recorder.event('lease-provider-adapter:c2', { seed: ctx.seed, why: l.stopReason, hours: l.hours, costUsd: l.costUsd });
  return { ok: true };
}

async function sceneAdopt(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = world(ctx, 'c3');
  const rg = `rg-hand-${ctx.seed}`;
  w.state.groups[rg] = {}; w.state.resources[rg] = ['winhand', 'winhand-nsg', 'winhandVMNic', 'winhand-ip'];
  const l = adoptVm(w.root, w.policy, { provider: 'azure', subscription: 'sub-sim-0000', resourceGroup: rg, vm: 'winhand', os: 'windows11', size: 'Standard_D4s_v5',
    startedAt: w.t0.toISOString(), endsAt: new Date(w.t0.getTime() + 60 * MS_PER_MINUTE).toISOString(), reason: 'hand made', requester: 'OP' }, w.t0); // 출처: a one-hour hand VM
  if (l.state !== 'active') return fail('adopt-not-active', l);
  requestVmStop(w.root, rg, w.t0);
  if (w.tick().map((m) => m.to).join() !== 'stopped' || w.state.groups[rg]) return fail('adopted-not-deleted', w.state);
  ctx.recorder.event('lease-provider-adapter:c3', { seed: ctx.seed, group: rg });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LEASE-PROVIDER-ADAPTER', title: 'vm lease door: azure request → row holds provider·subscription·RG·vm id·image·NSG · aws/gcp Windows refused · adopt field refused · leftover held + one card', engines: ['legacy', 'graph'], run: sceneCreate },
  { id: 'LEASE-PROVIDER-ADAPTER-2', title: 'vm lease door: spot eviction → retry · stop or expiry → group delete → 잔재 0 → stopped with cost', engines: ['legacy', 'graph'], run: sceneStop },
  { id: 'LEASE-PROVIDER-ADAPTER-3', title: 'vm lease door: a fully adopted hand-made VM is stopped by the same group delete (no fixed RG / host map)', engines: ['legacy', 'graph'], run: sceneAdopt },
];
