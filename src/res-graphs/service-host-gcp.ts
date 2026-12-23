/**
 * GUARDIAN-SERVICE-HOST — the GCP side of the service-host cloud seam (src/res-graphs/service-host.ts · ServiceCloud).
 * Every call is `gcloud …` with an argv array (no shell), JSON out, a timeout, and «describe first» so it is idempotent.
 * The only value that is ever sent is the tailnet join key, and it travels on stdin of the IAP ssh — never argv, metadata or logs.
 */
import { isStatusJson, spawnTailnetStatus } from '../kit/tailnet-status.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { fakeServiceCloudFromEnv } from './service-host-fake.js';
import { loadServicePolicy, type ReconcileDeps, startupScript, type ServiceCloud, type ServiceTarget } from './service-host.js';

export interface GcloudResult { status: number | null; stdout: string; stderr: string }
export type GcloudRunner = (args: readonly string[], opts?: { input?: string; timeoutMs?: number }) => GcloudResult;

export const gcloudRunner: GcloudRunner = (args, opts = {}) => {
  const r = spawnSync('gcloud', [...args], { encoding: 'utf8', input: opts.input, timeout: opts.timeoutMs ?? 180_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? r.error?.message ?? '') };
};

const NOT_FOUND = /not ?found|was not found|NOT_FOUND|does not exist|notFound/i;
/** a project/API-level miss is not «the resource is absent» — verify must not read it as 잔재 0 */
const SCOPE_MISSING = /project ['"]?[\w-]+['"]? (was )?not found|API has not been used|SERVICE_DISABLED|PERMISSION_DENIED|does not have permission/i;
const ALREADY = /already exists|alreadyExists|ALREADY_EXISTS/i;
const SECRET_ROLE = 'roles/secretmanager.secretAccessor';
/** live 12-10: `eln secret ssot pull` reads the SSOT labels (validity) — that is secrets.get, which secretAccessor lacks */
const SECRET_ROLES = [SECRET_ROLE, 'roles/secretmanager.viewer'];
const OWNER_LABEL = 'guardian-service';

export const tailscaleRunner: GcloudRunner = (args, opts = {}) => {
  const r = isStatusJson(args)
    ? spawnTailnetStatus({ timeout: opts.timeoutMs ?? 20_000 })
    : spawnSync('tailscale', [...args], { encoding: 'utf8', timeout: opts.timeoutMs ?? 20_000 }); // 출처: local tailscale status ≤ 20 s
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? r.error?.message ?? '') };
};

export function gcpServiceCloud(run: GcloudRunner = gcloudRunner, tailnet: GcloudRunner = tailscaleRunner): ServiceCloud {
  const call = (args: string[], opts?: { input?: string; timeoutMs?: number }) => {
    const r = run([...args, '--quiet'], opts);
    if (r.status !== 0) throw new Error(`gcloud ${args.slice(0, 3).join(' ')}: ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ').slice(0, 240)}`);
    return r.stdout;
  };
  /** describe → parsed JSON, or null when the resource is absent (any other error throws) */
  const describe = (args: string[]): any => {
    const r = run([...args, '--format=json', '--quiet']);
    if (r.status === 0) {
      try { return JSON.parse(r.stdout || 'null'); } catch { throw new Error(`gcloud ${args.slice(0, 3).join(' ')}: unreadable JSON — not «absent»`); }
    }
    if (NOT_FOUND.test(r.stderr) && !SCOPE_MISSING.test(r.stderr)) return null;
    throw new Error(`gcloud ${args.slice(0, 3).join(' ')}: ${r.stderr.trim().split('\n').slice(-1)[0]?.slice(0, 240) ?? r.status}`);
  };
  const create = (args: string[]) => {
    const r = run([...args, '--quiet']);
    if (r.status !== 0 && !ALREADY.test(r.stderr)) throw new Error(`gcloud ${args.slice(0, 3).join(' ')}: ${r.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 240)}`);
  };
  const remove = (args: string[]) => {
    const r = run([...args, '--quiet']);
    if (r.status !== 0 && !(NOT_FOUND.test(r.stderr) && !SCOPE_MISSING.test(r.stderr))) throw new Error(`gcloud ${args.slice(0, 3).join(' ')}: ${r.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 240)}`);
  };
  const P = (t: ServiceTarget) => ['--project', t.shape.project];
  const binding = (t: ServiceTarget, email: string, secret: string, verb: 'add' | 'remove', role: string) =>
    [`secrets`, `${verb}-iam-policy-binding`, secret, '--project', t.shape.secretsProject, '--member', `serviceAccount:${email}`, '--role', role];
  const ssh = (t: ServiceTarget, command: string, input?: string) =>
    call(['compute', 'ssh', t.names.instance, '--zone', t.shape.zone, ...P(t), '--tunnel-through-iap', '--command', command], { input, timeoutMs: 240_000 });

  return {
    preflight(t) {
      // the org policy that gates a VM's external IP: an allow-list must name this instance (12-10 live: violated at create)
      const pol = describe(['resource-manager', 'org-policies', 'describe', 'compute.vmExternalIpAccess', ...P(t), '--effective']);
      const lp = pol?.listPolicy as { allValues?: string; allowedValues?: string[]; deniedValues?: string[] } | undefined;
      const me = `projects/${t.shape.project}/zones/${t.shape.zone}/instances/${t.names.instance}`;
      if (!lp || lp.allValues === 'ALLOW') return [];
      // an allow-list (when present) must name us; a deny-list must not; neither = no constraint on this instance
      if (lp.allValues === 'DENY' || (lp.deniedValues ?? []).includes(me) || (Array.isArray(lp.allowedValues) && !lp.allowedValues.includes(me))) {
        return [`org policy compute.vmExternalIpAccess does not allow ${me} — add it to the allow-list first`];
      }
      return [];
    },
    ensureIdentity(t) {
      if (!describe(['iam', 'service-accounts', 'describe', t.names.saEmail, ...P(t)])) {
        create(['iam', 'service-accounts', 'create', t.names.saId, ...P(t), '--display-name', `elanous service ${t.lease.name} (guardian)`]);
      }
      return t.names.saEmail;
    },
    grantSecret(t, email, secret) { for (const role of SECRET_ROLES) call(binding(t, email, secret, 'add', role)); },
    revokeSecret(t, email, secret) { for (const role of SECRET_ROLES) remove(binding(t, email, secret, 'remove', role)); },
    ensureAddress(t) {
      let a = describe(['compute', 'addresses', 'describe', t.names.address, '--region', t.shape.region, ...P(t)]);
      if (!a) {
        create(['compute', 'addresses', 'create', t.names.address, '--region', t.shape.region, ...P(t), '--description', `owner=${OWNER_LABEL} lease=${t.lease.id}`]);
        a = describe(['compute', 'addresses', 'describe', t.names.address, '--region', t.shape.region, ...P(t)]);
      }
      // a same-named static IP is only ours with our mark — stop would otherwise delete someone else's address
      if (a && (String(a.description ?? '') !== `owner=${OWNER_LABEL} lease=${t.lease.id}` || (a.addressType && a.addressType !== 'EXTERNAL'))) {
        throw new Error(`address ${t.names.address} exists but is not this service's (${String(a.description ?? '-')}) — left untouched`);
      }
      if (!a?.address) throw new Error(`address ${t.names.address} has no IP`);
      return { name: t.names.address, ip: String(a.address) };
    },
    ensureFirewalls(t) {
      const want: Array<[string, string, string]> = [
        [t.names.fwWeb, t.shape.publicTcpPorts.map((p) => `tcp:${p}`).join(','), '0.0.0.0/0'],
        [t.names.fwIap, 'tcp:22', t.shape.iapSourceRange],
      ];
      const check = (name: string, allow: string, src: string, have: any) => {
          if (!have) throw new Error(`firewall ${name} not found after create`);
          // the same name only counts when it opens exactly what we need, from where we need, to our tag
          const got = ((have.allowed ?? []) as Array<{ IPProtocol: string; ports?: string[] }>).flatMap((a) => (a.ports ?? []).map((p) => `${a.IPProtocol}:${p}`)).sort().join(',');
          const why = [String(have.network ?? '').split('/').pop() !== t.shape.network && 'network', have.direction !== 'INGRESS' && 'direction',
            got !== allow.split(',').sort().join(',') && `allow ${got || '-'}`, (have.sourceRanges ?? []).join(',') !== src && 'source ranges',
            (have.targetTags ?? []).join(',') !== t.names.tag && 'target tags', have.disabled === true && 'disabled'].filter(Boolean);
          if (why.length) throw new Error(`firewall ${name} exists but differs (${why.join(', ')}) — left untouched`);
      };
      for (const [name, allow, src] of want) {
        const have = describe(['compute', 'firewall-rules', 'describe', name, ...P(t)]);
        if (!have) {
          create(['compute', 'firewall-rules', 'create', name, ...P(t), '--network', t.shape.network, '--direction', 'INGRESS', '--allow', allow,
            '--source-ranges', src, '--target-tags', t.names.tag, '--description', `owner=${OWNER_LABEL} lease=${t.lease.id}`]);
        }
        // read back after a create too: «already exists» from a racing creator must still be exactly ours
        check(name, allow, src, have ?? describe(['compute', 'firewall-rules', 'describe', name, ...P(t)]));
      }
      return want.map((w) => w[0]);
    },
    ensureInstance(t, email, ip) {
      const read = () => describe(['compute', 'instances', 'describe', t.names.instance, '--zone', t.shape.zone, ...P(t)]);
      const check = (have: any) => {
        if (!have) throw new Error(`instance ${t.names.instance} not found after create`);
        // the same name is only «ours» when it carries our marks, our address, our identity, our shape and our tag
        const labels = (have.labels ?? {}) as Record<string, string>;
        const natIp = have.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP;
        const sa = have.serviceAccounts?.[0]?.email;
        const why = [labels.owner !== OWNER_LABEL && 'owner label', labels['elanous-service'] !== t.lease.name && 'service label',
          natIp !== ip && `address ${natIp ?? '-'} ≠ ${ip}`, sa !== email && 'service account',
          String(have.machineType ?? '').split('/').pop() !== t.shape.machineType && 'machine type',
          !((have.tags?.items ?? []) as string[]).includes(t.names.tag) && 'network tag'].filter(Boolean);
        if (why.length) throw new Error(`instance ${t.names.instance} exists but is not this service's (${why.join(', ')}) — left untouched`);
      };
      const have = read();
      if (have) {
        check(have);
        if (have.status === 'TERMINATED') call(['compute', 'instances', 'start', t.names.instance, '--zone', t.shape.zone, ...P(t)]);
        return t.names.instance;
      }
      const dir = mkdtempSync(join(tmpdir(), 'svc-boot-'));
      try {
        const boot = join(dir, 'startup.sh'); writeFileSync(boot, startupScript(), { mode: 0o600 });
        create(['compute', 'instances', 'create', t.names.instance, '--zone', t.shape.zone, ...P(t), '--machine-type', t.shape.machineType,
          '--image-family', t.shape.imageFamily, '--image-project', t.shape.imageProject, '--boot-disk-size', `${t.shape.diskGb}GB`, '--boot-disk-type', t.shape.diskType,
          '--address', ip, '--tags', t.names.tag, '--service-account', email, '--scopes', 'cloud-platform', '--shielded-secure-boot',
          '--labels', `owner=${OWNER_LABEL},elanous-service=${t.lease.name},lease=${t.lease.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 63)}`,
          '--metadata', 'enable-oslogin=TRUE', '--metadata-from-file', `startup-script=${boot}`]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
      check(read()); // «already exists» from a racing creator must still be ours
      return t.names.instance;
    },
    findDnsZone(t, fqdn) {
      const out = describe(['dns', 'managed-zones', 'list', '--project', t.shape.dnsProject]) as Array<{ name: string; dnsName: string; visibility?: string }> | null;
      const host = `${fqdn}.`;
      const fit = (out ?? []).filter((z) => z.visibility !== 'private' && (host === z.dnsName || host.endsWith(`.${z.dnsName}`)));
      fit.sort((a, b) => b.dnsName.length - a.dnsName.length);
      return fit[0]?.name ?? null;
    },
    ensureDns(t, zone, fqdn, ip) {
      const base = ['dns', 'record-sets'];
      const at = [`${fqdn}.`, '--zone', zone, '--type', 'A', '--project', t.shape.dnsProject];
      const have = describe([...base, 'describe', ...at]);
      if (have && Array.isArray(have.rrdatas) && have.rrdatas.length === 1 && have.rrdatas[0] === ip) return; // ours already
      if (have) throw new Error(`${fqdn} already points elsewhere (${(have.rrdatas ?? []).join(',')}) — not ours, left untouched`);
      create([...base, 'create', ...at, '--ttl', String(t.shape.dnsTtlSec), '--rrdatas', ip]);
      const back = describe([...base, 'describe', ...at]); // a racing creator's «already exists» must still point at us
      if (!(back && Array.isArray(back.rrdatas) && back.rrdatas.length === 1 && back.rrdatas[0] === ip)) {
        throw new Error(`${fqdn} does not point at ${ip} after create (${(back?.rrdatas ?? []).join(',') || 'absent'}) — not ours`);
      }
    },
    joinTailnet(t, authkey) {
      // wait for the boot script's tailscale, then join once with the key on stdin
      let ok = false;
      for (let i = 0; i < 12 && !ok; i++) {
        try { ssh(t, 'command -v tailscale >/dev/null && echo ready'); ok = true; } catch { spawnSync('sleep', ['15']); }
      }
      if (!ok) throw new Error('tailscale not installed on the host after 3 min');
      ssh(t, `sudo tailscale up --auth-key=file:/dev/stdin --hostname=${t.names.base} --ssh`, `${authkey}\n`);
      return t.names.base;
    },
    leaveTailnet(t) {
      // the VM can be gone already (deleted outside the door): nothing to log out from — the final check reads the peers
      const vm = describe(['compute', 'instances', 'describe', t.names.instance, '--zone', t.shape.zone, ...P(t)]);
      if (!vm || vm.status !== 'RUNNING') return; // not reachable: the final check's Online-peer read decides
      // logged out already (a crash right after the join, or a second try) counts as done: status then fails NeedsLogin
      ssh(t, 'sudo tailscale logout || ! sudo tailscale status >/dev/null 2>&1');
    },
    deleteDns(t, zone, fqdn, ip) {
      const have = describe(['dns', 'record-sets', 'describe', `${fqdn}.`, '--zone', zone, '--type', 'A', '--project', t.shape.dnsProject]);
      if (!have || !(Array.isArray(have.rrdatas) && have.rrdatas.length === 1 && have.rrdatas[0] === ip)) return; // gone, or no longer ours
      remove(['dns', 'record-sets', 'delete', `${fqdn}.`, '--zone', zone, '--type', 'A', '--project', t.shape.dnsProject]);
    },
    deleteInstance(t) { remove(['compute', 'instances', 'delete', t.names.instance, '--zone', t.shape.zone, ...P(t), '--delete-disks', 'all']); },
    deleteFirewalls(t) { for (const n of [t.names.fwWeb, t.names.fwIap]) remove(['compute', 'firewall-rules', 'delete', n, ...P(t)]); },
    deleteAddress(t) {
      // only an address with our mark is ours to delete — a refused foreign IP of the same name is left as it is
      const a = describe(['compute', 'addresses', 'describe', t.names.address, '--region', t.shape.region, ...P(t)]);
      if (!a || String(a.description ?? '') !== `owner=${OWNER_LABEL} lease=${t.lease.id}`) return;
      remove(['compute', 'addresses', 'delete', t.names.address, '--region', t.shape.region, ...P(t)]);
    },
    deleteIdentity(t) { remove(['iam', 'service-accounts', 'delete', t.names.saEmail, ...P(t)]); },
    leftovers(t, dns, secrets) {
      const left: string[] = [];
      if (describe(['compute', 'instances', 'describe', t.names.instance, '--zone', t.shape.zone, ...P(t)])) left.push(`instance ${t.names.instance}`);
      const labelled = describe(['compute', 'instances', 'list', ...P(t), `--filter=labels.elanous-service=${t.lease.name}`]) as unknown[] | null;
      if ((labelled ?? []).length) left.push(`${(labelled ?? []).length} labelled instance(s)`);
      if (describe(['compute', 'disks', 'describe', t.names.instance, '--zone', t.shape.zone, ...P(t)])) left.push(`disk ${t.names.instance}`);
      const addr = describe(['compute', 'addresses', 'describe', t.names.address, '--region', t.shape.region, ...P(t)]);
      if (addr && String(addr.description ?? '') === `owner=${OWNER_LABEL} lease=${t.lease.id}`) left.push(`address ${t.names.address}`); // same rule as deleteAddress
      for (const n of [t.names.fwWeb, t.names.fwIap]) if (describe(['compute', 'firewall-rules', 'describe', n, ...P(t)])) left.push(`firewall ${n}`);
      if (describe(['iam', 'service-accounts', 'describe', t.names.saEmail, ...P(t)])) left.push(`service account ${t.names.saId}`);
      if (dns) {
        const rec = describe(['dns', 'record-sets', 'describe', `${dns.fqdn}.`, '--zone', dns.zone, '--type', 'A', '--project', t.shape.dnsProject]);
        if (rec && Array.isArray(rec.rrdatas) && rec.rrdatas.length === 1 && rec.rrdatas[0] === dns.ip) left.push(`dns ${dns.fqdn}`); // same rule as deleteDns
      }
      // the tailnet node: HQ's own tailscale sees every peer — a node still named like this host is a leftover
      const ts = t.shape.tailnetAuthkeySecret ? tailnet(['status', '--json']) : null;
      if (!ts) { /* no tailnet in this policy — nothing to look for */ } else if (ts.status === 0) {
        try {
          // an online node with this host name is a live leftover (an offline record of a deleted VM costs nothing and expires)
          const peers = Object.values((JSON.parse(ts.stdout) as { Peer?: Record<string, { HostName?: string; Online?: boolean }> }).Peer ?? {});
          if (peers.some((p) => p.HostName === t.names.base && p.Online)) left.push(`tailnet ${t.names.base}`);
          // an OFFLINE node of this name (its VM was deleted outside the door) is not counted: it bills nothing and the
          // join key should be ephemeral (res-service-hosts.yaml tailnet) so the tailnet drops it by itself
        } catch { left.push('tailnet status unreadable'); }
      } else left.push('tailnet status unavailable');
      for (const s of secrets) {
        const pol = describe(['secrets', 'get-iam-policy', s.secret, '--project', t.shape.secretsProject]) as { bindings?: Array<{ role: string; members?: string[] }> } | null;
        if ((pol?.bindings ?? []).some((b) => SECRET_ROLES.includes(b.role) && (b.members ?? []).some((m) => m.endsWith(s.email)))) left.push(`secret binding ${s.secret}`);
      }
      return left;
    },
  };
}

/** CLI and lease graph share the same cloud, ledger and secret selection. */
export function serviceReconcileDeps(stateRoot?: string): ReconcileDeps {
  const policy = loadServicePolicy();
  const fake = process.env.ELANOUS_SERVICE_CLOUD_FAKE;
  return { policy, stateRoot, ledgerPath: resourceLedgerPath(stateRoot),
    cloud: fake ? fakeServiceCloudFromEnv(fake) : gcpServiceCloud(),
    tailnetKey: () => {
      const id = policy.gcp.tailnetAuthkeySecret;
      if (!id) return null;
      if (fake) return 'fake-tailnet-key-not-real';
      const { getSecret } = require('../nexus/config/secrets/index.js') as typeof import('../nexus/config/secrets/index.js');
      return getSecret(id) ?? null;
    } };
}
