import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFederation } from './federation.js';
import type { FederatedHost, HostRegistry } from './hosts.js';
import { assertZeroLongLivedKeyOutput, buildCloudAccessTunnelArgv, createCloudVmRemoteTabController, scanForLongLivedKeys, type CloudVmHost } from '../fleet/cloud-vm-remote-tab.js';
import { recordHeartbeat } from '../nexus/host-registry/store.js';
import { readSimWorldExpectTable } from '../ux-sim/sim-world/expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../ux-sim/sim-world/kernel.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const config = { kind: 'gcp-iap', project: 'demo-project', zone: 'us-central1-a', instance: 'remote-vm', remotePort: 22, localPort: 2200 } as const;
const host: CloudVmHost = { name: 'cloud', baseUrl: 'http://100.64.0.22:8790', route: 'vm', accessPath: config, installedSha: 'abc123', seat: 'UX' };
const payload = { ws: 'demo', cwd: '/tmp', command: ['eln'], from: 'here/UX' };

function fixture(approved = true, liveTunnelApproved = true) {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-vm-route-'));
  dirs.push(dir);
  const ledger = join(dir, 'host-registry.json');
  let time = 1_800_000_000_000;
  let status: 'running' | 'parked' = 'parked';
  const starts: string[] = []; const stops: string[] = []; const tunnels: string[] = []; const relays: string[] = [];
  const controller = createCloudVmRemoteTabController({
    vmControl: {
      status: () => status,
      start: async (_host, reason) => { starts.push(reason); status = 'running'; },
      stop: async (_host, reason) => { stops.push(reason); status = 'parked'; },
    },
    tunnel: {
      open: async (path) => { tunnels.push(path.kind); return { id: 'tunnel-1', command: buildCloudAccessTunnelArgv(path), env: {}, output: 'listening on 127.0.0.1' }; },
      close: (id) => { tunnels.push(`closed:${id}`); },
    },
    relay: {
      forwardNew: async () => { relays.push('new'); return { status: 200, body: { address: 'w/t/p' } }; },
      forwardClose: async () => { relays.push('close'); return { status: 200, body: { message: 'closed' } }; },
    },
    registerHost: ({ host: name, installedSha, nowMs, seat }) => { recordHeartbeat(name, installedSha, nowMs, { path: ledger, seat }); },
    costPolicy: { paidVmApproved: () => approved },
    pressurePolicy: { shouldAutostart: () => true },
    idleTimeoutMs: 60_000,
    now: () => time,
    approvedLiveTunnel: liveTunnelApproved,
    accessPathForHost: () => config,
  });
  const registry: HostRegistry = { hosts: [host as FederatedHost], rejected: [] };
  const federation = createFederation({ localHost: 'here', askLocal: async () => ({ exitCode: 0, message: 'local' }), registry, fetchJson: async () => ({ status: 200, body: {} }), routes: { vm: controller.createVmRoute(), relay: controller.createRelayRoute() } });
  return { dir, ledger, controller, federation, starts, stops, tunnels, relays, setTime: (value: number) => { time = value; }, status: () => status };
}

test('gcp-iap argv uses only literal args and refuses shell injection and key flags', () => {
  expect(buildCloudAccessTunnelArgv(config)).toEqual(['gcloud', 'compute', 'start-iap-tunnel', 'remote-vm', '22', '--project', 'demo-project', '--zone', 'us-central1-a', '--local-host-port', '127.0.0.1:2200', '--quiet']);
  expect(buildCloudAccessTunnelArgv(config).join(' ')).not.toMatch(/private-key|key-file/u);
  expect(() => buildCloudAccessTunnelArgv({ ...config, instance: 'vm;touch /tmp/pwn' })).toThrow(/safe literal/u);
  expect(() => buildCloudAccessTunnelArgv({ ...config, project: '--quiet' })).toThrow(/safe literal/u);
});

test('secret scan detects PEM, AWS key and service-account key; assertion fails closed', () => {
  expect(scanForLongLivedKeys('-----BEGIN RSA PRIVATE KEY-----\nsecret')).toHaveLength(1);
  expect(scanForLongLivedKeys('AKIA1234567890ABCDEF')).toHaveLength(1);
  expect(scanForLongLivedKeys('{"private_key":"abc123"}')).toHaveLength(1);
  expect(() => assertZeroLongLivedKeyOutput({ env: { TOKEN: 'sk-abcdefghijklmnop' } })).toThrow(/long-lived key/u);
});

test('unapproved paid VM refuses before start or tunnel open', async () => {
  const f = fixture(false);
  const result = await f.federation.new({ host }, { ...payload, ws: 'demo' }, 'UX');
  expect(result).toMatchObject({ exitCode: 1, message: expect.stringContaining('paid VM start refused') });
  expect(f.starts).toEqual([]);
  expect(f.tunnels).toEqual([]);
  expect(f.controller.metrics().pressureAutostart).toBe(0);
});

test('unapproved cloud tunnel refuses before VM start (no paid side effect)', async () => {
  const f = fixture(true, false);
  const result = await f.federation.new({ host }, { ...payload, ws: 'demo' }, 'UX');
  expect(result).toMatchObject({ exitCode: 1, message: expect.stringContaining('live cloud tunnel refused') });
  expect(f.starts).toEqual([]);
  expect(f.tunnels).toEqual([]);
  expect(f.controller.metrics().pressureAutostart).toBe(0);
});

test('federation VM new/close, gcp-iap tunnel, Nexus heartbeat, idle stop and no terminate/key leak', async () => {
  const f = fixture(true);
  const created = await f.federation.new({ host }, { ...payload, ws: 'demo' }, 'UX');
  expect(created.exitCode).toBe(0);
  const createdAddress = (JSON.parse(created.message) as { address: string }).address;
  expect(createdAddress).toBe('cloud:w/t/p');
  expect(f.controller.metrics()).toMatchObject({ pressureAutostart: 1, hostRegistrations: 1, relayNewCount: 1, longLivedKeyLeaks: 0 });
  expect(f.tunnels).toEqual(['gcp-iap']);
  expect(JSON.parse(readFileSync(f.ledger, 'utf8')).hosts.cloud).toMatchObject({ host: 'cloud', installedSha: 'abc123', seat: 'UX' });
  expect((await f.federation.close(createdAddress, 'UX')).exitCode).toBe(0);
  expect(f.relays).toEqual(['new', 'close']);
  f.setTime(1_800_000_061_000);
  expect(await f.controller.reapIdle()).toBe(1);
  expect(f.stops).toEqual(['idle-stop']);
  expect(f.status()).toBe('parked');
  expect(f.controller.metrics()).toMatchObject({ idleStop: 1, relayCloseCount: 1, longLivedKeyLeaks: 0 });
  expect(f.controller.auditEvents().flatMap((event) => scanForLongLivedKeys(event))).toEqual([]);
});

test('standalone relay route forwards new and close via the configured seam', async () => {
  const f = fixture(true);
  const relay = f.controller.createRelayRoute();
  expect(await relay.newPane({ name: 'relay', baseUrl: 'http://localhost', route: 'relay' }, payload)).toMatchObject({ status: 200 });
  expect(await relay.closePane({ name: 'relay', baseUrl: 'http://localhost', route: 'relay' }, { address: 'p', from: 'here' })).toMatchObject({ status: 200 });
  expect(f.relays).toEqual(['new', 'close']);
});

test('aws-ssm and relay access paths validate literal args and reject public or credentialed relay URLs', () => {
  expect(buildCloudAccessTunnelArgv({ kind: 'aws-ssm', instanceId: 'i-0123456789abcdef0', region: 'ap-northeast-2', remotePort: 22, localPort: 2201 }))
    .toEqual(['aws', 'ssm', 'start-session', '--target', 'i-0123456789abcdef0', '--region', 'ap-northeast-2', '--document-name', 'AWS-StartPortForwardingSession', '--parameters', 'portNumber=22,localPortNumber=2201']);
  expect(buildCloudAccessTunnelArgv({ kind: 'relay', relayUrl: 'https://relay.demo.ts.net:8443', hostId: 'cloud-1' }))
    .toEqual(['relay', 'connect', '--url', 'https://relay.demo.ts.net:8443', '--host', 'cloud-1']);
  expect(() => buildCloudAccessTunnelArgv({ kind: 'relay', relayUrl: 'https://example.com', hostId: 'cloud-1' })).toThrow(/loopback or tailnet/u);
  expect(() => buildCloudAccessTunnelArgv({ kind: 'relay', relayUrl: 'https://user:pass@127.0.0.1:8443', hostId: 'cloud-1' })).toThrow(/without credentials/u);
});

test('machine-infra pack and expect table register CLOUD-VM-REMOTE-TAB as green', () => {
  const pack = loadSimWorldPack('machine-infra', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some((row) => row.id === 'CLOUD-VM-REMOTE-TAB')).toBe(true);
  const table = readSimWorldExpectTable(join(import.meta.dir, '../ux-sim/worlds/sim-world-expect.json'));
  expect(table.entries['machine-infra/CLOUD-VM-REMOTE-TAB']?.expect).toBe('green');
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`sim world machine-infra CLOUD-VM-REMOTE-TAB seed ${seed} passes on both engines (legacy + graph)`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-cloud-vm-s${seed}-`));
    dirs.push(root);
    const result = await runSimWorlds({
      worldId: 'machine-infra',
      only: 'CLOUD-VM-REMOTE-TAB',
      engine: 'both',
      seed,
      stateRoot: root,
      runId: `sim-cloud-vm-s${seed}`,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      expect(row).toMatchObject({ scenario: 'CLOUD-VM-REMOTE-TAB', actual: 'pass', verdict: 'pass' });
    }
  }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 5-seed both-engine machine-infra sim run on loaded build host
}
