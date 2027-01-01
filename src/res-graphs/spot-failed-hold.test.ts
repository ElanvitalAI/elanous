import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { resolveSimKitPackRef } from '../ux-sim/simkit/pack-ref.js';
import { setOpsValue } from '../kit/ops-values/door.js';
import { onboardHostAsync } from './onboard-door.js';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeRetire, poolBodies, retryMachineOnboarding, saveFleet, type SpotDeps, type SpotWorker } from './spot-workers.js';

test('bounded hold rejects invalid requests, prevents retry and retirement, then expires', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-hold-'));
  const now = new Date('2026-12-26T12:00:00Z');
  const policy = loadSpotPolicy();
  const offer = policy.offers.find(x => x.provider === 'gcp' && x.market === 'spot')!;
  const host = 'spot-test-hold';
  const worker: SpotWorker = { host, offerId: offer.id, provider: 'gcp', market: 'spot', region: offer.region, zone: offer.zone, type: offer.type, instanceId: 'id-test', publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: now.toISOString(), stateAt: now.toISOString() };
  let ended = 0;
  const act = (step: string) => { if (step === 'terminate') ended++; return { status: 0, stdout: '{}', stderr: '' }; };
  const d: SpotDeps = { root, stateRoot: root, seatState: root, now, policy, leases: () => [], jev: async () => { throw Error('unexpected'); }, incident: null, ratesTsv: () => '', rosterSampleMin: () => 0, facts: { register() {}, retire() {} }, meter() {}, spot: act, spotAsync: async step => act(step), res: act };
  saveFleet(d, { ...emptyFleet(), workers: [worker] });
  const ask = (value: string, untilMs?: number) => setOpsValue({ key: 'guardian-spot-workers.yaml#failed_hold.host', value, by: 'GUARDIAN', why: 'inspect', untilMs }, { stateRoot: root, now });
  expect((await ask(host)).ok).toBe(false);
  expect((await ask(host, +now + 3_600_001)).ok).toBe(false);
  expect((await ask('../bad', +now + 1000)).ok).toBe(false);
  expect((await ask(host, +now + 60_000)).ok).toBe(true);
  expect(() => retryMachineOnboarding(d, worker)).toThrow();
  const held = await nodeRetire(d, host);
  expect(held.outcome).toBe('fail');
  expect(held.held).toEqual([host]);
  expect(ended).toBe(0);
  expect(poolBodies(loadFleet(root))).toEqual([]);
  await nodeRetire({ ...d, now: new Date(+now + 60_000) }, host);
  expect(ended).toBe(1);
});

test('forced retirement overrides a failed inspection hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-force-hold-'));
  try {
    const now = new Date('2026-12-26T12:00:00Z');
    const policy = loadSpotPolicy();
    const offer = policy.offers.find(x => x.provider === 'gcp' && x.market === 'spot')!;
    const host = 'spot-forced-hold';
    const worker: SpotWorker = { host, offerId: offer.id, provider: 'gcp', market: 'spot', region: offer.region, zone: offer.zone, type: offer.type, instanceId: 'id-force', publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: now.toISOString(), stateAt: now.toISOString() };
    let ended = 0;
    const act = (step: string) => { if (step === 'terminate') ended++; return { status: 0, stdout: '{}', stderr: '' }; };
    const d: SpotDeps = { root, stateRoot: root, seatState: root, now, policy, leases: () => [], jev: async () => { throw Error('unexpected'); }, incident: null, ratesTsv: () => '', rosterSampleMin: () => 0, facts: { register() {}, retire() {} }, meter() {}, spot: act, spotAsync: async step => act(step), res: act };
    saveFleet(d, { ...emptyFleet(), workers: [worker] });
    // source: #64715 — a bounded inspection hold remains active during both requests.
    expect((await setOpsValue({ key: 'guardian-spot-workers.yaml#failed_hold.host', value: host, by: 'GUARDIAN', why: 'inspect', untilMs: +now + 60_000 }, { stateRoot: root, now })).ok).toBe(true);
    expect((await nodeRetire(d, host)).held).toEqual([host]);
    expect(ended).toBe(0);
    const forced = await nodeRetire(d, host, false, { force: true });
    expect(forced.outcome).toBe('ok');
    expect(ended).toBe(1);
    await nodeRetire(d, host, false, { force: true });
    expect(ended).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed hold scene is discoverable and passes both simulation engines', async () => {
  const id = 'SPOT-FAILED-HOLD-FOR-LOOK';
  expect(resolveSimKitPackRef(`supervisors/${id}`).scenes).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'spot-hold-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'spot-hold-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);

test('failed hold scene can run twice without carrying its termination count over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-hold-repeat-'));
  try {
    for (const runId of ['first', 'second']) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'SPOT-FAILED-HOLD-FOR-LOOK', stateRoot: root, runId, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null]]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);

test('landing repair proof runs both failed spot scenarios on both engines', async () => {
  const id = 'GOAL-LAND-REPAIR-64715-PROOF';
  expect(resolveSimKitPackRef(`supervisors/${id}`).scenes).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'spot-landing-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'landing-repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // source: #64715 — the existing two-engine scene test uses this timeout.
}, 240000);

test('source tree failure saves full stdout and stderr only in HQ diagnostic file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-source-output-'));
  const host = 'spot-test-source';
  const stdout = 'first\n' + 'x'.repeat(4096) + '\nlast';
  const stderr = 'stderr\n' + 'y'.repeat(4096);
  const result = await onboardHostAsync(root, host, { requester: 'guardian-spot', reason: 'test' }, {
    now: new Date('2026-12-26T12:00:00Z'), spot: true, smokePr: 'spot-task', registryHealth() {},
    actuate: async step => ({ status: 0, stdout: step === 'detect' ? JSON.stringify({ os: 'linux', cpus: 4, ramGiB: 8, container: 'none' }) : 'ok', stderr: '' }),
    sourceTree: () => ({ id: 'source_tree_fresh', ok: false, remediated: false, detail: 'short error', failureOutput: { status: 1, stdout, stderr } }),
  });
  expect(result.outcome).toBe('incident');
  const log = JSON.parse(readFileSync(join(root, 'onboard-output', `${host}.jsonl`), 'utf8').trim());
  expect(log.stdout).toBe(stdout);
  expect(log.stderr).toBe(stderr);
  expect(JSON.stringify(result)).not.toContain(stdout);
});
