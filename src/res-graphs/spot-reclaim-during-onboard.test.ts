import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emptyFleet,
  guardSpot,
  loadFleet,
  loadSpotPolicy,
  nodeOnboard,
  nodeRetire,
  runSpotNode,
  saveFleet,
  type SpotDeps,
  type SpotWorker,
} from './spot-workers.js';

const NOW = new Date('2026-12-22T17:06:00.000Z');
const NOW_ISO = NOW.toISOString();

function readEvents(root: string): Array<Record<string, unknown>> {
  const file = join(root, 'spot-workers', 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

function awsSpotWorker(host: string, state: SpotWorker['state'], extra: Partial<SpotWorker> = {}): SpotWorker {
  const offer = loadSpotPolicy().offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
  return {
    host,
    offerId: offer.id,
    provider: 'aws',
    market: 'spot',
    region: offer.region,
    zone: offer.zone,
    type: offer.type,
    instanceId: `i-${host.replace(/[^a-z0-9]/g, '').slice(0, 8)}`,
    publicIp: null,
    tailnetIp: state === 'onboarding' ? '100.64.0.10' : null,
    hourlyUsd: offer.maxHourlyUsd,
    state,
    launchedAt: NOW_ISO,
    stateAt: NOW_ISO,
    ...extra,
  };
}

function makeDeps(root: string, cloudByHost: Record<string, { status: number; stdout: string; stderr: string }>): SpotDeps {
  return {
    root,
    now: NOW,
    seatState: root,
    leases: () => [],
    jev: async () => { throw new Error('unexpected decision'); },
    incident: null,
    ratesTsv: () => '',
    rosterSampleMin: () => 0,
    policy: loadSpotPolicy(),
    facts: { register() {}, retire() {} },
    meter() {},
    res() { return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' }; },
    spot(step, host) {
      if (step === 'cloud') return cloudByHost[host] ?? { status: 2, stdout: '', stderr: 'unexpected' };
      if (step === 'terminate') return { status: 0, stdout: JSON.stringify({ terminated: host }), stderr: '' };
      return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' };
    },
    async spotAsync(step, host) {
      if (step === 'cloud') return cloudByHost[host] ?? { status: 2, stdout: '', stderr: 'unexpected' };
      if (step === 'terminate') return { status: 0, stdout: JSON.stringify({ terminated: host }), stderr: '' };
      return { status: 255, stdout: '', stderr: 'ssh: connect to host: Connection closed' };
    },
  };
}

test('SPOT-RECLAIM-DURING-ONBOARD: restart after reclaim recorded finishes retire without duplicating preemption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-reclaim-restart-'));
  mkdirSync(root, { recursive: true });
  const deps = makeDeps(root, {
    'spot-r1': {
      status: 0,
      stdout: JSON.stringify({ state: 'terminated', reason: 'instance-terminated-no-capacity', transitionTime: NOW_ISO }),
      stderr: '',
    },
  });
  saveFleet(deps, {
    ...emptyFleet(),
    workers: [awsSpotWorker('spot-r1', 'failed', { why: 'onboard catchup exit 255: closed', failureAt: NOW_ISO })],
  });

  await runSpotNode('retire', deps);
  // Simulate restart calling nodeRetire again for the same host after reclaim was recorded.
  await nodeRetire(deps, 'spot-r1');

  const fleet = loadFleet(root);
  const w = fleet.workers.find(x => x.host === 'spot-r1')!;
  expect(w.state).toBe('gone');
  expect(w.failureAt).toBeUndefined();
  expect(w.terminationCode).toBe('instance-terminated-no-capacity');
  expect(fleet.preemptions.filter(p => p.host === 'spot-r1')).toHaveLength(1);
  expect(readEvents(root).filter(e => e.kind === 'going-away' && e.host === 'spot-r1')).toHaveLength(1);
});

test('SPOT-RECLAIM-DURING-ONBOARD: concurrent onboard and retire record at most one preemption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-reclaim-concurrent-'));
  mkdirSync(root, { recursive: true });
  const deps = makeDeps(root, {
    'spot-c1': {
      status: 0,
      stdout: JSON.stringify({ state: 'terminated', reason: 'Server.SpotInstanceTermination', transitionTime: NOW_ISO }),
      stderr: '',
    },
  });
  saveFleet(deps, {
    ...emptyFleet(),
    workers: [awsSpotWorker('spot-c1', 'onboarding')],
  });

  await Promise.all([nodeOnboard(deps, 'spot-c1'), nodeRetire(deps, 'spot-c1')]);

  const fleet = loadFleet(root);
  const w = fleet.workers.find(x => x.host === 'spot-c1')!;
  expect(w.state).toBe('gone');
  expect(w.failureAt).toBeUndefined();
  expect(fleet.preemptions.filter(p => p.host === 'spot-c1')).toHaveLength(1);
});

test('SPOT-RECLAIM-DURING-ONBOARD: reclaimed onboard avoids failureBackoffMin while unread or client shutdown keeps failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-reclaim-backoff-'));
  mkdirSync(root, { recursive: true });
  const deps = makeDeps(root, {
    'spot-reclaimed': {
      status: 0,
      stdout: JSON.stringify({ state: 'terminated', reason: 'instance-terminated-no-capacity', transitionTime: NOW_ISO }),
      stderr: '',
    },
    'spot-client-stop': {
      status: 0,
      stdout: JSON.stringify({ state: 'terminated', reason: 'Client.UserInitiatedShutdown', transitionTime: NOW_ISO }),
      stderr: '',
    },
  });
  saveFleet(deps, {
    ...emptyFleet(),
    workers: [awsSpotWorker('spot-reclaimed', 'onboarding')],
  });

  await runSpotNode('onboard', deps);
  const afterReclaim = loadFleet(root);
  const baseFacts = {
    at: NOW_ISO,
    autoscale: null,
    monthSpendUsd: 0,
    load: {},
    leases: [],
    demand: null,
    runRateUsd: 0,
    hoursLeft: 400,
    spotMonthUsd: 0,
  };
  const candidates = guardSpot(afterReclaim, baseFacts as never, deps.policy, NOW);
  expect(candidates.some(c => c.action === 'launch' && c.allowed)).toBe(true);

  saveFleet(deps, {
    ...afterReclaim,
    workers: [...afterReclaim.workers, awsSpotWorker('spot-client-stop', 'onboarding')],
  });
  await runSpotNode('onboard', deps);
  const afterClientStop = loadFleet(root);
  expect(afterClientStop.workers.find(w => w.host === 'spot-client-stop')?.state).toBe('failed');
  expect(afterClientStop.preemptions.some(p => p.host === 'spot-client-stop')).toBe(false);
});
