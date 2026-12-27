import { withOpsValues } from '../kit/ops-values/reader.js';
/**
 * LEASE-PROVIDER-ADAPTER-AZURE (대표 12-10 22:1x «수호자 임대 문에 Azure 공급자가 없다 — 해결» · 12:0x «임대 원장 관리는 수호자를 통해서»).
 * 🔗 graphs/policies/res-vm-providers.yaml · cell LEASE-PROVIDER-ADAPTER-AZURE · same shape as service-host.ts (ledger ⊕ ensure steps ⊕ 잔재 0)
 *
 * The guardian door's third lease shape: ONE leased machine made by a provider adapter, with an OS choice. A lease is one resource
 * group (RG = prefix ⊕ lease id): `request` writes a row; `tick` walks it up (group → admin secret → vm → admin access) writing every
 * resource id back after each step; an active row past `expiresAt` is stopped by the same tick (the guardian trigger runs it); a spot
 * VM the provider evicted becomes `evicted` and is retried (≤ caps.max_attempts); `stop` deletes the group and reads it back — only
 * «no group and 0 resources» closes the row with its hours and estimated cost. A leftover keeps the row open and raises one card.
 *
 * 세 얼굴: 관측 = `eln res lease list` (vm rows) ⊕ receipts.jsonl ⊕ `eln res spend` / 판단 근거 = res-vm-providers.yaml ⊕ vm-leases.json /
 *          수복과 인계 = resume from the step cursor · eviction → retry · leftover → GUARDIAN card (the row names what is left).
 * The admin password is generated here, kept only in `eln secret` (res-lease-admin-<id>) and handed to the seam as a getter — never
 * printed, logged, written to the ledger or put in argv.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { receipt, withLeaseLock } from './burst.js';
import { leaseSshPath, removeLeaseSshAlias, restoreLeaseSsh, snapshotLeaseSsh, writeLeaseSshAlias } from '../kit/win-ps/lease-ssh.js';

const REPO = resolve(import.meta.dir, '../..');
export const VM_POLICY_PATH = join(REPO, 'graphs', 'policies', 'res-vm-providers.yaml');

export type VmOs = 'linux' | 'windows11' | 'windows-server';
export type OsFamily = 'linux' | 'windows';
export const osFamily = (os: VmOs): OsFamily => (os === 'linux' ? 'linux' : 'windows');
type Rate = { regular: number; spot: number };

export interface AzureShape {
  tailscaleInstallUrl?: string;
  adapter: 'azure-cli'; subscription: string; location: string; groupPrefix: string; defaultSize: string; nestedVirtSizePattern: RegExp;
  sizes: Record<string, Record<OsFamily, Rate>>; images: Partial<Record<VmOs, string>>; licenses: Partial<Record<VmOs, string>>; securityType: string; osDiskGb: number;
  spot: { default: boolean; evictionPolicy: 'Delete' | 'Deallocate'; maxPrice: number; quotaFallbackSizes: Record<string, string> };
  admin: { user: string; passwordLength: number }; adminPorts: Record<OsFamily, number[]>; adminSources: string[]; addRequesterEgressIp: boolean;
  /** WIN-LEASE-SSH-ALIAS: the default IdentityFile of a managed ssh alias (absent = `--identity` is required) */
  sshAlias?: { identityFile: string };
}
export interface CapacityShape { adapter: 'capacity'; os: VmOs[] }
export interface VmPolicy {
  osValues: VmOs[];
  providers: Record<string, AzureShape | CapacityShape>;
  caps: { maxLive: number; maxTtlMin: number; budgetUsdPerLease: number; maxAttempts: number; reconcileLockStaleMin: number };
}

const CIDR = /^(\d{1,3})(\.\d{1,3}){3}\/(\d{1,2})$/;
export const isNarrowCidr = (c: string): boolean => {
  const m = CIDR.exec(c.trim()); if (!m) return false;
  const bits = Number(m[3]);
  return bits >= 8 && bits <= 32 && c.split('/')[0]!.split('.').every((o) => Number(o) <= 255); // 출처: /8 = the widest admin source we accept (never 0.0.0.0/0)
};

export function parseVmPolicy(raw: unknown): VmPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const E = (m: string) => new Error(`res-vm-providers: ${m}`);
  if (r.version !== 1) throw E('version 1 required');
  const osValues = Array.isArray(r.os_values) ? r.os_values as VmOs[] : [];
  if (!osValues.length) throw E('os_values required');
  const num = (v: unknown, k: string, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw E(`${k} must be a number in [${min}, ${max}]`);
    return v;
  };
  const providers: VmPolicy['providers'] = {};
  for (const [name, p] of Object.entries((r.providers ?? {}) as Record<string, any>)) {
    if (p?.adapter === 'capacity') {
      const os = Array.isArray(p.os) ? p.os as VmOs[] : [];
      if (!os.every((o) => osValues.includes(o))) throw E(`providers.${name}.os lists an OS outside os_values`);
      providers[name] = { adapter: 'capacity', os };
      continue;
    }
    if (p?.adapter !== 'azure-cli') throw E(`providers.${name}.adapter must be azure-cli or capacity`);
    const s = (k: string) => { const v = p[k]; if (typeof v !== 'string' || !v.trim()) throw E(`providers.${name}.${k} required`); return v.trim(); };
    const sizes: AzureShape['sizes'] = {};
    for (const [size, fam] of Object.entries((p.sizes ?? {}) as Record<string, any>)) {
      const rate = (f: string) => ({ regular: num(fam?.[f]?.regular, `${size}.${f}.regular`, 0, 50), spot: num(fam?.[f]?.spot, `${size}.${f}.spot`, 0, 50) }); // 출처: $50/h = far above any size we lease
      sizes[size] = { linux: rate('linux'), windows: rate('windows') };
    }
    if (!Object.keys(sizes).length) throw E(`providers.${name}.sizes required (the price estimate)`);
    const images = (p.images ?? {}) as Partial<Record<VmOs, string>>;
    for (const k of Object.keys(images)) if (!osValues.includes(k as VmOs)) throw E(`providers.${name}.images.${k} is not in os_values`);
    let pattern: RegExp; try { pattern = new RegExp(s('nested_virt_size_pattern')); } catch { throw E(`providers.${name}.nested_virt_size_pattern invalid`); }
    const sources = Array.isArray(p.admin_sources) ? p.admin_sources as string[] : [];
    if (!sources.every(isNarrowCidr)) throw E(`providers.${name}.admin_sources must be CIDRs no wider than /8`);
    const ev = p.spot?.eviction_policy;
    if (ev !== 'Delete' && ev !== 'Deallocate') throw E(`providers.${name}.spot.eviction_policy must be Delete or Deallocate`);
    const ports = (f: OsFamily) => { const v = p.admin_ports?.[f]; if (!Array.isArray(v) || !v.every((x: unknown) => Number.isInteger(x))) throw E(`providers.${name}.admin_ports.${f} required`); return v as number[]; };
    const defaultSize = s('default_size');
    if (!sizes[defaultSize]) throw E(`providers.${name}.default_size must be one of sizes`);
    const quotaFallbackSizes = p.spot?.quota_fallback_sizes ?? {};
    if (!quotaFallbackSizes || typeof quotaFallbackSizes !== 'object' || Array.isArray(quotaFallbackSizes)) throw E(`providers.${name}.spot.quota_fallback_sizes must be a map`);
    for (const [from, to] of Object.entries(quotaFallbackSizes)) {
      if (typeof to !== 'string' || !sizes[from] || !sizes[to] || from === to || !pattern.test(to) ||
          sizes[to]!.linux.spot > sizes[from]!.linux.spot || sizes[to]!.windows.spot > sizes[from]!.windows.spot)
        throw E(`providers.${name}.spot.quota_fallback_sizes invalid ${from} → ${String(to)}`);
      // A fallback must terminate and cannot loop through other configured sizes.
      if (Object.prototype.hasOwnProperty.call(quotaFallbackSizes, to)) throw E(`providers.${name}.spot.quota_fallback_sizes chains are not supported`);
    }
    providers[name] = {
      ...(p.tailscale_install_url ? { tailscaleInstallUrl: s('tailscale_install_url') } : {}),
      adapter: 'azure-cli', subscription: s('subscription'), location: s('location'), groupPrefix: s('group_prefix'), defaultSize,
      nestedVirtSizePattern: pattern, sizes, images, licenses: (p.licenses ?? {}) as Partial<Record<VmOs, string>>, securityType: s('security_type'), osDiskGb: num(p.os_disk_gb, `providers.${name}.os_disk_gb`, 30, 1024), // 출처: Azure OS disk bounds we accept
      spot: { default: p.spot?.default !== false, evictionPolicy: ev, maxPrice: num(p.spot?.max_price ?? -1, 'spot.max_price', -1, 50), quotaFallbackSizes },
      admin: { user: s2(p.admin?.user, `providers.${name}.admin.user`, E), passwordLength: num(p.admin?.password_length, 'admin.password_length', 16, 72) }, // 출처: Azure admin password 12..72 · we ask ≥ 16
      adminPorts: { linux: ports('linux'), windows: ports('windows') }, adminSources: sources, addRequesterEgressIp: p.add_requester_egress_ip === true,
      ...(p.ssh_alias === undefined ? {} : { sshAlias: { identityFile: s2(p.ssh_alias?.identity_file, `providers.${name}.ssh_alias.identity_file`, E) } }),
    };
  }
  if (!Object.keys(providers).length) throw E('providers required');
  const c = (r.caps ?? {}) as Record<string, unknown>;
  return {
    osValues, providers,
    caps: {
      maxLive: num(c.max_live, 'caps.max_live', 1, 50), maxTtlMin: num(c.max_ttl_min, 'caps.max_ttl_min', 15, 10080), // 출처: 15 min … 7 days
      budgetUsdPerLease: num(c.budget_usd_per_lease, 'caps.budget_usd_per_lease', 0, 10000), maxAttempts: num(c.max_attempts, 'caps.max_attempts', 1, 20),
      reconcileLockStaleMin: num(c.reconcile_lock_stale_min, 'caps.reconcile_lock_stale_min', 5, 1440),
    },
  };
}
function s2(v: unknown, k: string, E: (m: string) => Error): string { if (typeof v !== 'string' || !v.trim()) throw E(`${k} required`); return v.trim(); }
export const loadVmPolicy = (path = VM_POLICY_PATH): VmPolicy => parseVmPolicy(withOpsValues('res-vm-providers.yaml', parseYaml(readFileSync(path, 'utf8'))));

// ── ledger ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type VmState = 'requested' | 'provisioning' | 'active' | 'evicted' | 'stopping' | 'stopped' | 'failed';
export interface VmResources {
  groupId?: string; vm?: string; vmId?: string; nic?: string; publicIp?: string; ip?: string; nsg?: string; disk?: string; vnet?: string; rules?: string[];
}
export interface VmLeaseExtension {
  at: string;
  previousExpiresAt: string;
  expiresAt: string;
  reason?: string;
  requester?: string;
  clamped?: boolean;
  clampedBy?: 'budget' | 'max-ttl';
  requestedUntil?: string;
}
export interface VmLease {
  id: string; kind: 'vm'; provider: string; os: VmOs; image: string; size: string; priority: 'spot' | 'regular'; evictionPolicy: 'Delete' | 'Deallocate' | null;
  subscription: string; location: string; resourceGroup: string; adminUser: string; adminSecret: string; adminSources: string[]; adminPorts: number[];
  ttlMin: number; budgetUsd: number; ratePerHourUsd: number; reason: string; requester: string; state: VmState;
  requestedAt: string; startedAt?: string; expiresAt?: string; stopRequestedAt?: string; stopReason?: string; stoppedAt?: string;
  extendReason?: string; extensions?: VmLeaseExtension[];
  /** the first billable resource (the VM) was asked for — spend counts from here even when the row never reached active */
  billingFrom?: string; hours?: number; costUsd?: number;
  resources: VmResources; quotaFallbacks?: Array<{ from: string; to: string; reason: string }>; step?: string; attempts: number; evictions: number; failReason?: string; adopted?: boolean; cardRaisedAt?: string;
  /** WIN-LEASE-SSH-ALIAS: the managed ssh alias written for this VM — the stop path removes it (잔재 0) */
  sshAlias?: { host: string; user: string };
}
export const vmLeasesPath = (root: string) => join(root, 'vm-leases.json');
const lockPath = (root: string) => join(root, 'vm-reconcile.lock');

export function loadVmLeases(root: string): VmLease[] {
  const p = vmLeasesPath(root);
  if (!existsSync(p)) return [];
  let v: unknown;
  try { v = JSON.parse(readFileSync(p, 'utf8')); } catch { throw new Error(`vm lease ledger unreadable: ${p} — fix or restore it before any vm change`); }
  if (!Array.isArray(v)) throw new Error(`vm lease ledger is not a list: ${p}`);
  return v as VmLease[];
}
function saveVmLeases(root: string, rows: readonly VmLease[]): void {
  mkdirSync(root, { recursive: true });
  const p = vmLeasesPath(root); const tmp = `${p}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(rows, null, 1)}\n`, { mode: 0o600 });
    renameSync(tmp, p);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
    throw err;
  }
}
function mutate<T>(root: string, fn: (rows: VmLease[]) => T): T {
  return withLeaseLock(root, 'vm-lease', () => { const rows = loadVmLeases(root); const out = fn(rows); saveVmLeases(root, rows); return out; });
}
const LIVE: VmState[] = ['requested', 'provisioning', 'active', 'evicted', 'stopping', 'failed'];
export const isVmLive = (l: VmLease) => LIVE.includes(l.state);
const find = (rows: VmLease[], idOrGroup: string) => rows.find((r) => isVmLive(r) && (r.id === idOrGroup || r.resourceGroup === idOrGroup || r.resources.vm === idOrGroup));

export const adminSecretId = (id: string) => `res-lease-admin-${id.toLowerCase()}`;
export const groupName = (prefix: string, id: string) => `${prefix}${id.toLowerCase()}`.replace(/[^a-z0-9_.()-]/g, '-').slice(0, 90); // 출처: Azure RG name ≤ 90
export const vmName = (id: string) => `e${id.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 15); // 출처: a Windows computer name is ≤ 15 chars (e + 12-char id)

export interface VmRequest {
  provider: string; os: VmOs; size?: string | null; regular?: boolean; ttlMin: number; budgetUsd?: number | null; reason: string; requester: string;
  /** resolved by the caller from the provider seam (`az account show`) — pinned on the row */
  subscription?: string | null; adminFrom?: string[]; egressIp?: string | null;
}
export type VmRefusal = 'invalid' | 'provider-unknown' | 'os-unsupported' | 'size-unsupported' | 'cap' | 'needs-ceo';
export type VmRequestOutcome =
  | { ok: true; lease: VmLease; estUsd: number }
  | { ok: false; code: VmRefusal; message: string }
  | { ok: false; code: 'capacity'; message: string };

/** Pure check — what the door would make, or why not (`--dry-run` and the request both use it). */
export function planVm(policy: VmPolicy, req: VmRequest): { ok: true; shape: AzureShape; size: string; image: string; rate: number; estUsd: number; sources: string[] } | Exclude<VmRequestOutcome, { ok: true }> {
  const p = policy.providers[req.provider];
  if (!p) return { ok: false, code: 'provider-unknown', message: `provider ${req.provider} is not in res-vm-providers.yaml (${Object.keys(policy.providers).join(' · ')})` };
  if (!policy.osValues.includes(req.os)) return { ok: false, code: 'invalid', message: `--os must be one of ${policy.osValues.join(' · ')} (got ${req.os})` };
  if (p.adapter === 'capacity') {
    if (!p.os.includes(req.os)) {
      const alt = Object.entries(policy.providers).filter(([, s]) => s.adapter === 'azure-cli' && s.images[req.os]).map(([n]) => n);
      return { ok: false, code: 'os-unsupported', message: `provider ${req.provider} does not offer --os ${req.os} (it leases ${p.os.join(' · ')} catalog hosts)${alt.length ? ` — use --provider ${alt.join('|')}` : ''}` };
    }
    return { ok: false, code: 'capacity', message: `provider ${req.provider} --os ${req.os} = the capacity planner (ask by --ram)` };
  }
  const image = p.images[req.os];
  if (!image) return { ok: false, code: 'os-unsupported', message: `provider ${req.provider} has no image for --os ${req.os} (res-vm-providers.yaml images)` };
  const size = req.size ?? p.defaultSize;
  const priced = p.sizes[size];
  if (!priced) return { ok: false, code: 'size-unsupported', message: `size ${size} is not priced in res-vm-providers.yaml (${Object.keys(p.sizes).join(' · ')})` };
  const fam = osFamily(req.os);
  if (fam === 'windows' && !p.nestedVirtSizePattern.test(size)) return { ok: false, code: 'size-unsupported', message: `Windows leases need a nested-virtualization size (${p.nestedVirtSizePattern.source}) — ${size} is not one` };
  if (!Number.isFinite(req.ttlMin) || req.ttlMin <= 0 || req.ttlMin > policy.caps.maxTtlMin) return { ok: false, code: 'invalid', message: `--ttl must be ≤ ${policy.caps.maxTtlMin}m (caps.max_ttl_min)` };
  if (!req.reason.trim()) return { ok: false, code: 'invalid', message: '--reason required' };
  if (req.budgetUsd != null && (!Number.isFinite(req.budgetUsd) || req.budgetUsd < 0)) return { ok: false, code: 'invalid', message: `--budget must be a number ≥ 0 (got ${req.budgetUsd})` };
  const extra = [...(req.adminFrom ?? []), ...(p.addRequesterEgressIp && req.egressIp && /^\d{1,3}(\.\d{1,3}){3}$/.test(req.egressIp) ? [`${req.egressIp}/32`] : [])]; // an IPv6 egress is skipped (the NSG rule is IPv4)
  const bad = extra.filter((c) => !isNarrowCidr(c));
  if (bad.length) return { ok: false, code: 'invalid', message: `admin sources must be CIDRs no wider than /8: ${bad.join(', ')}` };
  const rate = priced[fam][req.regular || !p.spot.default ? 'regular' : 'spot'];
  const rawUsd = rate * (req.ttlMin / 60);
  const estUsd = Math.round(rawUsd * 100) / 100; // 출처: cents (display only — the cap compares the unrounded amount)
  const cap = Math.min(policy.caps.budgetUsdPerLease, req.budgetUsd ?? Number.POSITIVE_INFINITY);
  if (rawUsd > cap) return { ok: false, code: 'needs-ceo', message: `estimated $${estUsd} (${size} ${fam} $${rate}/h × ${req.ttlMin}m) is over the budget $${cap} (--budget · caps.budget_usd_per_lease)` };
  return { ok: true, shape: p, size, image, rate, estUsd, sources: [...new Set([...p.adminSources, ...extra])] };
}

export function requestVm(root: string, policy: VmPolicy, req: VmRequest, now: Date): VmRequestOutcome {
  const plan = planVm(policy, req);
  if (!plan.ok) return plan;
  const { shape, size, image, rate, estUsd, sources } = plan;
  const subscription = shape.subscription === 'current' ? (req.subscription ?? '') : shape.subscription;
  if (!subscription) return { ok: false, code: 'invalid', message: `no ${req.provider} subscription (policy says «current» and the provider seam returned none — az login?)` };
  return mutate(root, (rows): VmRequestOutcome => {
    const live = rows.filter(isVmLive);
    if (live.length >= policy.caps.maxLive) return { ok: false, code: 'cap', message: `${live.length} live vm leases — cap ${policy.caps.maxLive} (res-vm-providers.yaml caps.max_live)` };
    const stamp = now.toISOString().replace(/[-:]/g, '').slice(2, 13); // 출처: YYMMDDTHHMM — short ids keep the VM name ≤ 15 chars
    let id = `V${stamp.replace('T', '')}`; for (let k = 2; rows.some((r) => r.id === id); k++) id = `V${stamp.replace('T', '')}${String.fromCharCode(96 + k)}`;
    const regular = !!req.regular || !shape.spot.default;
    const lease: VmLease = {
      id, kind: 'vm', provider: req.provider, os: req.os, image, size, priority: regular ? 'regular' : 'spot', evictionPolicy: regular ? null : shape.spot.evictionPolicy,
      subscription, location: shape.location, resourceGroup: groupName(shape.groupPrefix, id), adminUser: shape.admin.user, adminSecret: adminSecretId(id),
      adminSources: sources, adminPorts: shape.adminPorts[osFamily(req.os)], ttlMin: req.ttlMin, budgetUsd: Math.min(policy.caps.budgetUsdPerLease, req.budgetUsd ?? Number.POSITIVE_INFINITY),
      ratePerHourUsd: rate, reason: req.reason.trim(), requester: req.requester, state: 'requested', requestedAt: now.toISOString(), resources: {}, attempts: 0, evictions: 0,
      // the lease clock starts at the request: a row that never gets a VM (or fails after one) still expires and frees its slot
      expiresAt: new Date(now.getTime() + req.ttlMin * 60_000).toISOString(),
    };
    rows.push(lease);
    receipt(root, { kind: 'vm', event: 'requested', id, provider: req.provider, os: req.os, size, priority: lease.priority, group: lease.resourceGroup, estUsd, requester: req.requester }, now);
    return { ok: true, lease, estUsd };
  });
}

/** Requester done → the next tick deletes the group (any live state, including half-made and evicted ones). */
export function requestVmStop(root: string, idOrGroup: string, now: Date, why = 'requester'): VmLease | null {
  return mutate(root, (rows) => {
    const l = find(rows, idOrGroup);
    if (!l) return null;
    if (!l.stopRequestedAt) { l.stopRequestedAt = now.toISOString(); l.stopReason = why; }
    l.attempts = 0; // a repeated stop (after a person cleared a leftover) re-arms the walk down
    receipt(root, { kind: 'vm', event: 'stop-requested', id: l.id, why }, now);
    return { ...l };
  });
}

export interface ExtendVmLeaseOptions {
  /** Clamp --until to the lower of maxTtlMin and budget caps instead of refusing when over cap. */
  clamp?: boolean;
  /** Supplied reason for the extension request; recorded on the lease row and receipt. */
  reason?: string;
  /** Actor requesting the extension (e.g. 'guardian' or 'OP'). Guardian requests default to clamp=true and require a reason. */
  requester?: string;
}

export type VmExtendOptions = ExtendVmLeaseOptions;

export interface GuardianVmLeaseExtendRequest {
  id: string;
  until: string;
  reason: string;
  requester?: string;
  clamp?: boolean;
}

export type VmExtendOutcome =
  | { ok: true; lease: VmLease; clamped?: boolean; clampedBy?: 'budget' | 'max-ttl' }
  | { ok: false; code: string; message: string };

/** Share the tick's reconcile lock so cleanup cannot act on a stale expiration. */
export function extendVmLease(root: string, policy: VmPolicy, id: string, until: string, now: Date, opts: ExtendVmLeaseOptions = {}): VmExtendOutcome {
  const refuse = (code: string, message: string): VmExtendOutcome => ({ ok: false, code, message });
  const end = Date.parse(until);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(until) || !Number.isFinite(end)) {
    return refuse('invalid-until', '--until must be an ISO timestamp with a timezone');
  }
  const requester = opts.requester?.trim();
  if (opts.requester !== undefined && !requester) {
    return refuse('invalid-requester', 'extension requester must not be empty');
  }
  const isGuardian = requester !== undefined && /^(?:loop:)?guardian(?:[-:]|$)/i.test(requester);
  const clamp = Boolean(opts.clamp || isGuardian);
  const reason = opts.reason?.trim();
  if (opts.reason !== undefined && !reason) {
    return refuse('invalid-reason', 'extension reason must not be empty');
  }
  if (isGuardian && !reason) {
    return refuse('invalid-reason', 'guardian lease extension requires a non-empty reason');
  }

  return lockRun(root, policy.caps.reconcileLockStaleMin, () => withLeaseLock(root, 'vm-lease', () => {
    const rows = loadVmLeases(root);
    const lease = rows.find((row) => row.id === id || row.resourceGroup === id);
    if (!lease) return refuse('not-found', `No VM lease ${id}`);
    if (lease.state !== 'active') return refuse(lease.state, `VM lease ${id} is ${lease.state}`);
    if (lease.stopRequestedAt) return refuse('stop-requested', `VM lease ${id} has a pending stop request`);

    const previousExpiresAt = lease.expiresAt;
    const previousEnd = Date.parse(previousExpiresAt ?? '');
    const requested = Date.parse(lease.requestedAt);
    const billableFrom = Date.parse(lease.billingFrom ?? lease.startedAt ?? lease.requestedAt);
    const rate = lease.ratePerHourUsd;
    const budget = Math.min(policy.caps.budgetUsdPerLease, lease.budgetUsd);
    if (![previousEnd, requested, billableFrom, rate, budget].every(Number.isFinite) || rate < 0 || budget < 0) {
      return refuse('invalid-lease', `VM lease ${id} has missing or invalid timing or cost data`);
    }
    if (previousEnd <= now.getTime()) return refuse('expired', `VM lease ${id} expired at ${previousExpiresAt}`);
    if (end <= previousEnd) return refuse('not-forward', `--until must be later than ${previousExpiresAt}`);

    // Request sets expiry from requestedAt, while spend is estimated from billingFrom.
    const ttlEnd = requested + policy.caps.maxTtlMin * 60_000;
    const budgetEnd = rate === 0 ? Infinity : billableFrom + budget * 3_600_000 / rate;
    const maxEnd = Math.floor(Math.min(ttlEnd, budgetEnd));
    const limit: 'budget' | 'max-ttl' = budgetEnd < ttlEnd ? 'budget' : 'max-ttl';
    let targetEnd = end;
    let clamped = false;
    let clampedBy: 'budget' | 'max-ttl' | undefined;
    if (end > maxEnd) {
      if (!clamp) {
        return refuse(limit, `VM lease ${id} exceeds the ${limit} limit. Maximum allowed --until is ${new Date(maxEnd).toISOString()}`);
      }
      if (maxEnd <= previousEnd) {
        return refuse(limit, `VM lease ${id} is already at the ${limit} limit (${new Date(maxEnd).toISOString()})`);
      }
      targetEnd = maxEnd;
      clamped = true;
      clampedBy = limit;
    }

    const previousTtlMin = lease.ttlMin;
    const previousExtendReason = lease.extendReason;
    const previousExtensions = lease.extensions ? [...lease.extensions] : undefined;
    const nextExpiresAt = new Date(targetEnd).toISOString();
    lease.expiresAt = nextExpiresAt;
    lease.ttlMin = (targetEnd - requested) / 60_000;
    if (reason) lease.extendReason = reason;
    if (reason || requester || clamped) {
      const entry: VmLeaseExtension = {
        at: now.toISOString(),
        previousExpiresAt: previousExpiresAt!,
        expiresAt: nextExpiresAt,
        ...(reason ? { reason } : {}),
        ...(requester ? { requester } : {}),
        ...(clamped ? { clamped: true, clampedBy, requestedUntil: new Date(end).toISOString() } : {}),
      };
      lease.extensions = [...(lease.extensions ?? []), entry];
    }
    saveVmLeases(root, rows);
    try {
      receipt(root, {
        kind: 'vm',
        event: 'extended',
        id: lease.id,
        previousExpiresAt,
        expiresAt: lease.expiresAt,
        ...(reason ? { reason } : {}),
        ...(requester ? { requester } : {}),
        ...(clamped ? { clamped: true, clampedBy, requestedUntil: new Date(end).toISOString() } : {}),
      }, now);
    } catch (err) {
      lease.expiresAt = previousExpiresAt;
      lease.ttlMin = previousTtlMin;
      if (previousExtendReason === undefined) delete lease.extendReason;
      else lease.extendReason = previousExtendReason;
      if (previousExtensions === undefined) delete lease.extensions;
      else lease.extensions = previousExtensions;
      try { saveVmLeases(root, rows); } catch { /* preserve original receipt error */ }
      throw err;
    }
    return { ok: true, lease, ...(clamped ? { clamped: true, clampedBy } : {}) } as const;
  })) ?? refuse('busy', 'A VM reconcile is running. Retry the extension after it finishes');
}

/** Handle a guardian-originated VM lease extension request: requires a reason and clamps to TTL/budget caps by default. */
export function handleGuardianVmLeaseExtend(
  root: string,
  policy: VmPolicy,
  req: GuardianVmLeaseExtendRequest,
  now: Date,
): VmExtendOutcome {
  if (!req.reason || !req.reason.trim()) {
    return { ok: false, code: 'invalid-reason', message: 'guardian lease extension requires a non-empty reason' };
  }
  return extendVmLease(root, policy, req.id, req.until, now, {
    clamp: req.clamp ?? true,
    reason: req.reason,
    requester: req.requester?.trim() || 'guardian',
  });
}

/** retry/start: an evicted or failed row goes back to requested (a fresh attempt budget) · an active row is left alone. */
export function retryVm(root: string, idOrGroup: string, now: Date): VmLease | null {
  return mutate(root, (rows) => {
    const l = find(rows, idOrGroup);
    if (!l) return null;
    if (l.state === 'evicted' || l.state === 'failed' || (l.state === 'stopping' && l.attempts > 0)) {
      l.state = l.stopRequestedAt ? 'stopping' : 'requested'; l.attempts = 0; l.failReason = undefined; if (!l.stopRequestedAt) l.evictions = 0;
      receipt(root, { kind: 'vm', event: 'retry', id: l.id }, now);
    }
    return { ...l };
  });
}

/** WIN-LEASE-SSH-ALIAS: why `l` may not take the alias `host` (null = it may) — only an active, not-stopping row with a vm and an ip,
 *  and a host no other live lease holds. */
export function vmSshAliasRefusal(rows: readonly VmLease[], l: VmLease, host: string): string | null {
  if (l.state !== 'active' || l.stopRequestedAt || !l.resources.vm || !l.resources.ip)
    return `vm lease ${l.id} is ${l.stopRequestedAt ? 'stopping' : l.state}${l.resources.ip ? '' : ' without an ip'} — an alias needs an active VM with an ip`;
  const other = rows.find((r) => r.id !== l.id && isVmLive(r) && r.sshAlias?.host === host);
  return other ? `ssh alias ${host} is held by vm lease ${other.id}` : null;
}

export interface VmSshAliasWrite { host: string; user: string; identityFile: string }
/** WIN-LEASE-SSH-ALIAS: write (alias) or remove (null) the managed ssh alias of one vm lease — ownership check, file change and ledger save
 *  run inside ONE `vm-lease` lock (the tick's stop cleanup takes the same lock · order reconcile → vm-lease). A rename removes the old
 *  block first and records the new alias only when both file steps worked; any failure (file or ledger save) puts the file back as it
 *  was, so ledger and file always agree. The receipt is written only after the ledger save. */
export function applyVmSshAlias(root: string, idOrGroup: string, alias: VmSshAliasWrite | null, now: Date,
  opt: { expectHost?: string; saveRows?: (root: string, rows: readonly VmLease[]) => void } = {}): { lease: VmLease; removed: boolean } {
  return withLeaseLock(root, 'vm-lease', () => {
    const rows = loadVmLeases(root);
    const l = find(rows, idOrGroup);
    if (!l) throw new Error(`no live vm lease ${idOrGroup}`);
    const old = l.sshAlias;
    if (alias) { const why = vmSshAliasRefusal(rows, l, alias.host); if (why) throw new Error(why); }
    else {
      if (!old) throw new Error(`vm lease ${l.id} has no ssh alias on its row`);
      if (opt.expectHost && opt.expectHost !== old.host) throw new Error(`vm lease ${l.id} holds ssh alias ${old.host}, not ${opt.expectHost}`);
    }
    const path = leaseSshPath(root);
    const snap = snapshotLeaseSsh(path);
    let removed = false;
    try {
      if (old && (!alias || old.host !== alias.host)) removed = removeLeaseSshAlias(old.host, path);
      if (alias) { writeLeaseSshAlias({ host: alias.host, ip: l.resources.ip!, user: alias.user, identityFile: alias.identityFile }, path); l.sshAlias = { host: alias.host, user: alias.user }; }
      else delete l.sshAlias;
      (opt.saveRows ?? saveVmLeases)(root, rows);
    } catch (e) { restoreLeaseSsh(snap, path); throw e; }
    receipt(root, { kind: 'vm', event: alias ? 'ssh-alias' : 'ssh-alias-removed', id: l.id, host: alias?.host ?? old?.host ?? null }, now);
    return { lease: { ...l, resources: { ...l.resources } }, removed };
  });
}

export interface VmAdopt {
  provider?: string; subscription?: string; resourceGroup?: string; vm?: string; os?: string; size?: string; startedAt?: string; endsAt?: string; reason?: string; requester: string;
}
/** Report a hand-made machine. Every field the stop path needs is required — a missing one is refused by name (contract E1). */
export function adoptVm(root: string, policy: VmPolicy, a: VmAdopt, now: Date): VmLease {
  const need: Array<[keyof VmAdopt, string]> = [['provider', '--provider'], ['subscription', '--subscription'], ['resourceGroup', '--resource-group'], ['vm', '--vm'],
    ['os', '--os'], ['size', '--size'], ['startedAt', '--started-at'], ['endsAt', '--ends-at'], ['reason', '--reason']];
  for (const [k, flag] of need) if (!String(a[k] ?? '').trim()) throw new Error(`adopt refused: ${flag} is required (the stop path deletes by provider · subscription · resource group)`);
  const p = policy.providers[a.provider!];
  if (!p || p.adapter !== 'azure-cli') throw new Error(`adopt refused: provider ${a.provider} has no create/delete adapter in res-vm-providers.yaml`);
  const os = a.os as VmOs;
  if (!p.images[os]) throw new Error(`adopt refused: --os ${a.os} is not one of ${Object.keys(p.images).join(' · ')}`);
  const priced = p.sizes[a.size!];
  if (!priced) throw new Error(`adopt refused: --size ${a.size} is not priced in res-vm-providers.yaml`);
  const start = Date.parse(a.startedAt!); const end = Date.parse(a.endsAt!);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('adopt refused: --started-at must be before --ends-at (ISO)');
  return mutate(root, (rows) => {
    if (rows.some((r) => isVmLive(r) && r.resourceGroup === a.resourceGroup)) throw new Error(`adopt refused: ${a.resourceGroup} is already a live lease`);
    let id = `A${new Date(start).toISOString().replace(/[-:]/g, '').slice(2, 13).replace('T', '')}`;
    for (let k = 2; rows.some((r) => r.id === id); k++) id = `${id.slice(0, 11)}${String.fromCharCode(96 + k)}`; // 출처: id prefix length (A + 10 digits)
    const lease: VmLease = {
      id, kind: 'vm', provider: a.provider!, os, image: p.images[os]!, size: a.size!, priority: 'regular', evictionPolicy: null, subscription: a.subscription!,
      location: p.location, resourceGroup: a.resourceGroup!, adminUser: p.admin.user, adminSecret: '', adminSources: [], adminPorts: [],
      ttlMin: Math.round((end - start) / 60_000), budgetUsd: policy.caps.budgetUsdPerLease, ratePerHourUsd: priced[osFamily(os)].regular,
      reason: a.reason!, requester: a.requester, state: 'active', requestedAt: new Date(start).toISOString(), startedAt: new Date(start).toISOString(),
      expiresAt: new Date(end).toISOString(), billingFrom: new Date(start).toISOString(), resources: { vm: a.vm }, attempts: 0, evictions: 0, adopted: true,
    };
    rows.push(lease);
    receipt(root, { kind: 'vm', event: 'adopted', id, group: a.resourceGroup, vm: a.vm, requester: a.requester }, now);
    return lease;
  });
}

// ── the provider seam ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface VmTarget { lease: VmLease; shape: AzureShape; vmName: string; tags: Record<string, string> }
export type VmPower = 'running' | 'starting' | 'deallocated' | 'stopped' | 'absent' | 'other';
/** Every call is idempotent: ensure* returns what exists; deleteGroup is a no-op when the group is gone. */
export interface VmCloud {
  /** the subscription the seam acts in (az account show) — null = not logged in */
  subscription(): string | null;
  /** the requester's public egress IP (an admin source) — null = unknown (then only the policy sources) */
  egressIp(): string | null;
  ensureGroup(t: VmTarget): string;
  /** create the VM (or start it when it exists deallocated) — the password comes from the getter, never from the row */
  ensureVm(t: VmTarget, password: () => string): Required<Pick<VmResources, 'vm' | 'vmId'>> & Omit<VmResources, 'groupId' | 'rules'>;
  ensureAdminAccess(t: VmTarget, nsg: string): string[];
  power(t: VmTarget): VmPower;
  deleteGroup(t: VmTarget): void;
  /** what is still there for this lease (the group, any resource in it) — the «잔재 0» check */
  leftovers(t: VmTarget): string[];
}
export interface VmSecrets { set(id: string, value: string): void; get(id: string): string | undefined; delete(id: string): void }
export interface VmTickDeps {
  cloud: VmCloud; policy: VmPolicy; secrets: VmSecrets; now?: () => Date; log?: (line: string) => void;
  /** one card per leftover row (contract E2) — the door does not release a row it cannot prove empty */
  card?: (lease: VmLease, left: string[]) => void;
}
export interface VmTickRow { id: string; from: VmState; to: VmState; step?: string; error?: string }

export function generatePassword(length: number): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#%^*-_=+'];
  const all = sets.join('');
  const chars = sets.map((s) => s[randomInt(s.length)]!); // Azure complexity: one of each class
  while (chars.length < length) chars.push(all[randomInt(all.length)]!);
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j]!, chars[i]!]; }
  return chars.join('');
}

function lockRun<T>(root: string, staleMin: number, fn: () => T): T | null {
  mkdirSync(root, { recursive: true });
  const p = lockPath(root);
  try { mkdirSync(p); } catch {
    try { if (Date.now() - statSync(p).mtimeMs > staleMin * 60_000) { rmSync(p, { recursive: true, force: true }); mkdirSync(p); } else return null; } catch { return null; }
  }
  try { return fn(); } finally { rmSync(p, { recursive: true, force: true }); }
}

export function vmTarget(l: VmLease, policy: VmPolicy): VmTarget {
  const p = policy.providers[l.provider];
  if (!p || p.adapter !== 'azure-cli') throw new Error(`provider ${l.provider} has no create/delete adapter`);
  // the row's own placement wins (a policy edit never moves a live lease)
  return { lease: l, shape: { ...p, location: l.location, subscription: l.subscription }, vmName: l.resources.vm ?? vmName(l.id),
    tags: { owner: 'guardian-lease', lease: l.id, requester: l.requester, os: l.os, expires: l.expiresAt ?? `ttl-${l.ttlMin}m` } };
}

const hoursBetween = (from: string | undefined, to: Date) => (from ? Math.max(0, (to.getTime() - Date.parse(from)) / 3_600_000) : 0); // 출처: ms per hour

/** One pass: walk requested rows up, stop expired/stop-requested rows down, notice evictions. Returns what moved (null = another tick holds the door). */
export function tickVmLeases(root: string, deps: VmTickDeps): VmTickRow[] | null {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const max = deps.policy.caps.maxAttempts;
  return lockRun(root, deps.policy.caps.reconcileLockStaleMin, () => {
    const moved: VmTickRow[] = [];
    for (const snap of loadVmLeases(root)) {
      if (!isVmLive(snap)) continue;
      const from = snap.state;
      const l: VmLease = JSON.parse(JSON.stringify(snap));
      let aliasGone = false;
      const save = () => mutate(root, (rows) => {
        const i = rows.findIndex((r) => r.id === l.id); if (i < 0) return;
        if (rows[i]!.stopRequestedAt && !l.stopRequestedAt) { l.stopRequestedAt = rows[i]!.stopRequestedAt; l.stopReason = rows[i]!.stopReason; }
        // re-read under the lock: the alias belongs to `ssh-alias` (written or cleared while this tick ran) — never the tick's snapshot.
        // Only the stop path (aliasGone) clears it, after it removed the block itself.
        const disk = rows[i]!.sshAlias;
        if (aliasGone || !disk) delete l.sshAlias; else l.sshAlias = { ...disk };
        rows[i] = { ...l, resources: { ...l.resources } };
      });
      let t: VmTarget;
      try { t = vmTarget(l, deps.policy); } catch (e) { l.state = 'failed'; l.failReason = String((e as Error).message); save(); moved.push({ id: l.id, from, to: 'failed', error: l.failReason }); continue; }
      // expiry: the guardian tick is the auto-release (no person needed)
      if (!l.stopRequestedAt && l.expiresAt && Date.parse(l.expiresAt) <= now().getTime()) {
        l.stopRequestedAt = now().toISOString(); l.stopReason = 'expired'; l.attempts = 0; save();
        receipt(root, { kind: 'vm', event: 'expired', id: l.id, expiresAt: l.expiresAt }, now());
      }
      try {
        if (l.stopRequestedAt) {
          if (l.state === 'stopping' && l.attempts >= max) continue; // waits for a person (the card is out)
          l.state = 'stopping'; l.step = 'group'; save(); log(`${l.id} down group ${l.resourceGroup}`);
          deps.cloud.deleteGroup(t);
          l.step = 'verify'; save();
          const left = deps.cloud.leftovers(t);
          if (left.length) {
            l.attempts += 1; l.failReason = `left behind: ${left.join(', ')}`; save();
            if (!l.cardRaisedAt) { deps.card?.(l, left); l.cardRaisedAt = now().toISOString(); save(); }
            receipt(root, { kind: 'vm', event: 'leftover', id: l.id, group: l.resourceGroup, left }, now());
            moved.push({ id: l.id, from, to: 'stopping', step: 'verify', error: l.failReason });
            continue;
          }
          if (l.adminSecret) deps.secrets.delete(l.adminSecret);
          // the alias cleanup runs in the same `vm-lease` lock as `ssh-alias` (re-read → remove the block → save this row) — a failed removal
          // throws: nothing is saved and the row stays stopping with its alias for the next tick
          mutate(root, (rows) => {
            const row = rows.find((r) => r.id === l.id);
            if (row?.sshAlias) { removeLeaseSshAlias(row.sshAlias.host, leaseSshPath(root)); delete row.sshAlias; }
          });
          aliasGone = true; delete l.sshAlias;
          const end = now();
          l.hours = Math.round(hoursBetween(l.billingFrom ?? l.startedAt, end) * 100) / 100; // 출처: 0.01 h
          l.costUsd = Math.round(l.hours * l.ratePerHourUsd * 100) / 100; // 출처: cents
          l.state = 'stopped'; l.stoppedAt = end.toISOString(); l.step = undefined; l.failReason = undefined; l.attempts = 0; save();
          receipt(root, { kind: 'vm', event: 'stopped', id: l.id, group: l.resourceGroup, why: l.stopReason, hours: l.hours, costUsd: l.costUsd, remnants: 0 }, end);
          moved.push({ id: l.id, from, to: 'stopped' });
          continue;
        }
        if (l.state === 'active') {
          const pw = deps.cloud.power(t);
          const gone = pw === 'absent' || ((pw === 'deallocated' || pw === 'stopped') && l.priority === 'spot');
          if (!gone) continue;
          if (l.adopted) { // a hand-made VM is never re-made by the door: it is gone → close the row through the same group delete
            l.stopRequestedAt = now().toISOString(); l.stopReason = `vanished (${pw})`; save();
            receipt(root, { kind: 'vm', event: 'vanished', id: l.id, power: pw }, now());
            continue;
          }
          l.state = 'evicted'; l.evictions += 1; save();
          receipt(root, { kind: 'vm', event: 'evicted', id: l.id, power: pw, evictions: l.evictions }, now());
          if (l.evictions > max) { moved.push({ id: l.id, from, to: 'evicted', error: `evicted ${l.evictions}× — over caps.max_attempts (retry by hand or stop)` }); continue; }
          log(`${l.id} evicted (${pw}) → retry ${l.evictions}/${max}`);
        }
        if (l.state === 'failed' && l.attempts >= max) continue;
        if (l.state === 'evicted' && l.evictions > max) continue;
        // walk up
        // a stop written by another process while this walk runs is re-read before every provider call: nothing more is made,
        // the row turns to stopping and the next tick deletes the group
        const stopSeen = (): boolean => { save(); if (!l.stopRequestedAt) return false; l.state = 'stopping'; save(); moved.push({ id: l.id, from, to: 'stopping', step: l.step }); return true; };
        l.state = 'provisioning'; save();
        l.step = 'group'; if (stopSeen()) continue; l.resources.groupId = deps.cloud.ensureGroup(t); save();
        l.step = 'secret'; save();
        if (deps.secrets.get(l.adminSecret) === undefined) deps.secrets.set(l.adminSecret, generatePassword(t.shape.admin.passwordLength));
        // the clock starts when the VM is asked for: a row that fails after the VM exists still expires (and is deleted) on time
        l.step = 'vm'; if (stopSeen()) continue;
        l.billingFrom ??= now().toISOString(); l.expiresAt ??= new Date(Date.parse(l.billingFrom) + l.ttlMin * 60_000).toISOString(); save();
        const made = deps.cloud.ensureVm(t, () => { const v = deps.secrets.get(l.adminSecret); if (!v) throw new Error(`admin secret ${l.adminSecret} missing`); return v; });
        Object.assign(l.resources, made); save();
        l.step = 'access'; if (stopSeen()) continue;
        if (!l.resources.nsg) throw new Error('the VM has no NSG — admin access cannot be limited');
        l.resources.rules = deps.cloud.ensureAdminAccess(t, l.resources.nsg); save();
        l.state = 'active'; l.startedAt ??= now().toISOString(); l.expiresAt ??= new Date(Date.parse(l.startedAt) + l.ttlMin * 60_000).toISOString();
        l.step = undefined; l.failReason = undefined; l.attempts = 0; save();
        receipt(root, { kind: 'vm', event: 'active', id: l.id, group: l.resourceGroup, vm: l.resources.vm, ip: l.resources.ip ?? null, expiresAt: l.expiresAt }, now());
        moved.push({ id: l.id, from, to: 'active' });
      } catch (e) {
        l.attempts += 1; l.failReason = `${l.step}: ${String((e as Error)?.message ?? e).slice(0, 300)}`; // 출처: one ledger line
        if (!l.stopRequestedAt) l.state = 'failed';
        // Only a confirmed spot-quota rejection from VM create can select an explicit, cheaper spot size.
        // Never change the accounting of an already-created/evicted VM; Azure may have left partial resources.
        const fallback = t.shape.spot.quotaFallbackSizes?.[l.size];
        if (!l.stopRequestedAt && l.step === 'vm' && l.priority === 'spot' && !l.startedAt && !l.resources.vm &&
            l.attempts < max && (e as { spotQuota?: boolean })?.spotQuota && fallback) {
          let absent = false;
          try { absent = deps.cloud.power(t) === 'absent'; } catch { /* unknown is not absent */ }
          const rate = t.shape.sizes[fallback]?.[osFamily(l.os)]?.spot;
          if (absent && rate !== undefined && rate <= l.ratePerHourUsd && rate * l.ttlMin / 60 <= Math.min(l.budgetUsd, deps.policy.caps.budgetUsdPerLease)) {
            const previous = l.size;
            (l.quotaFallbacks ??= []).push({ from: previous, to: fallback, reason: l.failReason });
            l.size = fallback; l.ratePerHourUsd = rate;
            receipt(root, { kind: 'vm', event: 'quota-fallback', id: l.id, fromSize: previous, toSize: fallback, priority: 'spot', reason: l.failReason }, now());
          }
        }
        save();
        // out of attempts on a row that may bill (stop failing · or a VM made but never active) → one card, the row names the step
        if (l.attempts >= max && !l.cardRaisedAt && (l.stopRequestedAt || l.billingFrom)) { deps.card?.(l, [l.failReason]); l.cardRaisedAt = now().toISOString(); save(); }
        receipt(root, { kind: 'vm', event: 'failed', id: l.id, step: l.step, attempt: l.attempts, reason: l.failReason }, now());
        moved.push({ id: l.id, from, to: l.state, step: l.step, error: l.failReason });
      }
    }
    return moved;
  });
}

/** One line per vm lease for `eln res lease list`. */
export function vmLine(l: VmLease, now = new Date()): string {
  const r = l.resources;
  const res = [r.vm && `vm ${r.vm}`, r.ip && `ip ${r.ip}`, r.nsg && `nsg ${r.nsg}`, r.rules?.length && `admin ${l.adminPorts.join(',')} ← ${l.adminSources.length} src`].filter(Boolean).join(' · ');
  const cost = l.costUsd != null ? `$${l.costUsd.toFixed(2)} (${l.hours}h)` : `~$${(hoursBetween(l.billingFrom, now) * l.ratePerHourUsd).toFixed(2)}`;
  return `${l.id} vm ${l.provider}:${l.subscription.slice(0, 8)}…/${l.resourceGroup} ${l.state}${l.stopRequestedAt && l.state !== 'stopped' ? ` (stop: ${l.stopReason})` : ''}`
    + ` · ${l.os} ${l.size} ${l.priority} · ${res || '-'} · ${cost}/$${l.budgetUsd}${l.expiresAt ? ` · until ${l.expiresAt}` : ''}`
    + `${l.failReason ? ` · ${l.failReason}` : ''} · ${l.requester}: ${l.reason}`;
}

/** vm rows as lease-like spend rows (`eln res spend` · monthly cap). */
export function vmSpendRows(rows: readonly VmLease[]) {
  return rows.filter((l) => l.billingFrom ?? l.startedAt).map((l) => ({
    id: l.id, host: `vm:${l.resourceGroup}`, ttlMin: l.ttlMin, budgetUsd: l.budgetUsd, reason: l.reason, requester: l.requester,
    state: (l.state === 'stopped' ? 'stopped' : 'active') as 'stopped' | 'active', requestedAt: l.requestedAt, startedAt: l.billingFrom ?? l.startedAt,
    stoppedAt: l.stoppedAt, ratePerHourUsd: l.ratePerHourUsd,
  }));
}
