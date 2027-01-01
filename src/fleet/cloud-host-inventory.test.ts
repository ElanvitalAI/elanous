import { expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hostRegistryPolicyPath, loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { cloudHostInventory, policyGcpDoor } from './cloud-host-inventory.js';

test('census includes stopped and protected machines and exposes provider failure', async () => {
  const snapshot = await cloudHostInventory(async command => command === 'aws'
    ? { status: 0, stdout: JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-fake', State: { Name: 'stopped' }, Tags: [{ Key: 'Name', Value: 'elanous-aws1' }] }] }] }) }
    : { status: 0, stdout: JSON.stringify([{ id: '123', name: 'elanous-members', status: 'RUNNING' }]) });
  expect(snapshot.hosts).toEqual([
    { provider: 'aws', id: 'i-fake', name: 'elanous-aws1', state: 'stopped', protected: null },
    { provider: 'gcp', id: '123', name: 'elanous-members', state: 'running', protected: true },
  ]);
  const failed = await cloudHostInventory(async command => command === 'aws' ? { status: 1, stdout: '' } : { status: 0, stdout: '[]' });
  expect(failed.providers).toEqual([{ provider: 'aws', status: 'unavailable' }, { provider: 'gcp', status: 'measured' }]);
});


test('malformed AWS reservations are unavailable, never an empty measured inventory', async () => {
  const result = await cloudHostInventory(async command => command === 'aws'
    ? { status: 0, stdout: JSON.stringify({ Reservations: [{ Instances: null }] }) }
    : { status: 0, stdout: '[]' });
  expect(result.providers).toEqual([{ provider: 'aws', status: 'unavailable' }, { provider: 'gcp', status: 'measured' }]);
});

test('status fails closed on missing providers and duplicate names', async () => {
  const { findCloudHost } = await import('./cloud-host-inventory.js');
  const hosts = [
    { provider: 'aws' as const, id: 'i-1', name: 'shared', state: 'running', protected: null },
    { provider: 'gcp' as const, id: '2', name: 'shared', state: 'stopped', protected: null },
  ];
  const providers = [{ provider: 'aws' as const, status: 'measured' as const }, { provider: 'gcp' as const, status: 'measured' as const }];
  expect(findCloudHost({ hosts, providers }, 'shared').status).toBe('ambiguous');
  expect(findCloudHost({ hosts, providers }, 'i-1')).toEqual({ status: 'measured', host: hosts[0] });
  expect(findCloudHost({ hosts, providers }, 'missing').status).toBe('not-found');
  expect(findCloudHost({ hosts, providers: [providers[0]!, { provider: 'gcp', status: 'unavailable' }] }, 'i-1').status).toBe('unmeasured');
});

test('GUARDIAN-GCP-SA: the GCP door reads every project as the guardian SA, falls through callers, and fails closed on any unread project', async () => {
  const door = { projects: ['p-a', 'p-b'], impersonate: 'guardian-sa@{project}.iam.gserviceaccount.com', callers: ['expired@x.ai', 'ok@x.com'] };
  const calls: string[][] = [];
  const aws = { status: 0, stdout: JSON.stringify({ Reservations: [] }) };
  const snap = await cloudHostInventory(async (command, args) => {
    if (command === 'aws') return aws;
    calls.push(args);
    if (args.includes('--account=expired@x.ai')) return { status: 1, stdout: '' };   // 12-11: one expired user login
    const project = args.find(a => a.startsWith('--project='))!.slice('--project='.length);
    return { status: 0, stdout: JSON.stringify([{ id: `${project}-1`, name: `vm-${project}`, status: 'TERMINATED' }]) };
  }, door);
  expect(snap.providers).toEqual([{ provider: 'aws', status: 'measured' }, { provider: 'gcp', status: 'measured' }]);
  expect(snap.hosts.map(h => `${h.name}:${h.state}`)).toEqual(['vm-p-a:terminated', 'vm-p-b:terminated']);
  expect(calls.some(a => a.includes('--impersonate-service-account=guardian-sa@p-b.iam.gserviceaccount.com') && a.includes('--account=ok@x.com'))).toBe(true);

  const blind = await cloudHostInventory(async (command, args) => command === 'aws' ? aws
    : args.includes('--project=p-b') ? { status: 1, stdout: '' } : { status: 0, stdout: '[]' }, door);
  expect(blind.providers[1]).toEqual({ provider: 'gcp', status: 'unavailable' });
});

test('GUARDIAN-GCP-SA: the shipped policy names the guardian census door', () => {
  const door = loadHostTagSchema().reconcile.gcpCensus!;
  expect(door.projects).toEqual(['example-project', 'elanous-ops', 'elanous-user-ops']);
  expect(door.impersonate).toBe('guardian-sa@{project}.iam.gserviceaccount.com');
  expect(door.callers.length).toBeGreaterThan(0);
});

// GUARDIAN-GCP-SA r1 core: a policy read or parse error used to be swallowed into null — the census then read only the gcloud default
// project and still reported GCP `measured`. Now the error is `unreadable` → GCP `unavailable` with no gcloud call; only a policy that
// parses without gcp_census keeps the explicit single-project compat.
test('GUARDIAN-GCP-SA: an unreadable or unparsable census policy reports GCP unavailable — never a measured default-project census', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gcp-door-'));
  try {
    for (const file of ['host-registry-capacity.yaml', 'host-registry-topics.yaml']) {
      copyFileSync(join(dirname(hostRegistryPolicyPath()), file), join(root, file));
    }
    const shipped = readFileSync(hostRegistryPolicyPath(), 'utf8');
    const aws = { status: 0, stdout: JSON.stringify({ Reservations: [] }) };
    const census = async (door: ReturnType<typeof policyGcpDoor>) => {
      const gcloud: string[][] = [];
      const snap = await cloudHostInventory(async (command, args) => {
        if (command === 'aws') return aws;
        gcloud.push(args);
        return { status: 0, stdout: JSON.stringify([{ id: '1', name: 'vm-default', status: 'RUNNING' }]) };
      }, door);
      return { gcp: snap.providers.find(p => p.provider === 'gcp')!.status, gcloud, hosts: snap.hosts.length };
    };

    // read failure: the policy file is missing
    const missing = policyGcpDoor(() => loadHostTagSchema(join(root, 'absent.yaml')));
    expect(missing).toMatchObject({ unreadable: expect.stringContaining('ENOENT') });
    expect(await census(missing)).toEqual({ gcp: 'unavailable', gcloud: [], hosts: 0 });

    // parse failure: the YAML is broken, and a gcp_census with no project is invalid
    const broken = join(root, 'broken.yaml');
    writeFileSync(broken, 'tags: [unclosed\n');
    const badYaml = policyGcpDoor(() => loadHostTagSchema(broken));
    expect(badYaml).toMatchObject({ unreadable: expect.any(String) });
    expect(await census(badYaml)).toEqual({ gcp: 'unavailable', gcloud: [], hosts: 0 });
    const noProject = join(root, 'no-project.yaml');
    writeFileSync(noProject, shipped.replace(/projects: \[example-project, elanous-ops, elanous-user-ops\]/, 'projects: []'));
    const invalid = policyGcpDoor(() => loadHostTagSchema(noProject));
    expect(invalid).toMatchObject({ unreadable: expect.stringContaining('gcp_census.projects') });
    expect(await census(invalid)).toEqual({ gcp: 'unavailable', gcloud: [], hosts: 0 });

    // explicit compat: a policy that parses without gcp_census = the gcloud default project, measured
    const legacy = join(root, 'legacy.yaml');
    writeFileSync(legacy, shipped.replace(/\n  gcp_census:\n(?:    .*\n)+/, '\n'));
    const none = policyGcpDoor(() => loadHostTagSchema(legacy));
    expect(none).toBeNull();
    const compat = await census(none);
    expect(compat.gcp).toBe('measured');
    expect(compat.gcloud).toEqual([['compute', 'instances', 'list', '--format=json']]);

    // the shipped policy still names the door
    expect(policyGcpDoor()).toMatchObject({ projects: ['example-project', 'elanous-ops', 'elanous-user-ops'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
