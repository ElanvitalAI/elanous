import { execFile } from 'node:child_process';
import type { GcpCensusDoor } from '../kit/resource-facts/host-tags.js';

export type CloudHost = { provider: 'aws' | 'gcp'; id: string; name: string; state: string; protected: true | null };
export type CloudHostSnapshot = { hosts: CloudHost[]; providers: Array<{ provider: 'aws' | 'gcp'; status: 'measured' | 'unavailable' }> };
type Run = (command: string, args: string[]) => Promise<{ status: number; stdout: string }>;

const runCommand: Run = (command, args) => new Promise(resolve => {
  execFile(command, args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
    resolve({ status: error ? 1 : 0, stdout: stdout ?? '' });
  });
});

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

/** One project's instance list as GUARDIAN's SA, trying each caller account in order (one expired login is not a blind census). */
async function gcpProjectList(run: Run, door: GcpCensusDoor, project: string): Promise<{ status: number; stdout: string }> {
  const sa = door.impersonate ? door.impersonate.replaceAll('{project}', project) : null;
  const base = ['compute', 'instances', 'list', `--project=${project}`, '--format=json', ...(sa ? [`--impersonate-service-account=${sa}`] : [])];
  for (const caller of door.callers.length ? door.callers : [null]) {
    const response = await run('gcloud', caller ? [...base, `--account=${caller}`] : base);
    if (response.status === 0) return response;
  }
  return { status: 1, stdout: '' };
}

/** Every door project's list merged into one JSON array · any project unread = the whole provider unavailable (never a partial census). */
async function gcpCensus(run: Run, door: GcpCensusDoor): Promise<{ status: number; stdout: string }> {
  const lists = await Promise.all(door.projects.map(project => gcpProjectList(run, door, project)));
  if (lists.some(l => l.status !== 0)) return { status: 1, stdout: '' };
  const merged: unknown[] = [];
  for (const l of lists) { const v: unknown = JSON.parse(l.stdout); if (!Array.isArray(v)) return { status: 1, stdout: '' }; merged.push(...v); }
  return { status: 0, stdout: JSON.stringify(merged) };
}

/** Read-only provider census, including stopped machines. Unknown state is never running.
 *  `door` = the GCP census door (policy reconcile.gcp_census by default when the live runner is used · null = the gcloud default ·
 *  unreadable = GCP unavailable without a gcloud call). */
export async function cloudHostInventory(run: Run = runCommand, door: GcpDoor = run === runCommand ? policyGcpDoor() : null): Promise<CloudHostSnapshot> {
  const queries = [
    { provider: 'aws' as const, command: 'aws', args: ['ec2', 'describe-instances', '--no-cli-pager', '--output', 'json'] },
    { provider: 'gcp' as const, command: 'gcloud', args: ['compute', 'instances', 'list', '--format=json'] },
  ];
  const results = await Promise.all(queries.map(async query => {
    try {
      if (query.provider === 'gcp' && doorUnreadable(door)) throw new Error(`census door unreadable: ${door.unreadable}`);
      const response = query.provider === 'gcp' && door ? await gcpCensus(run, door as GcpCensusDoor) : await run(query.command, query.args);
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
        return { provider: query.provider, id, name, state, protected: ['elanous-dream', 'elanous-members', 'relay-edge-seoul-1'].includes(name) ? true : null };
      });
      return { provider: query.provider, status: 'measured' as const, hosts };
    } catch { return { provider: query.provider, status: 'unavailable' as const, hosts: [] as CloudHost[] }; }
  }));
  return { hosts: results.flatMap(r => r.hosts), providers: results.map(({ provider, status }) => ({ provider, status })) };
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
