/**
 * HOSTS-FROM-REGISTRY-TAGS — GUARDIAN's registry ↔ cloud reconcile as graph nodes (graphs/triggers/host-registry-reconcile.yaml).
 *   bun graphs/loop-agents/guardian/nodes/host-reconcile.ts reconcile   # code: census ⊕ drift ⊕ safe heals (src/resource-ledger/host-registry.ts)
 *   bun graphs/loop-agents/guardian/nodes/host-reconcile.ts verify      # judge: last.json written this run and at least one cloud measured
 * Report: {stateRoot}/host-registry/reconcile/last.json (also appended to reconcile.jsonl).
 * Organs (agent.yaml elan.contract.graph_organs · 대표 12-05 16:21 «슈퍼 엘란의 장치들»): each run writes the KPI file
 * {stateRoot}/loop-agents/guardian/host-registry.json (kpi.drift · kpi.remnantCostUsdPerDay) and one organ file per organ this
 * graph runs — registry-reconcile (moves host_registry_drift: safe heals) · vm-retire (moves remnant_cost_usd_per_day: the CROWN
 * stop request · reconcile never stops or deletes a VM) — so the pulse's contract sees the act or the decline, never silence.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { elanousCliArgv } from '../../../../src/instance/cli-bin.js';
import type { ReconcileDeps, ReconcileReport } from '../../../../src/resource-ledger/host-registry.js';
import { loadHostTagSchema } from '../../../../src/kit/resource-facts/host-tags.js';
import { debug } from '../../../../src/debug/log.js';
import { reconcileCloudInventory, type CloudInventoryPrevious, type CloudInventoryResult } from '../../../../src/guardian/cloud-inventory-reconcile.js';
import { rebalanceHostPools } from '../../../../src/guardian/host-pools.js';
import { writeGraphOrganFile } from '../../../../src/kit/elan-resident/contract.js';
import { autopsyStep, graphOrganFiles } from './organs.js';

const GRAPH = 'host-registry-reconcile';

const dir = (root: string) => join(root, 'host-registry', 'reconcile');

function readInventoryPrevious(root: string): CloudInventoryPrevious | null {
  try {
    const prev = JSON.parse(readFileSync(join(dir(root), 'inventory.json'), 'utf8')) as Partial<CloudInventoryResult>;
    return { deadlines: prev.deadlines ?? [], costReportAt: prev.costReportAt ?? null };
  } catch { return null; }
}

export async function reconcileStep(root: string, deps: ReconcileDeps): Promise<Record<string, unknown>> {
  // CLOUD-INVENTORY-RECONCILE: the same tick judges the full inventory (census-blind · cloud-only deadlines · daily VM cost table).
  const now = deps.now ?? new Date();
  const inventory = await reconcileCloudInventory({ apply: true, ...deps, now, previous: readInventoryPrevious(root) });
  const rep: ReconcileReport = inventory.report;
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(join(dir(root), 'inventory.json'), `${JSON.stringify({ at: inventory.at, status: inventory.status, excluded: inventory.excluded, incidents: inventory.incidents,
    deadlines: inventory.deadlines, costReport: inventory.costReport, costReportAt: inventory.costReportAt })}\n`);
  writeFileSync(join(dir(root), 'last.json'), `${JSON.stringify(rep)}\n`);
  // HOST-POOL-SEPARATION-LEDGER: the same tick keeps the gate and implementation pools (host_pools ledger rows) apart by load.
  const pools = rebalanceHostPools({ apply: true, facts: deps.facts, write: deps.write, schema: deps.schema, now });
  writeFileSync(join(dir(root), 'pools.json'), `${JSON.stringify(pools)}\n`);
  appendFileSync(join(dir(root), 'reconcile.jsonl'), `${JSON.stringify({ at: rep.at, measured: rep.measured, drift: rep.drift.map(d => `${d.kind}:${d.host}`), applied: rep.applied, proposed: rep.proposed.length, escalations: rep.escalations.length,
    power: rep.power ? { drift: rep.power.drift.map(d => `${d.origin}:${d.host}:${d.observed}`), recorded: rep.power.recorded.filter(x => x.result === 'recorded').length, failed: rep.power.reactions.filter(x => x.result === 'failed').map(x => `${x.host}:${x.change}`) } : null })}\n`);
  // Providers with no census door are blind too, even if the legacy report omitted them.
  const blind = inventory.incidents.filter(i => i.kind === 'census-blind').map(i => i.provider);
  writeOrgans(root, { ...rep, unavailable: [...new Set([...rep.unavailable, ...blind])] });
  const failedHeal = rep.applied.some(a => a.result === 'refused' || a.result === 'proposed');
  // HOST-CHANGE-RECORD: a reaction GUARDIAN could not apply (registry write refused · meter append failed) fails the run like a heal.
  const failedReactions = (rep.power?.reactions ?? []).filter(x => x.result === 'failed');
  const failedPoolMoves = pools.results.filter(r => r.result === 'refused' || r.result === 'proposed').map(r => `${r.kind}:${r.host}`);
  const required = (deps.schema ?? loadHostTagSchema()).reconcile.providers;
  const inventoryOnlyBlind = blind.filter(p => !required.includes(p));
  if (inventoryOnlyBlind.length) {
    try { debug.log('loop.guardian', 'inventory-census-unavailable', { providers: inventoryOnlyBlind }, { level: 'info' }); } catch { /* observation must not break reconcile */ }
  }
  const ok = required.every(p => rep.measured.includes(p) && !rep.unavailable.includes(p) && !blind.includes(p)) && failedPoolMoves.length === 0 && !failedHeal && rep.escalationFailures.length === 0 && failedReactions.length === 0;
  return { outcome: ok ? 'ok' : 'fail', measured: rep.measured, drift: rep.drift.length, applied: rep.applied.length, proposed: rep.proposed.length,
    failedHeals: rep.applied.filter(a => a.result === 'refused' || a.result === 'proposed').map(a => `${a.kind}:${a.host}`), escalationFailures: rep.escalationFailures.length,
    pools: { moves: pools.moves.map(m => `${m.kind}:${m.host}`), reasons: pools.moves.map(m => m.reason), failed: failedPoolMoves },
    power: rep.power ? { drift: rep.power.drift.length, recorded: rep.power.recorded.filter(x => x.result === 'recorded').length, failedReactions: failedReactions.map(x => `${x.host}:${x.change}`) } : null };
}

/** The KPI file and the two organ files the pulse's contract reads (an organ that did not move its KPI says why). */
export function writeOrgans(root: string, rep: ReconcileReport): void {
  const home = join(root, 'loop-agents', 'guardian');
  const healed = new Set(rep.applied.filter(a => a.result === 'applied' || a.result === 'noop').map(a => `${a.kind}:${a.host}`));
  const open = rep.drift.filter(d => !healed.has(`${d.kind}:${d.host}`));
  const remnant = rep.drift.filter(d => d.kind === 'retired-still-running');
  const remnantCost = Math.round(remnant.reduce((n, d) => n + (d.costUsdPerDay ?? 0), 0) * 100) / 100;
  const complete = rep.measured.length > 0 && rep.unavailable.length === 0;
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'host-registry.json'), `${JSON.stringify({ at: rep.at, kpi: complete ? { drift: open.length, remnantCostUsdPerDay: remnantCost } : { drift: null, remnantCostUsdPerDay: null }, unobservable: complete ? null : `cloud census incomplete (unavailable: ${rep.unavailable.join(',')})` })}\n`);
  const files = graphOrganFiles(GRAPH);
  const undelivered = new Set(rep.escalationFailures);
  if (files['registry-reconcile']) writeGraphOrganFile(home, files['registry-reconcile'], { at: rep.at, graph: GRAPH,
    acted: rep.applied.map(a => ({ target: a.host, ok: a.result === 'applied', line: `${a.kind} → ${a.result} (${a.why})`.slice(0, 200) })),
    declined: !complete ? `cloud census incomplete (unavailable: ${rep.unavailable.join(',')}) — no drift judged for those clouds`
      : open.filter(d => d.kind !== 'retired-still-running').length ? `${open.filter(d => d.kind !== 'retired-still-running').length} drift not safe to heal alone — proposal rows wait for GUARDIAN/CROWN (${open.filter(d => d.kind !== 'retired-still-running').map(d => `${d.kind}:${d.host}`).join(' · ').slice(0, 200)})` : null });
  if (files['vm-retire']) writeGraphOrganFile(home, files['vm-retire'], { at: rep.at, graph: GRAPH,
    acted: remnant.map(d => { const e = rep.escalations.find(x => x.includes(d.detail)); return { target: d.host, ok: !!e && !undelivered.has(e), line: e ? (undelivered.has(e) ? 'CROWN stop request not delivered (retry next run)' : 'CROWN stop request delivered') : 'stop request already sent today (dedupe)' }; }),
    declined: remnant.length ? `stop/delete of a cloud VM is a CROWN decision (rights never_auto · no cloud deletes from reconcile) — ${remnant.map(d => `${d.host} ~$${d.costUsdPerDay ?? 0}/day`).join(' · ')}` : null });
}

export function verifyStep(root: string, sinceMs: number): Record<string, unknown> {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as ReconcileReport;
    if (!Number.isFinite(Date.parse(rep.at)) || Date.parse(rep.at) < sinceMs) return { outcome: 'fail', why: `last.json is from ${rep.at}` };
    const inventory = JSON.parse(readFileSync(join(dir(root), 'inventory.json'), 'utf8')) as CloudInventoryResult;
    if (inventory.at !== rep.at || !Array.isArray(inventory.incidents)) return { outcome: 'fail', why: 'inventory report missing or mismatched' };
    const blind = inventory.incidents.filter(i => i.kind === 'census-blind').map(i => i.provider);
    const required = loadHostTagSchema().reconcile.providers;
    const missing = required.filter(p => !rep.measured.includes(p) || rep.unavailable.includes(p) || blind.includes(p));
    if (missing.length) return { outcome: 'fail', why: `cloud census incomplete for reconcile providers: ${missing.join(',')}` };
    const pools = JSON.parse(readFileSync(join(dir(root), 'pools.json'), 'utf8')) as import('../../../../src/guardian/host-pools.js').HostPoolReport;
    if (pools.at !== rep.at) return { outcome: 'fail', why: 'pool report mismatched' };
    const failedPools = pools.results.filter(r => r.result === 'refused' || r.result === 'proposed');
    if (failedPools.length) return { outcome: 'fail', why: `pool move not applied: ${failedPools.map(r => `${r.kind}:${r.host} (${r.why})`).join(' · ')}` };
    // The judge keeps the reconcile's failures: a self-heal that did not apply, or an escalation that was not delivered.
    const failedHeals = rep.applied.filter(a => a.result === 'refused' || a.result === 'proposed');
    if (failedHeals.length) return { outcome: 'fail', why: `self-heal not applied: ${failedHeals.map(a => `${a.kind}:${a.host} (${a.why})`).join(' · ')}` };
    if ((rep.escalationFailures ?? []).length) return { outcome: 'fail', why: `${rep.escalationFailures.length} escalation(s) not delivered` };
    const failedReactions = (rep.power?.reactions ?? []).filter(x => x.result === 'failed');
    if (failedReactions.length) return { outcome: 'fail', why: `GUARDIAN reaction not applied: ${failedReactions.map(x => `${x.host} ${x.change} (${x.action})`).join(' · ').slice(0, 300)}` };
    return { outcome: 'ok', measured: rep.measured, drift: rep.drift.length };
  } catch (e) { return { outcome: 'fail', why: `no report (${(e as Error).message.slice(0, 120)})` }; }
}

/** The failing run's cause class for the autopsy (read from the last report — the run already wrote it). */
export function autopsyCause(root: string): { cls: string; detail: string } {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as ReconcileReport;
    const required = loadHostTagSchema().reconcile.providers;
    const missing = required.filter(p => !rep.measured.includes(p) || rep.unavailable.includes(p));
    if (missing.length) return { cls: `census-unavailable:${missing.join('+')}`, detail: `required census incomplete: ${missing.join(',')}` };
    try {
      const inventory = JSON.parse(readFileSync(join(dir(root), 'inventory.json'), 'utf8')) as CloudInventoryResult;
      if (inventory.at !== rep.at || !Array.isArray(inventory.incidents)) return { cls: 'inventory-report-invalid', detail: 'inventory report missing or mismatched' };
      const blind = inventory.incidents.filter(i => i.kind === 'census-blind' && required.includes(i.provider)).map(i => i.provider);
      if (blind.length) return { cls: `census-unavailable:${blind.join('+')}`, detail: `cloud census blind: ${blind.join(',')}` };
    } catch { return { cls: 'inventory-report-invalid', detail: 'inventory report missing or invalid' }; }
    const f = rep.applied.find(a => a.result === 'refused' || a.result === 'proposed');
    if (f) return { cls: `heal-${f.result}:${f.kind}`, detail: `${f.host}: ${f.why}` };
    if (rep.escalationFailures?.length) return { cls: 'escalation-undelivered', detail: rep.escalationFailures[0]!.slice(0, 200) };
    return { cls: 'unknown', detail: 'the report shows no failure — the run failed outside the reconcile (timeout · crash)' };
  } catch (e) { return { cls: 'no-report', detail: (e as Error).message.slice(0, 160) }; }
}

if (import.meta.main) {
  const root = effectiveInstanceRoot();
  const step = process.argv[2] ?? '';
  const escalate = (body: string): boolean => { const [cmd, ...pre] = elanousCliArgv(); const r = spawnSync(cmd!, [...pre, 'msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--body', body], { encoding: 'utf8', timeout: 30_000 }); return !r.error && r.status === 0; };
  const run = async () => step === 'reconcile' ? reconcileStep(root, { escalate }) : step === 'verify' ? verifyStep(root, Date.now() - 30 * 60_000) : step === 'autopsy' ? autopsyStep(root, GRAPH, autopsyCause(root)) : { outcome: 'error', error: `unknown step ${step} (reconcile · verify · autopsy)` };
  run().then(o => console.log(JSON.stringify(o)), e => console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })));
}
