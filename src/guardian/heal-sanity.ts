import { appendFileSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { parseAddress } from '../els/address.js';
import { requestEls } from '../els/client.js';
import { elsSocketPath } from '../els/protocol.js';
import { deriveHostsFromWorldLedger, elsHostsPath, fetchHostJson, loadHostRegistry } from '../els/hosts.js';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { readSeatRegistry, seatRegistryPath } from '../loops/seat-registry.js';
import { seatStateRoot } from '../loop-agent/bodies/run-lifecycle-shared.js';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { detectDrift, liveCloudCensus, registryHostFor, writeHost, type CloudCensus } from '../resource-ledger/host-registry.js';
import { recordWorldEventsWith } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { seedGateMirror } from './heal-gate-mirror.js';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { busyHosts } from './heal-body.js';
import { within, type Finding, type Sources } from './host-sanity.js';
import { raise, readIncidents, resolve, type IncidentIo } from '../kit/incident/index.js';
import { OVER_BUDGET, UNBOUNDED, type StepBudget } from '../loops/step-budget.js';

export type RepairPorts = {
  mirror?: typeof seedGateMirror;
  io?: IncidentIo | null;
  busy?: (host: string) => boolean;
  census?: () => Promise<CloudCensus>;
  seats?: string;
  close?: (host: string, guard: Guard) => Promise<boolean>;
};
type Guard = { target: string; keep: string; seat: string; idleMs: number };

async function duplicates(f: Finding, s: Sources, root: string, ports: RepairPorts) {
  const [key, ...ids] = f.detail.split(' '), seat = key!.split('/')[1]!;
  const file = ports.seats ?? seatRegistryPath(seatStateRoot());
  const registry = readSeatRegistry(file);
  if (registry.status !== 'ready') return 'registry-unavailable';
  const entry = registry.registry.seats.find(r => r.address === seat && r.target?.startsWith('els:'));
  const keep = parseAddress(entry?.target?.slice(4) ?? '');
  const local = ids.every(id => s.panes?.some(p => p.address === id && p.reach === 'local'));
  if (!keep || !entry || !(entry.host === f.host || local && entry.host === 'local')) return 'no-canonical';
  const addresses = ids.map(id => parseAddress(id));
  if (!addresses.some(a => a && (!a.host || a.host === f.host) && a.ws === keep.ws && a.tab === keep.tab && a.pane === keep.pane))
    return 'canonical-missing';
  const closed = [];
  for (const a of addresses) {
    if (!a || a.pane === keep.pane || (a.host && a.host !== f.host)) continue;
    const latest = readSeatRegistry(file);
    if (latest.status !== 'ready' || !latest.registry.seats.some(r => r.address === seat && r.host === entry.host && r.target === entry.target)) break;
    const guard = { target: a.pane, keep: keep.pane, seat, idleMs: s.policy.idle_min * 60000 };
    const timeout = s.policy.pane_timeout_ms;
    if (ports.close) { if (await ports.close(f.host, guard)) closed.push(a.pane); continue; }
    if (local) {
      const r = await requestEls(elsSocketPath(root), { op: 'close', pane: a.pane, duplicate: guard, confirmed: true }, timeout);
      if (!r.exitCode) closed.push(a.pane);
    } else {
      const h = loadHostRegistry(elsHostsPath(root)).hosts.find(h => h.name === f.host);
      if (h && (await fetchHostJson(h, '/els/close-idle-duplicate', timeout,
        { ...guard, address: f.host + ':' + [a.ws, a.tab, a.pane].join('/'), from: 'HEAL' })).status === 200) closed.push(a.pane);
    }
  }
  return closed.length ? 'closed ' + closed.join(' ') : 'protected';
}

// Preserve comments, transport details and seat bindings. A concurrent edit retries next tick.
function declare(s: Sources, host: string, path: string, add: boolean, root: string, ledger: string) {
  const before = readFileSync(path, 'utf8');
  let after: string;
  if (path === s.federation?.path) {
    const doc = parseDocument(before);
    if (doc.errors.length || doc.hasIn(['hosts', host]) === add) return 'declaration-changed';
    if (add) doc.setIn(['hosts', host], { ssh: host });
    else doc.deleteIn(['hosts', host]);
    after = String(doc);
    if (!parseWorkspaceConfig(after, path).config) return 'binding-protected';
  } else {
    const doc = JSON.parse(before);
    if (add) {
      const peer = deriveHostsFromWorldLedger({ stateRoot: root, ledgerPath: ledger }).hosts.find(h => h.name === host);
      if (!peer || doc.hosts.some((h: { name: string }) => h.name === host)) return 'missing-peer-evidence';
      doc.hosts.push(peer);
    } else doc.hosts = doc.hosts.filter((h: { name: string }) => h.name !== host);
    after = JSON.stringify(doc, null, 2) + '\n';
  }
  const tmp = path + '.heal-' + process.pid;
  writeFileSync(tmp, after, { flag: 'wx', mode: statSync(path).mode });
  if (readFileSync(path, 'utf8') !== before) { unlinkSync(tmp); return 'declaration-changed'; }
  renameSync(tmp, path);
  return add ? 'declared' : 'retired-declaration';
}

export async function repairSanity(s: Sources, findings: Finding[], root: string, ledger: string, now: Date, ports: RepairPorts, errors: string[], budget: StepBudget = UNBOUNDED, total = Infinity) {
  const schema = loadHostTagSchema(), rows = s.registry ?? [];
  const retired = rows.filter(h => h.state === 'retired' || h.state === 'removed');
  const active = rows.filter(h => !retired.includes(h));
  const isMirror = (f: Finding) => f.kind === 'readiness-gap' && f.detail.split(', ').includes('gate_mirror');
  const measure = async () => !findings.some(f => f.kind.includes('declared') || f.kind === 'shadow-actor') ? undefined : await within((ports.census ?? (() => liveCloudCensus(schema)))(), budget, 'cloud-census').catch(e => {
    errors.push('cloud census: ' + String(e)); return undefined;
  });
  let inventory: CloudCensus | undefined;
  const act = async (f: Finding, itemBudget: StepBudget = budget) => {
    const { host, kind, detail } = f;
    if (isMirror(f)) {
      const row = active.find(h => h.host === host);
      const measured = row && readinessCurrent(row);
      const age = measured ? +now - Date.parse(measured.at) : NaN;
      if (!row || row.hq || row.state !== 'active' || row.health === 'unhealthy'
        || !(age >= 0 && age <= s.policy.max_age_min * 60000) || (ports.busy ?? (h => busyHosts(root).has(h)))(host)) return 'mirror-repair-held';
      // One copy at a time, from the start of the run: a copy that has less than half a run left starts in the next one, so a policy
      // that allows a copy longer than the run cuts the copy instead of putting it off forever.
      if (budget.left() < Math.min(s.policy.mirror_seed_timeout_ms, total / 2)) return 'deferred';
      return (ports.mirror ?? seedGateMirror)(host, { timeoutMs: Math.min(s.policy.mirror_seed_timeout_ms, itemBudget.left()) });
    }
    if (kind === 'seat-ambiguous') return duplicates(f, s, root, ports);
    if (!['registered-not-declared', 'declared-not-registered', 'shadow-actor'].includes(kind)) return f.action ?? 'incident';
    const seen = inventory;
    if (!seen || seen.unavailable.length || !schema.reconcile.providers.every(p => seen.measured.includes(p)) || !s.actors) return 'inventory-incomplete';
    const row = rows.find(h => h.host === host);
    const hits = seen.instances.filter(i => registryHostFor(i, rows, schema) === host);
    if (kind === 'shadow-actor') {
      const vm = s.actors.find(a => a.id === 'vm:' + host);
      const canonical = s.actors.find(a => a.id === 'host:' + host);
      const provider = (vm?.meta.tags as string[] | undefined)?.find(t => t.startsWith('cloud:'))?.slice(6);
      const id = vm?.meta.instanceId ?? vm?.meta.providerRef;
      if (hits.length || seen.instances.some(i => i.id === id)) {
        const live = seen.instances.filter(i => i.id === id || hits.includes(i));
        return 'retire-review ' + live.map(i => [i.provider, i.id, i.state].join('/')).join(' ');
      }
      if (!vm || !canonical?.registered || !provider || !seen.measured.includes(provider) || typeof id !== 'string' || !id || vm.present) return 'identity-unconfirmed';
      let removed = false;
      recordWorldEventsWith(ledger, events => {
        const actors = foldWorld(events, now).actors;
        if (![vm, canonical].every(a => JSON.stringify(actors.find(b => b.id === a.id)) === JSON.stringify(a))) return [];
        removed = true;
        return [{ event: 'world-actor', at: now.toISOString(), by: 'loop:heal/sanity',
          actor: { id: vm.id, kind: 'vm', registered: false, declaredState: 'off', mode: 'owner', meta: { shadowRetired: true } } }];
      });
      return removed ? 'stale-vm-removed' : 'registry-changed';
    }
    const path = [s.federation?.path, s.els?.path].find(p => p && (p === detail || detail.startsWith(p + ' ')));
    if (!path || host === 'local' || !/^[a-z0-9][a-z0-9._-]*$/i.test(host)) return 'invalid-source';
    const plans = detectDrift({ active, retired, schema, ...seen }).filter(d => d.host === host);
    const plan = plans.length === 1 ? plans[0] : undefined;
    if (plan?.safe && !seen.instances.some(i => i.id === row?.guardian?.instanceId) && (plan.kind === 'cloud-unregistered' && !row ||
      plan.kind === 'registry-missing' && row?.tags?.includes('cloud:' + plan.provider) && !row.tags.includes('billing:owned'))) {
      return writeHost({ ...plan.heal, by: 'GUARDIAN' }, { ledgerPath: ledger, now, guard: current =>
        plan.kind === 'cloud-unregistered' ? !current : current?.state === 'active' && current.health !== 'ready' &&
          current.tags.includes('cloud:' + plan.provider) && !current.tags.includes('billing:owned') }).result;
    }
    if (!row || hits.length > 1 || plans.length || (hits.length && row.tags?.includes('billing:owned'))) return 'inventory-conflict';
    if (retired.includes(row) && !hits.length && !seen.instances.some(i => i.id === row.guardian?.instanceId) && !Object.values(s.federation?.seats ?? {}).includes(host))
      return declare(s, host, path, false, root, ledger);
    if (active.includes(row) && (hits.length === 1 || row.tags?.includes('billing:owned') || !row.paid && row.health === 'healthy'))
      return declare(s, host, path, true, root, ledger);
    return 'identity-unconfirmed';
  };
  // A copy starts from nothing each run. One that needs more than a run can give would be cut forever, so the first cut has an owner.
  const cutKey = (host: string) => 'heal:mirror-cut:' + host;
  const cut = (host: string, e: unknown) => {
    if (ports.io && ((e as { killed?: boolean }).killed || String(e).includes(OVER_BUDGET) || String(e).includes('deadline exceeded')))
      raise(ports.io, { key: cutKey(host), by: 'HEAL', owner: 'HEAL', severity: 'P1', detail: `The mirror copy to ${host} did not fit in its time `
        + `(mirror_seed_timeout_ms ${s.policy.mirror_seed_timeout_ms}, run ${total} ms). Seed it by hand or give it more time in guardian-host-sanity.yaml` }, now);
  };
  const copied = (host: string, why: string) => {
    if (ports.io && readIncidents(ports.io).some(i => i.key === cutKey(host) && i.state !== 'resolved')) resolve(ports.io, cutKey(host), { by: 'HEAL', why }, now);
  };
  const run = async (rows: Finding[]) => { for (const [index, f] of rows.entries()) {
    let action: string, error: string | undefined;
    // A silent mirror must leave time for every other mirror and for the report.
    const itemBudget = isMirror(f) ? budget.slice(Math.floor(budget.left() / (rows.length - index + 1))) : budget;
    try {
      action = budget.left() > 0 ? await within(act(f, itemBudget), itemBudget, f.kind) : 'deferred';
      if (isMirror(f) && !['mirror-repair-held', 'deferred'].includes(action)) copied(f.host, action);
    } catch (e) { error = String(e); errors.push(f.host + ': ' + error); action = 'failed'; if (isMirror(f)) cut(f.host, e); }
    // A-DIFFERENCE-IS-SAID-ONCE (12-31: 106,416 rows in ten days, 1,367 different ones; fourteen lines stood there 1,699 times each).
    // A row is written when the answer to a difference is new or has changed; the same answer again is only counted.
    const key = [f.kind, f.host, f.detail].join('|'), word = action + (error ? ' ' + error.slice(0, 200) : '');
    const before = said[key];
    if (before?.action === word) { said[key] = { ...before, again: (before.again ?? 0) + 1, last: now.toISOString() }; continue; }
    said[key] = { action: word, at: now.toISOString(), again: 0, last: now.toISOString() };
    appendFileSync(join(root, 'host-registry', 'heal.jsonl'), JSON.stringify({ at: now, by: 'HEAL', kind: f.kind, host: f.host, detail: f.detail, action, ...(error ? { error } : {}),
      ...(before ? { was: before.action, sameFor: before.again } : {}) }) + '\n');
  } };
  const saidPath = join(root, 'host-registry', 'heal-said.json');
  let said: Record<string, { action: string; at: string; again: number; last: string }> = {};
  try { said = JSON.parse(readFileSync(saidPath, 'utf8')) as typeof said; } catch { said = {}; }   // unread = everything is said once more
  // A copy takes minutes and needs no census, so it runs beside the rest.
  try {
    await Promise.all([run(findings.filter(isMirror)), (async () => { inventory = await measure(); await run(findings.filter(f => !isMirror(f))); })()]);
  } finally {
    // A difference that is gone is forgotten, so that it is said again when it comes back. One that was not reached this round stays.
    const here = new Set(findings.map(f => [f.kind, f.host, f.detail].join('|')));
    for (const key of Object.keys(said)) if (!here.has(key)) delete said[key];
    try { const tmp = saidPath + '.' + process.pid; writeFileSync(tmp, JSON.stringify(said)); renameSync(tmp, saidPath); } catch { /* next round says them once more */ }
  }
}
