import { expect, test } from 'bun:test';
import { preflightParentHost } from '../task-agent/parent-host.js';
import { checkPodPool, parsePodPool } from '../task-orchestrator/surfaces/pod-pool.js';
import { createFakeFleetDevice } from './fake-fleet.js';
import { packageVersion } from '../version/code-revision.js';

const fleet = () => createFakeFleetDevice({
  clusters: [
    { host: 'msb1', context: 'k3d-msb1', nodes: ['msb1-control', 'msb1-worker'] },
    { host: 'msb1', context: 'k3d-msb1-alt', nodes: ['msb1-alt-control'] },
    { host: 'minih', context: 'k3d-minih', nodes: ['minih-control'] },
  ],
});

test('fake fleet serves isolated Kubernetes contexts with multiple nodes per cluster', () => {
  const device = fleet();
  expect(device.clusters.map(({ host, context }) => ({ host, context }))).toEqual([
    { host: 'msb1', context: 'k3d-msb1' },
    { host: 'msb1', context: 'k3d-msb1-alt' },
    { host: 'minih', context: 'k3d-minih' },
  ]);
  const pool = parsePodPool('k3d-msb1@msb1:2,k3d-msb1-alt@msb1:1,k3d-minih@minih:1');
  const checked = checkPodPool(pool, device.kubectl);
  expect(checked).toMatchObject({ ok: true, ready: [{ context: 'k3d-msb1' }, { context: 'k3d-msb1-alt' }, { context: 'k3d-minih' }], dropped: [] });

  const nodes = (context: string) => JSON.parse(device.kubectl(['--context', context, 'get', 'nodes', '-o', 'json']).stdout)
    .items.map((item: { metadata: { name: string } }) => item.metadata.name);
  expect(nodes('k3d-msb1')).toEqual(['msb1-control', 'msb1-worker']);
  expect(nodes('k3d-msb1-alt')).toEqual(['msb1-alt-control']);
  expect(nodes('k3d-minih')).toEqual(['minih-control']);

  const unknown = device.kubectl(['--context', 'k3d-unknown', 'get', 'nodes', '-o', 'json']);
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain('context');
  expect(device.kubectlCalls.some(({ context }) => context === 'k3d-msb1')).toBe(true);
  expect(device.kubectlCalls.some(({ context }) => context === 'k3d-minih')).toBe(true);
  expect(device.kubectlCalls.find(({ context, args }) => context === 'k3d-msb1' && args.includes('-o'))?.args)
    .toEqual(['--context', 'k3d-msb1', 'get', 'nodes', '-o', 'json']);

  device.setHostOnline('minih', false);
  const degraded = checkPodPool(pool, device.kubectl);
  expect(degraded.ready.map(({ context }) => context)).toEqual(['k3d-msb1', 'k3d-msb1-alt']);
  expect(degraded.dropped.map(({ context }) => context)).toContain('k3d-minih');
  device.setHostOnline('minih', true);
  expect(checkPodPool(pool, device.kubectl).ready.map(({ context }) => context))
    .toEqual(['k3d-msb1', 'k3d-msb1-alt', 'k3d-minih']);

  device.setHostOnline('msb1', false);
  const sharedHostDown = checkPodPool(pool, device.kubectl);
  expect(sharedHostDown.ready.map(({ context }) => context)).toEqual(['k3d-minih']);
  expect(sharedHostDown.dropped.map(({ context }) => context)).toEqual(['k3d-msb1', 'k3d-msb1-alt']);
  expect(device.kubectl(['--context', 'k3d-msb1-alt', 'get', 'nodes', '-o', 'json']).status).not.toBe(0);
  expect(device.kubectl(['--context', 'k3d-minih', 'get', 'nodes', '-o', 'json']).status).toBe(0);
  device.setHostOnline('msb1', true);
  expect(checkPodPool(pool, device.kubectl).ready.map(({ context }) => context))
    .toEqual(['k3d-msb1', 'k3d-msb1-alt', 'k3d-minih']);
});

test('fake fleet snapshots cluster inputs before exposing its inventory', () => {
  const clusters = [{ host: 'msb1', context: 'k3d-msb1', nodes: ['worker-a', 'worker-b'] }];
  const device = createFakeFleetDevice({ clusters });

  clusters[0]!.host = 'other-host';
  clusters[0]!.context = 'k3d-replaced';
  clusters[0]!.nodes[0] = 'replaced-node';

  expect(device.clusters).toEqual([{ host: 'msb1', context: 'k3d-msb1', nodes: ['worker-a', 'worker-b'] }]);
  expect(device.kubectl(['--context', 'k3d-msb1', 'get', 'node', 'worker-a', '-o', 'json']).status).toBe(0);
  expect(device.kubectl(['--context', 'k3d-replaced', 'get', 'nodes', '-o', 'json']).status).not.toBe(0);
});

test('scripted SSH replies are host-scoped, ordered, delayed, and time out fail-closed', () => {
  const waits: number[] = [];
  const device = createFakeFleetDevice({
    clusters: [
      { host: 'msb1', context: 'k3d-msb1', nodes: ['msb1-worker'] },
      { host: 'minih', context: 'k3d-minih', nodes: ['minih-worker'] },
    ],
    sshScripts: [
      { host: 'msb1', includes: '--version', delayMs: 4, result: { status: 0, stdout: `version=${packageVersion()}\nconfig=1\npodPool=1\nrepo=1\nkubectl=1\ngrokCli=1\ncodexCli=1\ncodexAccountsDefault=3\ncodexAccountsMirror=0\ncodexAccountsMirrorAdditional=0\ncodexAccountsMirrorStatus=measured\ncodexAccounts=3\ngrok=1\nopenrouter=1\ngrokHost=valid\n`, stderr: '' } },
      { host: 'minih', includes: 'nexus:health', result: { status: 0, stdout: '200', stderr: '' } },
      { host: 'minih', includes: 'nexus:slow', delayMs: 20, result: { status: 0, stdout: '200', stderr: '' } },
    ],
    wait: (ms) => { waits.push(ms); },
  });

  const result = preflightParentHost({
    target: { host: 'msb1', cwd: '/srv/elanous', podPool: 'k3d-msb1@msb1:1' },
    localVersion: packageVersion(),
    launchHoldActive: false,
    ssh: device.ssh,
  });
  expect(result).toMatchObject({ ok: true, gaps: [], warnings: [] });
  expect(device.sshCalls[0]?.host).toBe('msb1');
  expect(waits).toEqual([4]);

  device.setHostOnline('minih', false);
  expect(device.hostOnline('minih')).toBe(false);
  expect(device.kubectl(['--context', 'k3d-minih', 'get', 'nodes', '-o', 'json'])).toMatchObject({
    status: 1, stderr: expect.stringContaining('unreachable'),
  });
  expect(device.ssh('minih', 'nexus:health', 5)).toMatchObject({ status: 255, stderr: expect.stringContaining('unreachable') });
  expect(device.remainingSshScripts('minih')).toBe(2);
  expect(device.kubectl(['--context', 'k3d-msb1', 'get', 'nodes', '-o', 'json']).status).toBe(0);

  device.setHostOnline('minih', true);
  expect(device.hostOnline('minih')).toBe(true);
  expect(device.ssh('minih', 'nexus:health', 5, 'health-request')).toMatchObject({ status: 0, stdout: '200' });
  expect(device.sshCalls[2]).toMatchObject({ host: 'minih', script: 'nexus:health', timeoutMs: 5, stdin: 'health-request' });
  expect(device.remainingSshScripts('minih')).toBe(1);
  expect(device.ssh('minih', 'nexus:slow', 5)).toMatchObject({ status: null, stdout: '', stderr: expect.stringContaining('timeout') });
  expect(waits).toEqual([4, 5]);
  expect(device.ssh('msb1', '--version', 5).status).not.toBe(0); // scripted steps are consumed exactly once.
  expect(device.remainingSshScripts()).toBe(0);
});
