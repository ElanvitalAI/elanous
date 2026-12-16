// kit/res-organs live ports — the policy file, the live cloud lists (one bounded call per provider · credentials from eln secret,
// never printed) and the live hand panes. Every reader fails open into «unknown» (null) — unknown is never «absent».
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { CloudState, StartFailureRule } from './index.js';
import { findCloudHost, type CloudHostSnapshot } from '../../fleet/cloud-host-inventory.js';
import { gcpAuthArgs, gcpAutomationAuth } from '../../fleet/gcp-keyless-auth.js';

export const VM_ORGANS_POLICY = resolve(import.meta.dir, '../../../graphs/policies/vm-organs.yaml');
export interface VmOrgansFile { readonly startFailure: readonly StartFailureRule[]; readonly cloudEnv: Readonly<Record<string, readonly string[]>> }

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()) : []);
/** Parse the policy (pure) · rules without a reason or words are dropped. */
export function parseVmOrgans(text: string): VmOrgansFile {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  const startFailure = (Array.isArray(y.start_failure) ? y.start_failure : []).flatMap((r): StartFailureRule[] => {
    const o = (r ?? {}) as Record<string, unknown>; const reason = typeof o.reason === 'string' ? o.reason.trim() : ''; const any = strs(o.any);
    return reason && any.length ? [{ reason, any }] : [];
  });
  const cl = (y.cloud_list ?? {}) as Record<string, unknown>;
  const cloudEnv: Record<string, string[]> = {};
  for (const [prov, v] of Object.entries(cl)) cloudEnv[prov] = strs(((v ?? {}) as Record<string, unknown>).env);
  return { startFailure, cloudEnv };
}
export function readVmOrgans(path = VM_ORGANS_POLICY): VmOrgansFile | null { try { return parseVmOrgans(readFileSync(path, 'utf8')); } catch { return null; } }

/** One row of the cloud actuator's host table (`cloud-vm.sh map`: host provider name location type os protect). */
export interface CloudMapRow { readonly host: string; readonly provider: string; readonly name: string; readonly location: string }
export function parseCloudMap(tsv: string): CloudMapRow[] {
  return tsv.split('\n').filter(l => l.trim() && !l.startsWith('#')).map(l => l.split('\t')).filter(c => c.length >= 4)
    .map(c => ({ host: c[0]!.trim(), provider: c[1]!.trim(), name: c[2]!.trim(), location: c[3]!.trim() }));
}
/** Pure: provider list answers → per catalog host its state. A provider whose list did not answer (null) leaves its hosts out
 *  (unknown) · a host whose provider answered but whose name is not listed = `absent`. */
export function cloudStatesFrom(map: readonly CloudMapRow[], lists: Readonly<Record<string, ReadonlyMap<string, string> | null>>, hosts: readonly string[]): Map<string, CloudState> {
  const out = new Map<string, CloudState>();
  for (const host of hosts) {
    const row = map.find(r => r.host === host); if (!row) continue;
    const list = lists[`${row.provider}@${row.location}`] ?? lists[row.provider] ?? null; if (!list) continue;
    const raw = list.get(row.name);
    const s = raw === undefined ? 'absent' : raw.toLowerCase();
    out.set(host, s === 'absent' ? 'absent' : s === 'running' ? 'running' : s === 'stopped' || s === 'terminated' || s === 'suspended' ? 'stopped'
      : s === 'pending' || s === 'staging' || s === 'provisioning' ? 'pending' : s === 'stopping' ? 'stopping' : 'other');
  }
  return out;
}

const actuator = (seatState: string): string => process.env.ELANOUS_RES_ACTUATOR_MAP ?? join(seatState, 'OP', 'tools', 'cloud-vm.sh');
/** The actuator script's own constants (project · impersonated service account) — the one entrance owns them, not this kit. */
function actuatorConst(seatState: string, name: string): string | null {
  try { return new RegExp(`^${name}=([^\\s#]+)`, 'mu').exec(readFileSync(actuator(seatState), 'utf8'))?.[1] ?? null; } catch { return null; }
}

/** Live cloud states: mapped hosts use the actuator lists; unmapped hosts use the provider census. */
export function liveCloudStates(seatState: string, hosts: readonly string[], timeoutMs: number, census?: () => CloudHostSnapshot | null): Map<string, CloudState> | null {
  const script = actuator(seatState);
  const mapRun = existsSync(script) ? spawnSync(script, ['map'], { encoding: 'utf8', timeout: 10_000 }) : null;
  if (mapRun?.status !== 0) return null;
  const map = parseCloudMap(String(mapRun.stdout ?? '')).filter(r => hosts.includes(r.host));
  const pol = readVmOrgans();
  const envFor = (prov: string): NodeJS.ProcessEnv | null => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const n of pol?.cloudEnv[prov] ?? []) {
      let v: string | undefined;
      try { v = (require('../../nexus/config/secrets/index.js') as typeof import('../../nexus/config/secrets/index.js')).getSecret(n); } catch { v = undefined; }
      if (v) env[n] = v; else if (!env[n]) return null;   // a named credential nowhere → this provider is unknown, never «absent»
    }
    return env;
  };
  const lists: Record<string, Map<string, string> | null> = {};
  for (const loc of [...new Set(map.filter(r => r.provider === 'aws').map(r => r.location))]) {
    const env = envFor('aws');
    if (!env) { lists[`aws@${loc}`] = null; continue; }
    const r = spawnSync('aws', ['ec2', 'describe-instances', '--region', loc, '--output', 'json', '--query', 'Reservations[].Instances[].[Tags[?Key==`Name`]|[0].Value,State.Name]'], { encoding: 'utf8', timeout: timeoutMs, env });
    try { lists[`aws@${loc}`] = r.status === 0 ? new Map((JSON.parse(String(r.stdout)) as Array<[string | null, string]>).filter(x => x[0]).map(x => [x[0]!, x[1]] as const)) : null; } catch { lists[`aws@${loc}`] = null; }
  }
  if (map.some(r => r.provider === 'gcp')) {
    // GCP-KEYLESS-AUTOMATION-AUTH: the keyless reader (WIF · no human session) when this host has its config · else the old path.
    const base = envFor('gcp'); const proj = actuatorConst(seatState, 'GPROJ'); const sa = actuatorConst(seatState, 'GSA');
    const auth = base ? gcpAutomationAuth('reader', { baseEnv: base }) : null;
    if (!auth || auth.mode === 'unmeasurable') lists.gcp = null;   // unknown («측정 불가»), never «absent»
    else {
      const args = ['compute', 'instances', 'list', '--format=json(name,status)', ...(proj ? ['--project', proj] : []), ...gcpAuthArgs(auth, sa)];
      const r = spawnSync('gcloud', args, { encoding: 'utf8', timeout: timeoutMs, env: auth.env });
      try { lists.gcp = r.status === 0 ? new Map((JSON.parse(String(r.stdout)) as Array<{ name?: string; status?: string }>).filter(x => x.name).map(x => [x.name!, x.status ?? ''] as const)) : null; } catch { lists.gcp = null; }
    }
  }
  const out = cloudStatesFrom(map, lists, hosts);
  const unmapped = hosts.filter(host => !map.some(row => row.host === host));
  if (unmapped.length) {
    try {
      let snapshot: CloudHostSnapshot | null;
      if (census) snapshot = census();
      else {
        const aws = envFor('aws'); const gcp = envFor('gcp');
        if (!aws || !gcp) return out;
        const modulePath = resolve(import.meta.dir, '../../fleet/cloud-host-inventory.ts');
        const code = `import { cloudHostInventory } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(await cloudHostInventory()));`;
        const env = { ...gcp };
        for (const name of pol?.cloudEnv.aws ?? []) env[name] = aws[name];
        const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: timeoutMs, env });
        snapshot = result.status === 0 ? JSON.parse(result.stdout) as CloudHostSnapshot : null;
      }
      let namePrefixes: readonly string[] = [];
      try { namePrefixes = (require('../resource-facts/host-tags.js') as typeof import('../resource-facts/host-tags.js')).loadHostTagSchema().reconcile.namePrefixes; } catch { /* no schema → exact names only */ }
      if (snapshot) for (const host of unmapped) {
        if (!host.trim() || host !== host.trim()) continue;
        // The cloud instance of a registry host is named <prefix><host> (host-registry.yaml reconcile.name_prefixes · «elanous-<host>»)
        // or <host> itself: absent only when EVERY candidate name is not found · unmeasured / ambiguous = unknown (never absent).
        const looks = [host, ...namePrefixes.map(p => `${p}${host}`)].map(n => findCloudHost(snapshot!, n));
        const found = looks.find(l => l.status === 'measured') ?? (looks.every(l => l.status === 'not-found') ? looks[0]! : null);
        if (!found) continue;
        if (found.status === 'not-found') out.set(host, 'absent');
        else if (found.status === 'measured') {
          const row = { host, provider: found.host.provider, name: found.host.name, location: '' };
          const state = cloudStatesFrom([row], { [row.provider]: new Map([[row.name, found.host.state]]) }, [host]).get(host);
          if (state) out.set(host, state);
        }
      }
    } catch { /* Census failures are unknown, never absent. */ }
  }
  return out;
}
