// CLOUD-HQ-OFFICE-CUT-VM-HANDS — office cut → VM hand scale-up ⊕ host-lost occupancy release ⊕ shrink-on-return (pure plan).
// Policy: graphs/policies/office-cut-vm-hands.yaml · procedure: 내부 문서 `HQ-MOVE` §5 node 14 (seats-and-hands).
// The live side (ssh probe · hand spawn/stop via src/kit/hand-spawn) is wired by the guardian converge tick — this module stays pure so the sim universe
// (bun test src/guardian/office-cut-vm-hands.test.ts) can drive it with injected probes.
// RESOURCE-FACTS-FROM-LEDGER: the office/vm host lists are NOT spelled in the policy — `hosts_from_ledger` selects them
// from resource-facts hosts (roles ⊕ paid ⊕ hq flags), priority ascending. The sim injects the facts; the live tick passes none.
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HostFact } from '../resource-facts/types.js';
import { DEFAULT_HOSTS } from '../resource-facts/defaults.js';

export type OfficePhase = 'normal' | 'office_cut' | 'returned';

export interface HostProbe { readonly host: string; readonly ok: boolean; readonly at: number }

/** `hosts_from_ledger` — the ledger selector that replaces spelling host names (RESOURCE-FACTS-RATCHET). */
export interface HostSelector { readonly role?: string; readonly paid?: boolean; readonly hq?: boolean }
type SelectableHost = Pick<HostFact, 'host' | 'roles' | 'paid' | 'hq' | 'priority'>;

/** The hosts a selector resolves to, from the ledger facts (resource-facts hosts), priority ascending. */
export function selectHosts(selector: HostSelector, hosts: readonly SelectableHost[] = DEFAULT_HOSTS): string[] {
  return hosts
    .filter((h) => (selector.role === undefined || h.roles.includes(selector.role as HostFact['roles'][number]))
      && (selector.paid === undefined || h.paid === selector.paid)
      && (selector.hq === undefined || h.hq === selector.hq))
    .sort((a, b) => a.priority - b.priority)
    .map((h) => h.host);
}

export interface OfficeCutPolicy {
  readonly office: { readonly hosts: readonly string[]; readonly hostsFromLedger?: HostSelector; readonly cutAfterMin: number };
  readonly vm: { readonly hosts: readonly string[]; readonly hostsFromLedger?: HostSelector; readonly maxHands: number; readonly modelsPrefer: readonly string[]; readonly grokCapPct: number; readonly modelsExclude: readonly string[] };
  readonly release: { readonly reason: string; readonly carryoverMail: boolean };
  readonly shrink: { readonly after: 'cell-finished'; readonly idleFirst: boolean };
}

export const POLICY_PATH = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'graphs', 'policies', 'office-cut-vm-hands.yaml');

/** Load graphs/policies/office-cut-vm-hands.yaml, resolving `hosts_from_ledger` selectors against the ledger facts.
 *  A selector with no matching host fails closed (empty office hosts = no cut is ever declared — fail-safe, not fail-open). */
export function loadOfficeCutPolicy(hosts: readonly SelectableHost[] = DEFAULT_HOSTS, text?: string): OfficeCutPolicy {
  const raw = text ?? readFileSync(POLICY_PATH, 'utf8');
  const doc = parse(raw) as {
    office?: { hosts?: string[]; hosts_from_ledger?: HostSelector; cut_after_min?: number };
    vm?: { hosts?: string[]; hosts_from_ledger?: HostSelector; max_hands?: number; models_prefer?: string[]; models_grok_cap_pct?: number; models_exclude?: string[] };
    release?: { reason?: string; carryover_mail?: boolean };
    shrink?: { after?: string; idle_first?: boolean };
  };
  const officeSel = doc.office?.hosts_from_ledger;
  const vmSel = doc.vm?.hosts_from_ledger;
  return {
    office: {
      hosts: officeSel ? selectHosts(officeSel, hosts) : (doc.office?.hosts ?? []),
      hostsFromLedger: officeSel,
      cutAfterMin: doc.office?.cut_after_min ?? 5,
    },
    vm: {
      hosts: vmSel ? selectHosts(vmSel, hosts) : (doc.vm?.hosts ?? []),
      hostsFromLedger: vmSel,
      maxHands: doc.vm?.max_hands ?? 6,
      modelsPrefer: doc.vm?.models_prefer ?? ['glm', 'glm-flash'],
      grokCapPct: doc.vm?.models_grok_cap_pct ?? 80,
      modelsExclude: doc.vm?.models_exclude ?? ['terra'],
    },
    release: { reason: doc.release?.reason ?? 'host-lost', carryoverMail: doc.release?.carryover_mail ?? true },
    shrink: { after: 'cell-finished', idleFirst: doc.shrink?.idle_first ?? true },
  };
}

/** probes = the rolling window · cut = EVERY office host in a trailing failure streak ≥ cutAfterMin (an ok resets the streak). */
export function detectOfficeCut(probes: readonly HostProbe[], policy: OfficeCutPolicy): boolean {
  const window = policy.office.cutAfterMin * 60_000;
  return policy.office.hosts.every((h) => {
    const ps = probes.filter((p) => p.host === h).sort((a, b) => a.at - b.at);
    if (!ps.length || ps[ps.length - 1]!.ok) return false;      // never probed or answered = not a cut
    let i = ps.length - 1;
    while (i > 0 && !ps[i - 1]!.ok) i--;                        // start of the trailing failure streak
    return ps[ps.length - 1]!.at - ps[i]!.at >= window;
  });
}

/** Detect return = every office host's newest probe answered ok. */
export function detectOfficeReturn(probes: readonly HostProbe[]): boolean {
  const newest = new Map<string, HostProbe>();
  for (const p of probes) { const prev = newest.get(p.host); if (!prev || p.at >= prev.at) newest.set(p.host, p); }
  return probes.length > 0 && [...newest.values()].every((p) => p.ok);
}

export interface LiveVmHand { readonly seat: string; readonly host: string; readonly model: string; readonly working: boolean; readonly openCell: string | null }

export interface ScaleUpPlan {
  readonly phase: 'office_cut';
  readonly spawn: readonly { readonly host: string; readonly model: string; readonly count: number }[];
  readonly total: number;
  readonly refused: readonly string[];   // hosts already at cap
  readonly why: string;
}

/** VM hands scale-up: hosts in declared order · ≤ maxHands per VM · model mix = modelsPrefer first, grok capped, excluded never. */
export function planScaleUp(live: readonly LiveVmHand[], policy: OfficeCutPolicy): ScaleUpPlan {
  const vmHands = live.filter((h) => policy.vm.hosts.includes(h.host));
  const prefer = policy.vm.modelsPrefer.filter((m) => !policy.vm.modelsExclude.includes(m));
  const spawn: { host: string; model: string; count: number }[] = [];
  const refused: string[] = [];
  // Desired total: fill every VM to maxHands (the office cut removed the local hands — VMs take the load).
  for (const vmHost of policy.vm.hosts) {
    const onThis = vmHands.filter((h) => h.host === vmHost).length;
    const room = policy.vm.maxHands - onThis;
    if (room <= 0) { refused.push(vmHost); continue; }
    // grok cap: total grok on this VM after spawn ≤ ceil(maxHands × cap%)
    const grokRoom = Math.ceil((policy.vm.maxHands * policy.vm.grokCapPct) / 100)
      - vmHands.filter((h) => h.host === vmHost && h.model === 'grok').length;
    const model = prefer[0] ?? 'grok';
    const count = model === 'grok' ? Math.min(room, Math.max(0, grokRoom)) : room;
    if (count > 0) spawn.push({ host: vmHost, model, count });
  }
  const total = spawn.reduce((n, s) => n + s.count, 0);
  return {
    phase: 'office_cut', spawn, total, refused,
    why: `office cut — scale VM hands to ${policy.vm.hosts.length}×${policy.vm.maxHands} (prefer ${prefer.join('|') || 'grok'} · grok ≤ ${policy.vm.grokCapPct}% · ${policy.vm.modelsExclude.join('/')} excluded) · VM hands live ${vmHands.length}`,
  };
}

export interface OccupancyRow { readonly seat: string; readonly host: string; readonly cellId: string | null }
export interface ReleasePlan {
  readonly phase: 'office_cut';
  readonly release: readonly { readonly seat: string; readonly host: string; readonly reason: string; readonly carryoverMail: boolean }[];
}

/** host-lost occupancy release — every office-host seat row (WIP cell included) becomes a ledger line a VM hand can claim. */
export function planRelease(occupancy: readonly OccupancyRow[], policy: OfficeCutPolicy): ReleasePlan {
  return {
    phase: 'office_cut',
    release: occupancy
      .filter((r) => policy.office.hosts.includes(r.host))
      .map((r) => ({ seat: r.seat, host: r.host, reason: policy.release.reason, carryoverMail: policy.release.carryoverMail })),
  };
}

export interface ShrinkPlan {
  readonly phase: 'returned';
  readonly stop: readonly string[];   // seats to stop (idle · no open cell) — cell-finished first, never mid-cell
  readonly keep: readonly string[];   // seats still holding a cell (finish first)
  readonly why: string;
}

/** Office return — local-first: VM hands shrink only after their cell is finished; idle hands stop first. */
export function planShrink(live: readonly LiveVmHand[], policy: OfficeCutPolicy): ShrinkPlan {
  const vmHands = live.filter((h) => policy.vm.hosts.includes(h.host));
  const keep = vmHands.filter((h) => h.openCell !== null).map((h) => h.seat).sort();
  const stop = vmHands.filter((h) => h.openCell === null && !h.working).map((h) => h.seat).sort();
  return {
    phase: 'returned', stop, keep,
    why: `office returned — local-first recovery: ${stop.length} idle VM hands stop, ${keep.length} keep until cell finished`,
  };
}
