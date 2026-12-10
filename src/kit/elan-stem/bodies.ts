import { lineageTarget, requestsFor } from './index.js';

export type BodyKind = 'capsule' | 'ta-pod' | 'hand-tab' | 'harness-child' | 'subagent';
export interface BodyDecl {
  kind: BodyKind; warm: string[]; reset: string[]; reuse_max: number;
  residue: { orphan_minutes: number; worktree: boolean; credentials: boolean };
  hosts: string[]; refuse_hosts: string[]; min: number; max: number;
}
export interface BodyPolicy {
  bodies: BodyDecl[]; idle_zero_minutes: number; immune_min: number; immune_recipe: string;
  general_recipe: string; weights: Record<string, number>;
}
export interface BodyObservation {
  id: string; kind: BodyKind; host: string; status: 'cold' | 'idle' | 'busy' | 'finished';
  reset: 'none' | 'success' | 'failed'; reuse_count: number; contaminated: boolean;
  orphan_minutes: number; worktree: boolean; credentials: boolean; lineage?: string;
}
export interface Demand {
  queue: number; stale: number; review: number; must_fix: number; antigens: number; zero_since: number;
}
export function planBodyLifecycle(input: { bodies: BodyPolicy; demand: Demand; observed: readonly BodyObservation[]; now: number }) {
  const { bodies: policy, demand, now } = input;
  const warm: { kind: BodyKind; count: number; existing_ids: string[]; create_count: number; steps: string[] }[] = [];
  const differentiate: { id: string; kind: BodyKind; lineage: string; recipe: string }[] = [];
  const reset: { id: string; kind: BodyKind; steps: string[] }[] = [];
  const retire: { id: string; kind: BodyKind; reason: string }[] = [];
  const residue: { id: string; kind: BodyKind; orphan_minutes: number; worktree: boolean; credentials: boolean }[] = [];
  const eligible: BodyObservation[] = [];
  const ordered = [...input.observed].sort((a, b) => a.id.localeCompare(b.id));
  for (const row of ordered) {
    const decl = policy.bodies.find(b => b.kind === row.kind);
    if (!decl) throw new Error(`Unknown body kind: ${row.kind}`);
    const dirty = row.orphan_minutes > decl.residue.orphan_minutes || row.worktree !== decl.residue.worktree || row.credentials !== decl.residue.credentials;
    if (dirty) residue.push({ id: row.id, kind: row.kind, orphan_minutes: row.orphan_minutes, worktree: row.worktree, credentials: row.credentials });
    if (decl.refuse_hosts.includes(row.host) || !decl.hosts.includes(row.host)) continue;
    if (row.status === 'busy') {
      eligible.push(row);
      continue;
    }
    const reason = row.reset === 'failed' ? 'reset-failed' : row.reuse_count >= decl.reuse_max ? 'reuse-max' : row.contaminated ? 'contaminated' : undefined;
    if (reason) { retire.push({ id: row.id, kind: row.kind, reason }); continue; }
    if (row.status === 'finished') { reset.push({ id: row.id, kind: row.kind, steps: decl.reset }); continue; }
    if (dirty || (row.reuse_count > 0 && row.reset !== 'success')) continue;
    eligible.push(row);
  }
  const requests = requestsFor(policy.weights, demand as unknown as Record<string, number>);
  const noDemand = requests === 0;
  const idleMinutes = noDemand ? Math.max(0, (now - demand.zero_since) / 60_000) : 0;
  const immuneNeeded = Math.max(0, policy.immune_min - eligible.filter(r => r.lineage === 'immune' && r.status === 'busy').length);
  const immuneCandidates = eligible.filter(r => r.status === 'idle').sort((a, b) => Number(b.lineage === 'immune') - Number(a.lineage === 'immune') || a.id.localeCompare(b.id));
  const reserved = new Set(immuneCandidates.slice(0, immuneNeeded).map(r => r.id));
  if (demand.antigens > 0) {
    for (const row of immuneCandidates.slice(0, Math.max(immuneNeeded, 1))) {
      differentiate.push({ id: row.id, kind: row.kind, lineage: 'immune', recipe: policy.immune_recipe });
      reserved.add(row.id);
    }
  }
  let generalNeeded = requestsFor(policy.weights, { ...demand, antigens: 0 });
  for (const row of eligible.filter(r => r.status === 'idle' && !reserved.has(r.id))) {
    if (generalNeeded-- <= 0) break;
    differentiate.push({ id: row.id, kind: row.kind, lineage: 'stem', recipe: policy.general_recipe });
  }
  for (const decl of policy.bodies) {
    const rows = eligible.filter(r => r.kind === decl.kind);
    const present = ordered.filter(r => r.kind === decl.kind && decl.hosts.includes(r.host) && !decl.refuse_hosts.includes(r.host) && !retire.some(x => x.id === r.id)).length;
    const busy = rows.filter(r => r.status === 'busy' || reserved.has(r.id) || differentiate.some(d => d.id === r.id)).length;
    const target = lineageTarget({ min: decl.min, max: decl.max, requests, idleMinutes, idleZeroMinutes: policy.idle_zero_minutes, count: rows.length, busy, hostRoom: decl.max, budgetRoom: decl.max, eligible: true });
    const cold = rows.filter(r => r.status === 'cold');
    const coldToWarm = Math.min(cold.length, Math.max(0, target.target - (rows.length - cold.length)));
    const need = Math.max(0, Math.min(decl.max - present + coldToWarm, target.grow + coldToWarm));
    if (need > 0) {
      const existing_ids = cold.slice(0, Math.min(coldToWarm, need)).map(row => row.id);
      warm.push({ kind: decl.kind, count: need, existing_ids, create_count: need - existing_ids.length, steps: [...decl.warm] });
    }
    const excess = rows.filter(r => (r.status === 'idle' || r.status === 'cold') && !reserved.has(r.id) && !differentiate.some(d => d.id === r.id));
    for (const row of excess.slice(0, target.cool)) retire.push({ id: row.id, kind: row.kind, reason: 'idle' });
  }
  let reservationGap = Math.max(0, immuneNeeded - reserved.size - warm.reduce((sum, entry) => sum + entry.count, 0));
  for (const decl of policy.bodies) {
    if (!reservationGap) break;
    const present = ordered.filter(r => r.kind === decl.kind && decl.hosts.includes(r.host) && !decl.refuse_hosts.includes(r.host) && !retire.some(x => x.id === r.id)).length;
    const entry = warm.find(x => x.kind === decl.kind);
    const count = Math.min(reservationGap, Math.max(0, decl.max - present - (entry?.create_count ?? 0)));
    if (count) {
      if (entry) { entry.count += count; entry.create_count += count; }
      else warm.push({ kind: decl.kind, count, existing_ids: [], create_count: count, steps: [...decl.warm] });
      reservationGap -= count;
    }
  }
  return { warm, differentiate, reset, retire, residue };
}
