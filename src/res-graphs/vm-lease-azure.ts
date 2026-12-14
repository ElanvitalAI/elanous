/**
 * LEASE-PROVIDER-ADAPTER-AZURE — the Azure side of the vm-lease seam (src/res-graphs/vm-lease.ts · VmCloud).
 * Every call is `az …` with an argv array (no shell), JSON out, a timeout, and «show first» so it is idempotent. Credentials are the
 * host's `az login` session. The admin password travels as `--admin-password @<0600 temp file>` (az reads @file values) — never argv,
 * never a log line; the temp file is removed in the same call.
 * Safety: the group is deleted only when it carries owner=guardian-lease and this lease id (or the row was adopted by name).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VmCloud, VmPower, VmTarget } from './vm-lease.js';
import { osFamily } from './vm-lease.js';

export interface AzResult { status: number | null; stdout: string; stderr: string }
export type AzRunner = (args: readonly string[], opts?: { timeoutMs?: number }) => AzResult;

export const azRunner: AzRunner = (args, opts = {}) => {
  // 출처: vm create / group delete measured 2–6 min on koreacentral (12-10) → 15 min bound
  const r = spawnSync('az', [...args], { encoding: 'utf8', timeout: opts.timeoutMs ?? 900_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr || r.error?.message || '') };
};
export const egressIpRunner = (): string | null => {
  const r = spawnSync('curl', ['-fsS', '--max-time', '5', 'https://api.ipify.org'], { encoding: 'utf8', timeout: 8_000 }); // 출처: one small GET
  const ip = String(r.stdout ?? '').trim();
  return r.status === 0 && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : null;
};

const NOT_FOUND = /ResourceGroupNotFound|ResourceNotFound|NotFound|could not be found|was not found|does not exist/i;
export const OWNER_TAG = 'guardian-lease';

export function azureVmCloud(run: AzRunner = azRunner, egress: () => string | null = egressIpRunner): VmCloud {
  const S = (t: VmTarget) => ['--subscription', t.shape.subscription];
  // Azure CLI may append a Python «content already consumed» traceback after the actual provider error.
  // Prefer quota diagnostics (including the numerical limits), not the traceback's last two lines.
  const err = (args: readonly string[], r: AzResult) => {
    // Azure CLI can emit the ARM response on stdout and its consumed-content traceback on stderr.
    // Inspect both streams: preferring the non-empty stderr loses the actual quota cause.
    const text = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const quota = lines.findIndex((line) => /QuotaExceeded/i.test(line));
    const detail = quota >= 0
      ? [lines[quota]!.slice(0, 100), ...(lines.slice(quota).join(' ').match(/\b(?:current\s+limit|current\s+usage|additional\s+required|limit|usage|used|required|requested)\s*[:=]\s*\d+(?:\.\d+)?/gi) ?? [])].join(' ')
      : lines.slice(-2).join(' ');
    const error = new Error(`az ${args.slice(0, 3).join(' ')}: ${detail.slice(0, 240)}`) as Error & { spotQuota?: boolean };
    error.spotQuota = args[0] === 'vm' && args[1] === 'create' && args.includes('Spot') && /QuotaExceeded/i.test(text) && /(?:\bspot\b|\blowPriorityCores\b)/i.test(text);
    return error;
  };
  const call = (args: string[], timeoutMs?: number): string => { const r = run([...args, '--only-show-errors'], { timeoutMs }); if (r.status !== 0) throw err(args, r); return r.stdout; };
  /** show → parsed JSON, or null when absent (any other error throws) */
  const show = (args: string[]): any => {
    const r = run([...args, '-o', 'json', '--only-show-errors']);
    if (r.status === 0) { try { return JSON.parse(r.stdout || 'null'); } catch { throw new Error(`az ${args.slice(0, 3).join(' ')}: unreadable JSON — not «absent»`); } }
    if (NOT_FOUND.test(r.stderr)) return null;
    throw err(args, r);
  };
  const tagArgs = (t: VmTarget) => Object.entries(t.tags).map(([k, v]) => `${k}=${v}`);
  const names = (t: VmTarget) => ({ nsg: `${t.vmName}-nsg`, ip: `${t.vmName}-ip`, vnet: `${t.vmName}-vnet`, rule: 'eln-admin' });
  const ours = (g: any, t: VmTarget) => g?.tags?.owner === OWNER_TAG && g?.tags?.lease === t.lease.id;

  return {
    subscription() {
      const r = run(['account', 'show', '--query', 'id', '-o', 'tsv', '--only-show-errors']);
      const id = r.status === 0 ? r.stdout.trim() : '';
      return id || null;
    },
    egressIp: egress,
    ensureGroup(t) {
      let g = show(['group', 'show', '-n', t.lease.resourceGroup, ...S(t)]);
      if (!g) {
        call(['group', 'create', '-n', t.lease.resourceGroup, '-l', t.shape.location, ...S(t), '--tags', ...tagArgs(t), '-o', 'none']);
        g = show(['group', 'show', '-n', t.lease.resourceGroup, ...S(t)]);
      }
      if (!ours(g, t)) throw new Error(`resource group ${t.lease.resourceGroup} exists but is not this lease's (tags owner/lease) — left untouched`);
      return String(g.id);
    },
    ensureVm(t, password) {
      const n = names(t);
      const read = () => show(['vm', 'show', '-g', t.lease.resourceGroup, '-n', t.vmName, '-d', ...S(t)]);
      let vm = read();
      if (vm) {
        if (vm.tags?.lease !== t.lease.id) throw new Error(`vm ${t.vmName} exists but is not this lease's — left untouched`);
        if (t.lease.quotaFallbacks?.length && (vm.hardwareProfile?.vmSize !== t.lease.size || String(vm.priority ?? 'Regular').toLowerCase() !== t.lease.priority)) throw new Error(`existing vm ${t.vmName} does not match quota fallback size/priority — left untouched`);
        if (/deallocated|stopped/i.test(String(vm.powerState ?? ''))) { call(['vm', 'start', '-g', t.lease.resourceGroup, '-n', t.vmName, ...S(t)]); vm = read(); }
      } else {
        const dir = mkdtempSync(join(tmpdir(), 'vm-lease-'));
        try {
          // `@<path>` is read by az itself: azure-cli core `_pre_command_table_create` → `_expand_file_prefixed_files(args)`
          // replaces every argv value that starts with @ by the file's content before any command parses it (azure-cli 2.92
          // azure/cli/core/commands/__init__.py · measured 12-10: `az group show -n @<file>` resolves the name in the file).
          // So the password reaches az without ever being in argv / ps.
          const pw = join(dir, 'pw'); writeFileSync(pw, password(), { mode: 0o600 });
          const spot = t.lease.priority === 'spot' ? ['--priority', 'Spot', '--eviction-policy', t.lease.evictionPolicy ?? 'Delete', '--max-price', String(t.shape.spot.maxPrice)] : [];
          const license = t.shape.licenses[t.lease.os] ? ['--license-type', t.shape.licenses[t.lease.os]!] : [];
          call(['vm', 'create', '-g', t.lease.resourceGroup, '-n', t.vmName, '-l', t.shape.location, ...S(t), '--image', t.lease.image, '--size', t.lease.size,
            '--admin-username', t.lease.adminUser, '--admin-password', `@${pw}`, '--authentication-type', 'password', ...spot, ...license,
            '--security-type', t.shape.securityType, '--os-disk-size-gb', String(t.shape.osDiskGb), '--os-disk-delete-option', 'Delete', '--nic-delete-option', 'Delete',
            '--nsg', n.nsg, '--nsg-rule', 'NONE', '--public-ip-address', n.ip, '--public-ip-sku', 'Standard', '--vnet-name', n.vnet, '--subnet', 'default',
            '--tags', ...tagArgs(t), '-o', 'none']);
        } finally { rmSync(dir, { recursive: true, force: true }); }
        vm = read();
      }
      if (!vm) throw new Error(`vm ${t.vmName} not found after create`);
      const nicId = String(vm.networkProfile?.networkInterfaces?.[0]?.id ?? '');
      return { vm: t.vmName, vmId: String(vm.id), nic: nicId.split('/').pop() || undefined, publicIp: n.ip, ip: vm.publicIps || undefined,
        nsg: n.nsg, disk: vm.storageProfile?.osDisk?.name ?? undefined, vnet: n.vnet };
    },
    ensureAdminAccess(t, nsg) {
      const ports = t.shape.adminPorts[osFamily(t.lease.os)];
      if (!t.lease.adminSources.length) throw new Error('no admin sources — the admin port would be closed to everyone (policy admin_sources)');
      // create is a PUT: it creates or replaces the rule with exactly these sources and ports
      call(['network', 'nsg', 'rule', 'create', '-g', t.lease.resourceGroup, '--nsg-name', nsg, '-n', 'eln-admin', ...S(t), '--priority', '1000',
        '--direction', 'Inbound', '--access', 'Allow', '--protocol', 'Tcp', '--source-address-prefixes', ...t.lease.adminSources,
        '--destination-port-ranges', ...ports.map(String), '-o', 'none']);
      const rules = (show(['network', 'nsg', 'rule', 'list', '-g', t.lease.resourceGroup, '--nsg-name', nsg, ...S(t)]) ?? []) as Array<{ name: string; access: string; direction: string; sourceAddressPrefix?: string; sourceAddressPrefixes?: string[] }>;
      // a world-open inbound allow in our NSG is refused (someone widened it) — the door never leaves one
      const open = rules.filter((r) => r.access === 'Allow' && r.direction === 'Inbound' && ['*', '0.0.0.0/0', 'Internet', 'Any'].some((w) => r.sourceAddressPrefix === w || (r.sourceAddressPrefixes ?? []).includes(w)));
      if (open.length) throw new Error(`NSG ${nsg} has world-open inbound rules (${open.map((r) => r.name).join(', ')})`);
      return rules.map((r) => r.name);
    },
    power(t): VmPower {
      if (!show(['group', 'show', '-n', t.lease.resourceGroup, ...S(t)])) return 'absent';
      const vm = show(['vm', 'show', '-g', t.lease.resourceGroup, '-n', t.vmName, '-d', ...S(t)]);
      if (!vm) return 'absent';
      const ps = String(vm.powerState ?? '').toLowerCase();
      return ps.includes('running') ? 'running' : ps.includes('starting') ? 'starting' : ps.includes('deallocat') ? 'deallocated' : ps.includes('stopped') ? 'stopped' : 'other';
    },
    deleteGroup(t) {
      const g = show(['group', 'show', '-n', t.lease.resourceGroup, ...S(t)]);
      if (!g) return;
      if (!ours(g, t) && !t.lease.adopted) throw new Error(`resource group ${t.lease.resourceGroup} is not tagged as this lease — not deleted`);
      call(['group', 'delete', '-n', t.lease.resourceGroup, ...S(t), '--yes']);
    },
    leftovers(t) {
      const exists = call(['group', 'exists', '-n', t.lease.resourceGroup, ...S(t)]).trim() === 'true';
      if (!exists) return [];
      const res = (show(['resource', 'list', '-g', t.lease.resourceGroup, ...S(t)]) ?? []) as Array<{ name: string; type: string }>;
      return res.length ? res.map((r) => `${r.type.split('/').pop()} ${r.name}`) : [`group ${t.lease.resourceGroup} (empty)`];
    },
  };
}
