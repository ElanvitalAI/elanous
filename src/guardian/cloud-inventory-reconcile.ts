// CLOUD-INVENTORY-RECONCILE (0.4.12 · OP · 12-11 «measured aws · gcp unavailable · drift []» while GCP service VMs sat outside
// the registry). One reconcile tick over the full cloud inventory (host-registry.yaml reconcile.inventory.providers):
//   관측 = the result's status · incidents · deadlines (⊕ one `loop.guardian cloud-inventory` log line),
//   판단 근거 = the census (measured · unavailable) ⊕ the registry rows ⊕ the policy values,
//   수복과 인계 = each incident's `next` ⊕ a register-or-terminate deadline per cloud-only VM ⊕ the daily VM cost table.
import { debug } from '../debug/log.js';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { liveCloudCensus, liveRegistryFacts, reconcileClouds, type CloudCensus, type ReconcileDeps, type ReconcileReport } from '../resource-ledger/host-registry.js';
import { renderDailyVmCostReport, type DailyVmCostReport } from './cloud-cost-report.js';

export type CloudInventoryIncidentKind = 'census-blind' | 'cloud-only' | 'ledger-only';

export interface CloudInventoryIncident {
  readonly kind: CloudInventoryIncidentKind;
  readonly provider: string;
  readonly hosts: readonly string[];
  readonly detail: string;
  readonly next: string;
}

export interface CloudOnlyDeadline {
  readonly host: string;
  readonly provider: string;
  readonly detectedAt: string;
  readonly dueAt: string;
  readonly overdue: boolean;
  readonly action: 'register-or-terminate';
}

/** What the previous tick left: open deadlines keep their first detection time · the cost table cadence. */
export interface CloudInventoryPrevious {
  readonly deadlines: readonly CloudOnlyDeadline[];
  readonly costReportAt: string | null;
}

export interface CloudInventoryDeps extends ReconcileDeps {
  readonly previous?: CloudInventoryPrevious | null;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface CloudInventoryResult {
  readonly at: string;
  readonly status: 'clean' | 'incident';
  readonly excluded?: Readonly<Record<string, string>>;
  readonly report: ReconcileReport;
  readonly incidents: readonly CloudInventoryIncident[];
  readonly deadlines: readonly CloudOnlyDeadline[];
  readonly costReport: DailyVmCostReport | null;
  readonly costReportAt: string | null;
}

export async function reconcileCloudInventory(deps: CloudInventoryDeps = {}): Promise<CloudInventoryResult> {
  const { previous, log, ...rest } = deps;
  const schema = deps.schema ?? loadHostTagSchema();
  const inv = schema.reconcile.inventory;
  if (!inv) throw new Error('host-registry policy: reconcile.inventory missing (providers · cloud_only_deadline_min · cost_report_every_h)');
  const now = deps.now ?? new Date();
  const at = now.toISOString();
  const readCensus = deps.census ?? (() => liveCloudCensus(schema));
  const readFacts = deps.facts ?? (() => liveRegistryFacts(now));
  const seen: { census?: CloudCensus; facts?: { active: HostFact[]; retired: HostFact[] } } = {};
  const report = await reconcileClouds({ ...rest, schema, now,
    census: async () => (seen.census = await readCensus()),
    facts: () => (seen.facts = readFacts()),
    power: deps.power ?? (deps.census || deps.write ? false : {}) });
  const census = seen.census ?? { instances: [], measured: [], unavailable: [] };
  const active = seen.facts?.active ?? [];

  const providerOf = (h: HostFact): string | null => (h.tags ?? []).find(t => t.startsWith('cloud:'))?.slice(6)
    ?? Object.entries(schema.reconcile.providerHostPrefixes).find(([pre]) => h.host.startsWith(pre))?.[1] ?? null;
  // Exclusions declare unmeasured scope. Registry, cloud or unresolved deadline evidence revokes them.
  const excluded = Object.fromEntries(Object.entries(inv.excluded ?? {}).filter(([provider]) =>
    inv.providers.includes(provider) && !census.measured.includes(provider) && !census.unavailable.includes(provider)
    && ![...active, ...(seen.facts?.retired ?? [])].some(h => providerOf(h) === provider)
    && !census.instances.some(i => i.provider === provider)
    && !previous?.deadlines.some(d => d.provider === provider)));
  const incidents: CloudInventoryIncident[] = inv.providers.filter(p => !census.measured.includes(p) && !excluded[p]).map(provider => {
    const hosts = active.filter(h => providerOf(h) === provider).map(h => h.host);
    const why = census.unavailable.includes(provider) ? 'census unavailable' : 'no census door';
    return { kind: 'census-blind' as const, provider, hosts,
      detail: `${provider} ${why} — ${hosts.length} registry row(s) unjudged${hosts.length ? ` (${hosts.join(', ')})` : ''} and its VMs outside the registry are invisible`,
      next: `restore the ${provider} census (credentials · CLI) — until then its VMs and cost are unaccounted` };
  });
  for (const d of report.drift) {
    if (d.kind === 'cloud-unregistered') incidents.push({ kind: 'cloud-only', provider: d.provider, hosts: [d.host], detail: d.detail,
      next: `register ${d.host} in the world registry or terminate it before its deadline` });
    else if (d.kind === 'registry-missing') incidents.push({ kind: 'ledger-only', provider: d.provider, hosts: [d.host], detail: d.detail,
      next: `retire ${d.host} or find its instance (${d.heal.reason})` });
  }

  const deadlineMs = inv.cloudOnlyDeadlineMin * 60_000;
  const deadlines: CloudOnlyDeadline[] = incidents.filter(i => i.kind === 'cloud-only').map(i => {
    const host = i.hosts[0]!;
    const old = previous?.deadlines.find(x => x.host === host && x.provider === i.provider);
    const detectedAt = old?.detectedAt ?? at;
    const due = old ? Date.parse(old.dueAt) : now.getTime() + deadlineMs;
    return { host, provider: i.provider, detectedAt, dueAt: new Date(due).toISOString(), overdue: now.getTime() >= due, action: 'register-or-terminate' };
  });
  // An unmeasured provider cannot prove that a previously seen VM disappeared.
  // Keep its original deadline (and age it) until a measured census resolves it.
  for (const old of previous?.deadlines ?? []) {
    if (!census.measured.includes(old.provider) && !active.some(h => h.host === old.host && providerOf(h) === old.provider)) {
      deadlines.push({ ...old, overdue: now.getTime() >= Date.parse(old.dueAt) });
    }
  }

  const lastCost = previous?.costReportAt ?? null;
  const costDue = lastCost === null || now.getTime() - Date.parse(lastCost) >= inv.costReportEveryH * 3600_000;
  const costReport = costDue ? renderDailyVmCostReport({ at, providers: inv.providers, instances: census.instances, measured: census.measured,
    presentStates: schema.reconcile.presentStates, usdPerDay: schema.reconcile.remnantUsdPerDay }) : null;

  const result: CloudInventoryResult = { at, status: incidents.length ? 'incident' : 'clean', report, excluded, incidents, deadlines, costReport,
    costReportAt: costReport ? at : lastCost };
  try {
    (log ?? ((name, data) => debug.log('loop.guardian', name, data, { level: incidents.length ? 'warn' : 'info' })))('cloud-inventory', {
      status: result.status, excluded, measured: census.measured, unavailable: census.unavailable,
      incidents: incidents.map(i => `${i.kind}:${i.provider}:${i.hosts.join('+')}`),
      overdue: deadlines.filter(d => d.overdue).map(d => d.host), costReport: costReport !== null });
  } catch { /* observation never breaks the reconcile */ }
  return result;
}
