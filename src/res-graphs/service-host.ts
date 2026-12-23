/**
 * GUARDIAN-SERVICE-HOST (OP 12-10 16:0x · 대표 12-10 15:3x «강의 릴레이 = 클라우드 공개 HTTPS» · 12:0x «VM 은 수호자 문으로만»).
 * 🔗 graphs/policies/res-service-hosts.yaml · seat-state/OP/GRANT-RELAY-CLOUD-1210.md
 *
 * The guardian door's second lease shape: a small, always-on public SERVICE host — no TTL, no idle stop, a fixed address, 80/443
 * open to the world, management only through IAP → tailnet, a DNS A record, and an identity that may read only the secrets it
 * asked for. `request` writes a ledger row; `reconcile` walks it up step by step (each step «ensure»: describe first, create only
 * when absent) and writes every resource id back after each step, so a run that dies resumes from the ledger; `stop` walks the
 * same steps down and ends with a list by name/label that must be empty («잔재 0») before the row is closed.
 *
 * 세 얼굴: 관측 = `eln res lease list` (service rows: provider · project · zone · resources · IP · DNS) ⊕ receipts.jsonl ⊕
 *          `eln res spend` ⊕ `eln world host show` (active → retired) / 판단 근거 = res-service-hosts.yaml (shape · caps) ⊕ this ledger /
 *          수복과 인계 = resume from the step cursor (policy caps attempts, then the row names the failed step for the guardian).
 *          Stop verifies nothing is left before retiring the host.
 * Nothing here prints or passes a secret value: the tailnet key is read from `eln secret` and handed to the cloud seam's stdin.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { writeServiceHost } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { receipt, withLeaseLock } from './burst.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { raise, readIncidents, tick } from '../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../kit/incident/live.js';
import { openMsgStore } from '../msg/msg-store.js';

const REPO = resolve(import.meta.dir, '../..');
export const SERVICE_POLICY_PATH = join(REPO, 'graphs', 'policies', 'res-service-hosts.yaml');

export interface GcpServiceShape {
  project: string; region: string; zone: string; network: string; machineType: string; diskGb: number; diskType: string;
  imageFamily: string; imageProject: string; estUsdPerHour: number; publicTcpPorts: number[]; iapSourceRange: string;
  dnsProject: string; dnsTtlSec: number; secretsProject: string; tailnetAuthkeySecret: string | null;
}
export interface ServicePolicy {
  gcp: GcpServiceShape;
  caps: { maxLiveServices: number; monthlyUsdPerService: number; namePattern: RegExp; maxAttempts: number; reconcileLockStaleMin: number; hoursPerMonth: number };
}

const IDENT = /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/;
const SECRET_NAME = /^[A-Za-z0-9_-]{1,255}$/;
const FQDN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function parseServicePolicy(raw: unknown): ServicePolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  if (r.version !== 1) throw new Error('res-service-hosts: version 1 required');
  const g = r.providers?.gcp;
  if (!g || typeof g !== 'object') throw new Error('res-service-hosts: providers.gcp required');
  const s = (k: string) => { const v = g[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`res-service-hosts: providers.gcp.${k} required`); return v.trim(); };
  const n = (v: unknown, k: string, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`res-service-hosts: ${k} must be a number in [${min}, ${max}]`);
    return v;
  };
  const ports = Array.isArray(g.public_tcp_ports) ? g.public_tcp_ports : [];
  if (!ports.length || !ports.every((p: unknown) => Number.isInteger(p) && (p as number) > 0 && (p as number) < 65536)) throw new Error('res-service-hosts: providers.gcp.public_tcp_ports must list ports');
  const iap = s('iap_source_range');
  if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(iap)) throw new Error('res-service-hosts: iap_source_range must be a CIDR');
  const c = (r.caps ?? {}) as Record<string, unknown>;
  let pattern: RegExp;
  try { pattern = new RegExp(typeof c.name_pattern === 'string' ? c.name_pattern : '^[a-z][a-z0-9-]{2,20}$'); } catch { throw new Error('res-service-hosts: caps.name_pattern invalid'); }
  return {
    gcp: {
      project: s('project'), region: s('region'), zone: s('zone'), network: s('network'), machineType: s('machine_type'),
      diskGb: n(g.disk_gb, 'providers.gcp.disk_gb', 10, 200), diskType: s('disk_type'), imageFamily: s('image_family'), imageProject: s('image_project'),
      estUsdPerHour: n(g.est_usd_per_hour, 'providers.gcp.est_usd_per_hour', 0, 10), publicTcpPorts: ports as number[], iapSourceRange: iap,
      dnsProject: typeof g.dns?.project === 'string' && g.dns.project ? g.dns.project : s('project'),
      dnsTtlSec: n(g.dns?.ttl_sec ?? 300, 'providers.gcp.dns.ttl_sec', 30, 86400),
      secretsProject: typeof g.secrets?.project === 'string' && g.secrets.project ? g.secrets.project : s('project'),
      tailnetAuthkeySecret: typeof g.tailnet?.authkey_secret === 'string' && g.tailnet.authkey_secret ? g.tailnet.authkey_secret : null,
    },
    caps: {
      maxLiveServices: n(c.max_live_services ?? 3, 'caps.max_live_services', 1, 20),
      monthlyUsdPerService: n(c.monthly_usd_per_service ?? 40, 'caps.monthly_usd_per_service', 1, 2000),
      namePattern: pattern,
      maxAttempts: n(c.max_attempts ?? 3, 'caps.max_attempts', 1, 20),
      reconcileLockStaleMin: n(c.reconcile_lock_stale_min ?? 60, 'caps.reconcile_lock_stale_min', 5, 1440),
      hoursPerMonth: n(c.est_hours_per_month ?? 730, 'caps.est_hours_per_month', 672, 744),
    },
  };
}
export const loadServicePolicy = (path = SERVICE_POLICY_PATH): ServicePolicy => parseServicePolicy(parseYaml(readFileSync(path, 'utf8')));

// ── ledger ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ServiceState = 'requested' | 'provisioning' | 'active' | 'stopping' | 'stopped' | 'failed';
export interface ServiceResources {
  serviceAccount?: string; secretBindings?: string[]; address?: string; ip?: string; firewalls?: string[]; instance?: string;
  dnsZone?: string; dnsName?: string; tailnetNode?: string;
}
export interface ServiceLease {
  id: string; kind: 'service'; name: string; provider: 'gcp'; project: string; region: string; zone: string;
  /** pinned at request: where the DNS record and the secret bindings live (a later policy edit never redirects a tear-down) */
  dnsProject?: string; secretsProject?: string;
  dns: string | null; secrets: string[]; reason: string; requester: string; state: ServiceState;
  requestedAt: string; startedAt?: string; stopRequestedAt?: string; stoppedAt?: string;
  ratePerHourUsd: number; resources: ServiceResources; step?: string; attempts: number; failReason?: string;
  /** the first billable resource (the static address) was made — spend counts from here even when the row never reached active */
  billingFrom?: string;
  /** Older active rows are backfilled on their next reconcile. */
  hostRegistryActivated?: boolean;
  guardianHandedOff?: boolean;
}
export const servicesPath = (root: string) => join(root, 'service-leases.json');
const reconcileLockPath = (root: string) => join(root, 'service-reconcile.lock');

export function loadServices(root: string): ServiceLease[] {
  const p = servicesPath(root);
  if (!existsSync(p)) return [];
  // a damaged ledger is an error, never «no services» — the next write would drop every resource it tracks
  let v: unknown;
  try { v = JSON.parse(readFileSync(p, 'utf8')); } catch { throw new Error(`service ledger unreadable: ${p} — fix or restore it before any service change`); }
  if (!Array.isArray(v)) throw new Error(`service ledger is not a list: ${p}`);
  return v as ServiceLease[];
}
function saveServices(root: string, rows: readonly ServiceLease[]): void {
  mkdirSync(root, { recursive: true });
  const p = servicesPath(root); const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rows, null, 1)}\n`, { mode: 0o600 });
  renameSync(tmp, p);
}
function mutate<T>(root: string, fn: (rows: ServiceLease[]) => T): T {
  return withLeaseLock(root, 'service-host', () => { const rows = loadServices(root); const out = fn(rows); saveServices(root, rows); return out; });
}
const LIVE: ServiceState[] = ['requested', 'provisioning', 'active', 'stopping', 'failed'];
export const isServiceLive = (l: ServiceLease) => LIVE.includes(l.state);

export function dueServices(root: string, policy: ServicePolicy): ServiceLease[] {
  return loadServices(root).filter(l => isServiceLive(l)
    && (l.state !== 'active' || !!l.stopRequestedAt)
    && (l.state !== 'failed' || l.attempts < policy.caps.maxAttempts || !l.guardianHandedOff));
}

/** Resource names — all derived from the service name so stop deletes exactly what request made. */
export function serviceNames(name: string, project: string) {
  const base = `elanous-svc-${name}`;
  return { base, instance: base, address: base, tag: base, fwWeb: `${base}-web`, fwIap: `${base}-iap`,
    saId: `svc-${name}`.slice(0, 30), saEmail: `${`svc-${name}`.slice(0, 30)}@${project}.iam.gserviceaccount.com` };
}

export interface ServiceRequest { name: string; dns: string | null; secrets: string[]; reason: string; requester: string }
export type RequestOutcome = { ok: true; lease: ServiceLease; estMonthUsd: number } | { ok: false; code: 'invalid' | 'duplicate' | 'cap' | 'needs-ceo'; message: string };

export function requestService(root: string, policy: ServicePolicy, req: ServiceRequest, now: Date): RequestOutcome {
  const name = req.name.trim();
  if (!policy.caps.namePattern.test(name) || !IDENT.test(`elanous-svc-${name}`)) return { ok: false, code: 'invalid', message: `service name must match ${policy.caps.namePattern.source}` };
  const dns = req.dns ? req.dns.trim().toLowerCase().replace(/\.$/, '') : null;
  if (dns && !FQDN.test(dns)) return { ok: false, code: 'invalid', message: `--dns must be a host name like relay.example.com (got ${req.dns})` };
  const bad = req.secrets.filter((s) => !SECRET_NAME.test(s));
  if (bad.length) return { ok: false, code: 'invalid', message: `secret names invalid: ${bad.join(', ')}` };
  if (!req.reason.trim()) return { ok: false, code: 'invalid', message: '--reason required' };
  const estMonthUsd = Math.round(policy.gcp.estUsdPerHour * policy.caps.hoursPerMonth * 100) / 100;
  if (estMonthUsd > policy.caps.monthlyUsdPerService) {
    return { ok: false, code: 'needs-ceo', message: `estimated $${estMonthUsd}/month is over the per-service cap $${policy.caps.monthlyUsdPerService} (res-service-hosts.yaml caps)` };
  }
  return mutate(root, (rows): RequestOutcome => {
    const live = rows.filter(isServiceLive);
    if (live.some((l) => l.name === name)) return { ok: false, code: 'duplicate', message: `service ${name} is already live (${live.find((l) => l.name === name)!.id})` };
    if (live.length >= policy.caps.maxLiveServices) return { ok: false, code: 'cap', message: `${live.length} live services — cap ${policy.caps.maxLiveServices} (res-service-hosts.yaml)` };
    const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 13);
    let id = `S-${name}-${stamp}`; for (let k = 2; rows.some((r) => r.id === id); k++) id = `S-${name}-${stamp}-${k}`;
    const lease: ServiceLease = {
      id, kind: 'service', name, provider: 'gcp', project: policy.gcp.project, region: policy.gcp.region, zone: policy.gcp.zone,
      dnsProject: policy.gcp.dnsProject, secretsProject: policy.gcp.secretsProject,
      dns, secrets: [...new Set(req.secrets)], reason: req.reason.trim(), requester: req.requester, state: 'requested',
      requestedAt: now.toISOString(), ratePerHourUsd: policy.gcp.estUsdPerHour, resources: {}, attempts: 0,
    };
    rows.push(lease);
    receipt(root, { kind: 'service', event: 'requested', id, name, dns, secrets: lease.secrets.length, requester: req.requester, estMonthUsd }, now);
    return { ok: true, lease, estMonthUsd };
  });
}

/** A row that used up its attempts (the cause fixed outside — a policy, a permission) gets its attempts back; nothing else changes. */
export function requestServiceRetry(root: string, idOrName: string, now: Date): ServiceLease | null {
  return mutate(root, (rows) => {
    const l = rows.find((r) => r.state === 'failed' && (r.id === idOrName || r.name === idOrName));
    if (!l) return null;
    l.attempts = 0;
    delete l.guardianHandedOff;
    receipt(root, { kind: 'service', event: 'retry', id: l.id, name: l.name, step: l.step ?? null }, now);
    return { ...l };
  });
}

/** Requester done → the next reconcile tears everything down (any live state, including failed half-made ones). */
export function requestServiceStop(root: string, idOrName: string, now: Date): ServiceLease | null {
  return mutate(root, (rows) => {
    const l = rows.find((r) => isServiceLive(r) && (r.id === idOrName || r.name === idOrName));
    if (!l) return null;
    l.stopRequestedAt ??= now.toISOString();
    l.attempts = 0;
    delete l.guardianHandedOff;
    receipt(root, { kind: 'service', event: 'stop-requested', id: l.id, name: l.name }, now);
    return { ...l };
  });
}

// ── the cloud seam ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ServiceTarget { lease: ServiceLease; shape: GcpServiceShape; names: ReturnType<typeof serviceNames> }
/** Every call is idempotent: ensure* returns the existing resource when present; delete* is a no-op when absent. */
export interface ServiceCloud {
  /** before anything is made: what would refuse this shape (an org policy on external IPs …) — [] = clear */
  preflight?(t: ServiceTarget): string[];
  ensureIdentity(t: ServiceTarget): string;
  grantSecret(t: ServiceTarget, email: string, secret: string): void;
  revokeSecret(t: ServiceTarget, email: string, secret: string): void;
  ensureAddress(t: ServiceTarget): { name: string; ip: string };
  ensureFirewalls(t: ServiceTarget): string[];
  ensureInstance(t: ServiceTarget, email: string, ip: string): string;
  /** the managed zone whose DNS name is the longest suffix of fqdn · null = none */
  findDnsZone(t: ServiceTarget, fqdn: string): string | null;
  /** create the A record, or accept it when it already points at ip · a record pointing elsewhere is someone else's → throw */
  ensureDns(t: ServiceTarget, zone: string, fqdn: string, ip: string): void;
  joinTailnet(t: ServiceTarget, authkey: string): string;
  leaveTailnet(t: ServiceTarget): void;
  /** delete the A record only while it still points at ip (ours) — a changed record is left alone */
  deleteDns(t: ServiceTarget, zone: string, fqdn: string, ip: string): void;
  deleteInstance(t: ServiceTarget): void;
  deleteFirewalls(t: ServiceTarget): void;
  deleteAddress(t: ServiceTarget): void;
  deleteIdentity(t: ServiceTarget): void;
  /** what is still there for this service (names) — the «잔재 0» check */
  leftovers(t: ServiceTarget, dns: { zone: string; fqdn: string; ip: string } | null, secrets: readonly { email: string; secret: string }[]): string[];
}

export interface ReconcileDeps {
  cloud: ServiceCloud;
  policy: ServicePolicy;
  now?: () => Date;
  /** CLI supplies the current universe's world ledger; standalone runs keep it beside the leases. */
  ledgerPath?: string;
  /** the tailnet join key (eln secret) — null = skip the tailnet step (sim · or no key configured) */
  tailnetKey?: () => string | null;
  log?: (line: string) => void;
  /** Instance root for the incident ledger and guardian inbox; defaults to the current instance. */
  stateRoot?: string;
}
export interface ReconcileRow { id: string; name: string; from: ServiceState; to: ServiceState; step?: string; error?: string }

const UP = ['preflight', 'identity', 'secrets', 'address', 'firewall', 'instance', 'dns', 'tailnet'] as const;
const DOWN = ['tailnet', 'dns', 'instance', 'firewall', 'address', 'secrets', 'identity', 'verify'] as const;

function lockRun<T>(root: string, staleMin: number, fn: () => T): T | null {
  mkdirSync(root, { recursive: true });
  const p = reconcileLockPath(root);
  try { mkdirSync(p); } catch {
    // a reconcile that died long ago (> 60 min) does not hold the door forever
    try { if (Date.now() - statSync(p).mtimeMs > staleMin * 60_000) { rmSync(p, { recursive: true, force: true }); mkdirSync(p); } else return null; } catch { return null; }
  }
  try { return fn(); } finally { rmSync(p, { recursive: true, force: true }); }
}

function shapeOf(l: ServiceLease, policy: ServicePolicy): GcpServiceShape {
  // the row's own placement wins (a policy edit never moves a live service)
  return { ...policy.gcp, project: l.project, region: l.region, zone: l.zone,
    dnsProject: l.dnsProject ?? policy.gcp.dnsProject, secretsProject: l.secretsProject ?? policy.gcp.secretsProject };
}

/** One pass over the ledger: walk requested/provisioning rows up, stop-requested rows down. Returns what moved. */
export function reconcileServices(root: string, deps: ReconcileDeps): ReconcileRow[] | null {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const ledgerPath = deps.ledgerPath ?? resourceLedgerPath(root);
  function handoff(l: ServiceLease) {
    try {
      const stateRoot = deps.stateRoot ?? effectiveInstanceRoot();
      const guardian = parseYaml(readFileSync(join(REPO, 'graphs', 'loop-agents', 'guardian', 'agent.yaml'), 'utf8')) as { identity?: { address?: string } };
      const owner = guardian.identity?.address;
      if (!owner) throw new Error('guardian identity address missing');
      const io = liveIncidentIo(stateRoot, (key, to, body, meta) => {
        const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
        try { return postIncidentMail(store, { from: owner, key, to, body, meta }).id; }
        finally { store.close(); }
      });
      if (!io) throw new Error('incident policy unavailable');
      const incident = raise(io, { key: `service-lease:${l.id}`, owner, by: owner, actionRequired: true,
        detail: `Service ${l.name} failed ${l.attempts}/${deps.policy.caps.maxAttempts}: ${l.failReason}. Fix the cause, then retry or request stop.` }, now());
      if (incident.outcome === 'refused') throw new Error(incident.error ?? 'incident refused');
      // An opened incident can still have undelivered mail. A merged detection sends nothing.
      const key = incident.incident?.key;
      if (!key) throw new Error('incident missing');
      if (incident.outcome === 'merged' && incident.incident?.meta.pendingNotices?.length) {
        tick({ ...io, facts: undefined }, now(), { only: i => i.key === key });
      }
      const current = readIncidents(io).find(i => i.key === key);
      if (!current || current.meta.pendingNotices?.length) throw new Error('incident delivery pending');
      mutate(root, rows => {
        const row = rows.find(r => r.id === l.id);
        if (row?.state === 'failed' && row.attempts === l.attempts) row.guardianHandedOff = true;
      });
      receipt(root, { kind: 'service', event: 'guardian-handoff', id: l.id, outcome: incident.outcome, owner }, now());
      log(`${l.id} guardian incident ${incident.outcome}`);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error);
      receipt(root, { kind: 'service', event: 'guardian-handoff-failed', id: l.id, reason }, now());
      log(`${l.id} guardian incident failed: ${reason}`);
    }
  }
  return lockRun(root, deps.policy.caps.reconcileLockStaleMin, () => {
    const moved: ReconcileRow[] = [];
    for (const snap of loadServices(root)) {
      if (!isServiceLive(snap)) continue;
      if (!snap.stopRequestedAt && snap.state === 'active' && snap.hostRegistryActivated) continue;
      if (snap.state === 'failed' && snap.attempts >= deps.policy.caps.maxAttempts) {
        if (!snap.guardianHandedOff) handoff(snap);
        continue;
      }
      const from = snap.state;
      const l: ServiceLease = JSON.parse(JSON.stringify(snap));
      const t: ServiceTarget = { lease: l, shape: shapeOf(l, deps.policy), names: serviceNames(l.name, l.project) };
      // a stop written by another process while this run walks up is never overwritten — and it ends the walk up
      const save = () => mutate(root, (rows) => {
        const i = rows.findIndex((r) => r.id === l.id); if (i < 0) return;
        if (rows[i]!.stopRequestedAt && !l.stopRequestedAt) {
          l.stopRequestedAt = rows[i]!.stopRequestedAt;
          l.attempts = rows[i]!.attempts;
        }
        rows[i] = { ...l, resources: { ...l.resources } };
      });
      delete l.guardianHandedOff;
      let down = !!l.stopRequestedAt;
      l.state = down ? 'stopping' : 'provisioning'; save();
      try {
        if (!down && from !== 'active' && snap.step !== 'register-host') {
          for (const st of UP) {
            l.step = st; save();
            if (l.stopRequestedAt) break;
            log(`${l.id} up ${st}`);
            // a paid resource is counted from the moment we ASK for it (a crash after the create still shows in spend)
            if (st === 'address') { l.billingFrom ??= now().toISOString(); save(); }
            stepUp(st, t, deps, save);
            save();
          }
        }
        if (l.stopRequestedAt) { down = true; l.state = 'stopping'; save(); }
        if (down && snap.step !== 'retire-host') {
          for (const st of DOWN) { l.step = st; save(); log(`${l.id} down ${st}`); stepDown(st, t, deps); save(); }
        }
        l.step = down ? 'retire-host' : 'register-host';
        save();
        // Persist the cursor first so a ledger failure retries without repeating completed cloud work.
        writeServiceHost(t.names.instance, l.provider, !down, l.id, { ledgerPath, now: now() });
        if (down) { l.state = 'stopped'; l.stoppedAt = now().toISOString(); l.resources = {}; }
        else { l.state = 'active'; l.startedAt ??= now().toISOString(); l.hostRegistryActivated = true; }
        l.step = undefined; l.failReason = undefined; l.attempts = 0; save();
        receipt(root, { kind: 'service', event: l.state, id: l.id, name: l.name, ip: l.resources.ip ?? null, dns: l.resources.dnsName ?? null }, now());
        moved.push({ id: l.id, name: l.name, from, to: l.state });
      } catch (e) {
        l.state = 'failed'; l.attempts += 1; l.failReason = `${l.step}: ${String((e as Error)?.message ?? e).slice(0, 300)}`; save();
        receipt(root, { kind: 'service', event: 'failed', id: l.id, name: l.name, step: l.step, attempt: l.attempts, reason: l.failReason }, now());
        if (l.attempts >= deps.policy.caps.maxAttempts) {
          handoff(l);
        }
        moved.push({ id: l.id, name: l.name, from, to: 'failed', step: l.step, error: l.failReason });
      }
    }
    return moved;
  });
}

function stepUp(st: typeof UP[number], t: ServiceTarget, deps: ReconcileDeps, persist: () => void): void {
  const { lease: l, names } = t; const c = deps.cloud; const r = l.resources;
  switch (st) {
    case 'preflight': {
      const why = c.preflight ? c.preflight(t) : [];
      if (why.length) throw new Error(`preflight: ${why.join(' · ')}`);
      return;
    }
    case 'identity': r.serviceAccount = c.ensureIdentity(t); return;
    case 'secrets':
      r.secretBindings ??= [];
      for (const s of l.secrets) { c.grantSecret(t, r.serviceAccount ?? names.saEmail, s); if (!r.secretBindings.includes(s)) r.secretBindings.push(s); }
      return;
    case 'address': { const a = c.ensureAddress(t); r.address = a.name; r.ip = a.ip; return; }
    case 'firewall': r.firewalls = c.ensureFirewalls(t); return;
    case 'instance': r.instance = c.ensureInstance(t, r.serviceAccount ?? names.saEmail, r.ip!); return;
    case 'dns': {
      if (!l.dns) return;
      const zone = c.findDnsZone(t, l.dns);
      if (!zone) throw new Error(`no managed DNS zone in ${t.shape.dnsProject} covers ${l.dns}`);
      // written down BEFORE the create: a run that dies right after still knows where to look; delete/verify act only while the
      // record points at our IP, so a name someone else holds is never touched even though it is noted here
      r.dnsZone = zone; r.dnsName = l.dns; persist();
      c.ensureDns(t, zone, l.dns, r.ip!); return;
    }
    case 'tailnet': {
      if (!t.shape.tailnetAuthkeySecret) return; // the policy names no join key → management stays IAP-only («tailnet -» in the list)
      const key = deps.tailnetKey ? deps.tailnetKey() : null;
      if (!key) throw new Error(`tailnet join key ${t.shape.tailnetAuthkeySecret} is not in eln secret — the host would have no management path`);
      // noted before the join: a run that dies right after still logs the node out at stop
      r.tailnetNode = t.names.base; persist();
      r.tailnetNode = c.joinTailnet(t, key); return;
    }
  }
}

function stepDown(st: typeof DOWN[number], t: ServiceTarget, deps: ReconcileDeps): void {
  const { lease: l, names } = t; const c = deps.cloud; const r = l.resources;
  switch (st) {
    case 'tailnet': if (r.tailnetNode) { c.leaveTailnet(t); r.tailnetNode = undefined; } return; // a failed logout fails the step (retried)
    case 'dns': {
      // only a record this lease made (dnsName set) and only while it still points at our IP
      if (r.dnsName && r.dnsZone && r.ip) c.deleteDns(t, r.dnsZone, r.dnsName, r.ip);
      return; // dnsName stays until verify — a delete that silently did nothing is retried on the next tick
    }
    case 'instance': c.deleteInstance(t); r.instance = undefined; return;
    case 'firewall': c.deleteFirewalls(t); r.firewalls = undefined; return;
    case 'address': c.deleteAddress(t); r.address = undefined; return; // r.ip stays until verify (the DNS check needs it)
    case 'secrets':
      for (const s of new Set([...(r.secretBindings ?? []), ...l.secrets])) c.revokeSecret(t, r.serviceAccount ?? names.saEmail, s);
      r.secretBindings = undefined; return;
    case 'identity': c.deleteIdentity(t); return;
    case 'verify': {
      const ip = r.ip;
      const left = c.leftovers(t, l.dns && r.dnsZone && ip ? { zone: r.dnsZone, fqdn: l.dns, ip } : null, l.secrets.map((s) => ({ email: names.saEmail, secret: s })));
      if (left.length) throw new Error(`left behind: ${left.join(', ')}`);
      r.serviceAccount = undefined; r.dnsZone = undefined; r.dnsName = undefined; r.ip = undefined; return;
    }
  }
}

/** One line per service for `eln res lease list`. */
export function serviceLine(l: ServiceLease, policy?: ServicePolicy): string {
  const maxAttempts = policy?.caps.maxAttempts ?? 3; const hours = policy?.caps.hoursPerMonth ?? 730; // 출처: res-service-hosts.yaml caps defaults
  const r = l.resources;
  const where = `${l.provider}:${l.project}/${l.zone}`;
  const res = [r.instance && `vm ${r.instance}`, r.ip && `ip ${r.ip}`, r.dnsName && `dns ${r.dnsName}`, r.firewalls?.length && `fw ${r.firewalls.length}`,
    r.serviceAccount && 'sa', r.secretBindings?.length && `secrets ${r.secretBindings.length}`, `tailnet ${r.tailnetNode ?? '-'}`].filter(Boolean).join(' · ');
  return `${l.id} service ${l.name} ${l.state}${l.stopRequestedAt && l.state !== 'stopped' ? ' (stop requested)' : ''} · ${where} · ${res}`
    + `${l.failReason ? ` · ${l.failReason} (attempt ${l.attempts}/${maxAttempts})` : ''} · ~$${(l.ratePerHourUsd * hours).toFixed(0)}/mo · ${l.requester}: ${l.reason}`;
}

/** Service rows as lease-like spend rows (`eln res spend` · monthly cap). */
export function serviceSpendRows(rows: readonly ServiceLease[]) {
  return rows.filter((l) => l.startedAt ?? l.billingFrom).map((l) => ({
    id: l.id, host: `svc:${l.name}`, ttlMin: 0, budgetUsd: null, reason: l.reason, requester: l.requester,
    state: (l.state === 'stopped' ? 'stopped' : 'active') as 'stopped' | 'active', requestedAt: l.requestedAt, startedAt: l.billingFrom ?? l.startedAt,
    stoppedAt: l.stoppedAt, ratePerHourUsd: l.ratePerHourUsd,
  }));
}

export const startupScript = (): string => [
  '#!/bin/bash',
  '# GUARDIAN-SERVICE-HOST boot: tailscale only (no key here — the join key arrives once over the IAP ssh stdin)',
  'command -v tailscale >/dev/null || (curl -fsSL https://tailscale.com/install.sh | sh)',
  '',
].join('\n');
export const scriptDir = (root: string) => dirname(servicesPath(root));
