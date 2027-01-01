import { execFile } from 'node:child_process';
import type { GcpCensusDoor } from '../kit/resource-facts/host-tags.js';
import { classifyGcpFailure, gcpAutomationAuth, type GcpAuth } from './gcp-keyless-auth.js';

export type CloudHost = { provider: 'aws' | 'gcp'; id: string; name: string; state: string; protected: true | null; /** The cloud may take it back (spot). */ spot?: true };
/** `reason` (GCP-KEYLESS-AUTOMATION-AUTH E2) = why a provider is unavailable when known — `auth` (the credential itself failed:
 *  expired human session · WIF exchange refused · WIF configured but a credential missing) is «측정 불가», never «0 VMs». */
export type CloudHostSnapshot = { hosts: CloudHost[]; providers: Array<{ provider: 'aws' | 'gcp'; status: 'measured' | 'unavailable'; reason?: 'auth' | 'permission' }> };
type RunResult = { status: number; stdout: string; stderr?: string };
type Run = (command: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<RunResult>;

const runCommand: Run = (command, args, env) => new Promise(resolve => {
  execFile(command, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024, ...(env ? { env } : {}) }, (error, stdout, stderr) => {
    resolve({ status: error ? 1 : 0, stdout: stdout ?? '', stderr: String(stderr ?? '').slice(0, 2000) });
  });
});
class GcpUnavailable extends Error { readonly reason: 'auth' | 'permission' | undefined; constructor(reason: 'auth' | 'permission' | undefined) { super('gcp unavailable'); this.reason = reason; } }

/** GUARDIAN-GCP-SA r1: the census door could not be read — GCP is reported `unavailable`, never measured from the default project. */
export type GcpDoorUnreadable = { unreadable: string };
type GcpDoor = GcpCensusDoor | null | GcpDoorUnreadable;
const doorUnreadable = (door: GcpDoor): door is GcpDoorUnreadable => door !== null && 'unreadable' in door;

/** GUARDIAN-GCP-SA: the GCP census door from host-registry.yaml reconcile.gcp_census.
 *  A policy that parses without gcp_census = null (explicit compat: the gcloud default project). A policy read or parse error =
 *  `unreadable` (r1 core: swallowing it into null measured one project and called the whole GCP census measured). */
export function policyGcpDoor(
  load: () => { reconcile: { gcpCensus?: GcpCensusDoor } } = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../kit/resource-facts/host-tags.js') as typeof import('../kit/resource-facts/host-tags.js')).loadHostTagSchema(),
): GcpDoor {
  try { return load().reconcile.gcpCensus ?? null; }
  catch (e) { return { unreadable: String((e as Error)?.message ?? e).slice(0, 200) }; }
}

/** One project's instance list as GUARDIAN's SA. GCP-KEYLESS-AUTOMATION-AUTH: the keyless reader (WIF · no human session) first;
 *  the human callers (old impersonation path) only on a host without a WIF config or as the fallback when the WIF call failed. */
async function gcpProjectList(run: Run, door: GcpCensusDoor, project: string, auth: GcpAuth | null): Promise<RunResult & { reason?: 'auth' | 'permission' }> {
  let reason: 'auth' | 'permission' | undefined;
  const listArgs = ['compute', 'instances', 'list', `--project=${project}`, '--format=json'];
  if (auth?.mode === 'wif') {
    const r = await run('gcloud', listArgs, auth.env);
    if (r.status === 0) return r;
    const k = classifyGcpFailure(r.stderr ?? ''); reason = k === 'other' ? 'auth' : k;
  } else if (auth?.mode === 'unmeasurable') reason = 'auth';
  const sa = door.impersonate ? door.impersonate.replaceAll('{project}', project) : null;
  const base = [...listArgs, ...(sa ? [`--impersonate-service-account=${sa}`] : [])];
  for (const caller of door.callers.length ? door.callers : [null]) {
    const response = await run('gcloud', caller ? [...base, `--account=${caller}`] : base);
    if (response.status === 0) return response;
    const k = classifyGcpFailure(response.stderr ?? ''); if (k !== 'other') reason ??= k;
  }
  return { status: 1, stdout: '', ...(reason ? { reason } : {}) };
}

/** Every door project's list merged into one JSON array · any project unread = the whole provider unavailable (never a partial census). */
async function gcpCensus(run: Run, door: GcpCensusDoor, auth: GcpAuth | null): Promise<RunResult> {
  const lists = await Promise.all(door.projects.map(project => gcpProjectList(run, door, project, auth)));
  const bad = lists.find(l => l.status !== 0);
  if (bad) throw new GcpUnavailable(bad.reason);
  const merged: unknown[] = [];
  for (const l of lists) { const v: unknown = JSON.parse(l.stdout); if (!Array.isArray(v)) return { status: 1, stdout: '' }; merged.push(...v); }
  return { status: 0, stdout: JSON.stringify(merged) };
}

/** Read-only provider census, including stopped machines. Unknown state is never running.
 *  `door` = the GCP census door (policy reconcile.gcp_census by default when the live runner is used · null = the gcloud default ·
 *  unreadable = GCP unavailable without a gcloud call). */
export async function cloudHostInventory(run: Run = runCommand, door: GcpDoor = run === runCommand ? policyGcpDoor() : null,
  auth: GcpAuth | null = run === runCommand ? gcpAutomationAuth('reader') : null): Promise<CloudHostSnapshot> {
  const queries = [
    { provider: 'aws' as const, command: 'aws', args: ['ec2', 'describe-instances', '--no-cli-pager', '--output', 'json'] },
    { provider: 'gcp' as const, command: 'gcloud', args: ['compute', 'instances', 'list', '--format=json'] },
  ];
  const results = await Promise.all(queries.map(async query => {
    try {
      if (query.provider === 'gcp' && doorUnreadable(door)) throw new Error(`census door unreadable: ${door.unreadable}`);
      const response = query.provider === 'gcp' && door ? await gcpCensus(run, door as GcpCensusDoor, auth) : await run(query.command, query.args);
      if (response.status !== 0) throw new Error('provider unavailable');
      const value: any = JSON.parse(response.stdout);
      const items: any[] = query.provider === 'aws'
        ? (Array.isArray(value?.Reservations) ? value.Reservations.flatMap((r: any) => { if (!Array.isArray(r?.Instances)) throw new Error('invalid AWS reservation'); return r.Instances; }) : (() => { throw new Error('bad AWS response'); })())
        : (Array.isArray(value) ? value : (() => { throw new Error('bad GCP response'); })());
      const hosts = items.map((item: any): CloudHost => {
        const id = String(query.provider === 'aws' ? item?.InstanceId ?? '' : item?.id ?? '');
        const name = String(query.provider === 'aws' ? item?.Tags?.find((t: any) => t?.Key === 'Name')?.Value ?? id : item?.name ?? '');
        const state = String(query.provider === 'aws' ? item?.State?.Name ?? '' : item?.status ?? '').toLowerCase();
        if (!id || !name || !state) throw new Error('incomplete provider record');
        const spot = query.provider === 'aws' ? item?.InstanceLifecycle === 'spot' : item?.scheduling?.provisioningModel === 'SPOT' || item?.scheduling?.preemptible === true;
        return { provider: query.provider, id, name, state, ...(spot ? { spot: true as const } : {}), protected: ['elanous-dream', 'elanous-members', 'relay-edge-seoul-1'].includes(name) ? true : null };
      });
      return { provider: query.provider, status: 'measured' as const, hosts };
    } catch (e) {
      const reason = e instanceof GcpUnavailable ? e.reason : undefined;
      return { provider: query.provider, status: 'unavailable' as const, hosts: [] as CloudHost[], ...(reason ? { reason } : {}) };
    }
  }));
  return { hosts: results.flatMap(r => r.hosts), providers: results.map(({ provider, status, ...rest }) => ({ provider, status, ...('reason' in rest && rest.reason ? { reason: rest.reason } : {}) })) };
}

export type CloudHostLookup =
  | { status: 'measured'; host: CloudHost }
  | { status: 'unmeasured' | 'not-found' | 'ambiguous'; host: null };

/** A missing provider can hide a duplicate: never report a unique host until both answer. */
export function findCloudHost(snapshot: CloudHostSnapshot, name: string): CloudHostLookup {
  if (!name.trim() || name !== name.trim()) return { status: 'not-found', host: null };
  if (snapshot.providers.length !== 2 || new Set(snapshot.providers.map(p => p.provider)).size !== 2
    || snapshot.providers.some(p => p.status !== 'measured')) return { status: 'unmeasured', host: null };
  const matches = snapshot.hosts.filter(host => host.id === name || host.name === name);
  if (matches.length === 0) return { status: 'not-found', host: null };
  if (matches.length !== 1) return { status: 'ambiguous', host: null };
  return { status: 'measured', host: matches[0]! };
}
