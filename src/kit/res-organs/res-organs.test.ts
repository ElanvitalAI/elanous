import { recordWorldEvents } from '../../resource-ledger/resource-ledger.js';
// GUARDIAN-FULL-ELAN — the resource organs one by one (kit/res-organs). Every expectation is an independent literal (OP rule 11):
// reason words, statuses, counts and caps are typed out here, never read back from the policy or the product's tables.
// The 12-03 shapes are anonymized (host-a = the flapping ready-pool host · host-b = the stale draining lease · host-gone = the
// deleted VM · cloud-a = the VM hand host).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeClamps, activeHolds, clampCeilings, classifyStartFailure, censusHandRows, closeVerdict, pickBurst, readAbsent, recordChild, redactTail,
  resourceFacet, setAbsent, clearAbsent, supplyRow, swarmRows, vmHostRows, vmLeaseRows, withAbsentOverlay, writeClamp, writeHold, readSwarm, type CatalogHostLike, type LeaseLike } from './index.js';
import { cloudStatesFrom, liveCloudStates, parseCloudMap, readVmOrgans } from './live.js';
import type { CloudHostSnapshot } from '../../fleet/cloud-host-inventory.js';
import { discoverWorkers, type PaneRow, type RegistryWorkerRow } from '../elan-resident/discovery.js';
import { buildWorkerCensus, type CensusHand } from '../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../worker/profile.js';
import { guardianBlockedHosts, readyPick, startFailureReason } from '../../res-graphs/res-nodes.js';
import { loadCatalog } from '../../res-graphs/capacity.js';
import { liveStageSlotsPolicy, withGuardianClamp } from '../stage-slots/live.js';
import { voiceDoorRoute, withVoiceDoor } from '../mail-door/voice-door.js';
import { guardianDef, resetGuardianDef } from '../../guardian-agent/def.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'res-organs-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const T0 = Date.parse('2026-12-03T02:00:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const POLICY = { flapWindowMin: 30, flapFails: 3, startFailWindowMin: 60, drainStaleMin: 30 };
const lease = (o: Partial<LeaseLike> & { id: string; host: string; state: string }): LeaseLike => ({ requester: 'res-ready-pool', requestedAt: at(0), ttlMin: 90, ...o });
const cloudCat = (hosts: Array<[string, number]>): CatalogHostLike[] => hosts.map(([host, ratePerHourUsd]) => ({ host, kind: 'cloud', ratePerHourUsd }));

describe('start failure reason — classified at the source (12-03 «start exit 1» ×4 hid the cause)', () => {
  test('the shipped rules name the reason · unknown otherwise · the tail never keeps a key', () => {
    const rules = readVmOrgans()!.startFailure;
    expect(classifyStartFailure('Unable to locate credentials. You can configure credentials by running "aws configure".', rules)).toBe('creds-missing');
    expect(classifyStartFailure('⛔ host-a 상태 조회 실패: probe-failed — 동작 안 함', rules)).toBe('probe-failed');
    expect(classifyStartFailure('An error occurred (UnauthorizedOperation) when calling the StartInstances operation', rules)).toBe('permission');
    expect(classifyStartFailure('ERROR: (gcloud.compute.instances.start) Request had insufficient authentication scopes.', rules)).toBe('permission');
    expect(classifyStartFailure('something else entirely', rules)).toBe('unknown');
    expect(startFailureReason('Unable to locate credentials')).toBe('creds-missing');
    expect(redactTail('key AKIAABCDEFGHIJKLMNOP failed secret=abc123')).toBe('key AKIA*** failed secret=***');
  });
});

describe('vm-host rows — flapping · start-failed · absent · held', () => {
  test('12-03 aws1 shape: a ready-pool lease failed every 4 min → flapping; a hold parks it and the ready pool skips it', () => {
    const leases = [0, 4, 8, 12].map(m => lease({ id: `R-host-a-${m}`, host: 'host-a', state: 'failed', startedAt: at(m), stoppedAt: at(m + 1) }));
    const rows = vmHostRows({ catalog: cloudCat([['host-a', 1.1], ['host-b', 1.1]]), leases, holds: new Map(), absent: [], cloud: null, nowMs: T0 + 14 * 60_000, policy: POLICY });
    expect(rows.map(r => [r.id, r.status, r.facts.fails])).toEqual([['host-a', 'flapping', 4], ['host-b', 'ok', 0]]);
    writeHold(root, { host: 'host-a', untilMs: T0 + 134 * 60_000, why: 'flapping', by: 'GUARDIAN', at: at(14) }, T0 + 14 * 60_000);
    const held = vmHostRows({ catalog: cloudCat([['host-a', 1.1]]), leases, holds: activeHolds(root, T0 + 15 * 60_000), absent: [], cloud: null, nowMs: T0 + 15 * 60_000, policy: POLICY });
    expect(held[0]!.status).toBe('held');
    expect([...guardianBlockedHosts(root, new Date(T0 + 15 * 60_000)).keys()]).toEqual(['host-a']);
    const r = readyPick({ input: { stage: 'shadow', shadowDir: join(root, 'shadow') }, nodeInput: { root, hosts: ['host-a', 'host-b'] } }, { now: () => new Date(T0 + 15 * 60_000), burstHosts: () => ['host-a', 'host-b'] });
    expect((r.would as { readyPool: string }).readyPool).toBe('host-b');
    expect(activeHolds(root, T0 + 135 * 60_000).size).toBe(0);   // the hold expires — the undo
  });

  test('a start that failed on credentials names its reason · probe-failed counts the same way', () => {
    const leases = [lease({ id: 'L-host-c-1', host: 'host-c', state: 'failed', requester: 'GATE-DESK', note: 'start exit 1 (creds-missing)', failReason: 'creds-missing' })];
    const rows = vmHostRows({ catalog: cloudCat([['host-c', 1.3]]), leases, holds: new Map(), absent: [], cloud: null, nowMs: T0 + 5 * 60_000, policy: POLICY });
    expect([rows[0]!.status, rows[0]!.facts.reason]).toEqual(['start-failed', 'creds-missing']);
    const older = [lease({ id: 'L-host-c-0', host: 'host-c', state: 'failed', note: 'start exit 1 (probe-failed)' })];
    expect(vmHostRows({ catalog: cloudCat([['host-c', 1.3]]), leases: older, holds: new Map(), absent: [], cloud: null, nowMs: T0 + 5 * 60_000, policy: POLICY })[0]!.facts.reason).toBe('probe-failed');
  });

  test('a deleted VM still in the catalog → absent → the overlay takes it out of the catalog · listed again → returned → back', () => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'host-catalog.json'), JSON.stringify([{ host: 'host-gone', kind: 'cloud', ramGiB: 64, cpu: 8, ratePerHourUsd: 0.7, source: 'discovered' }]));
    const ledgerPath = join(root, 'world.jsonl');
    recordWorldEvents([{
      event: 'world-actor', at: at(0), by: 'sim-guardian',
      actor: { id: 'vm:host-gone', kind: 'vm', mode: 'owner', registered: true, host: 'host-gone',
        meta: { roles: ['burst'], health: 'healthy' } },
    }], ledgerPath);
    const world = { ledgerPath, policyFile: join(root, 'facts.json') };
    const cloud = cloudStatesFrom(parseCloudMap('# host\tprovider\tname\tlocation\nhost-gone\tgcp\tvm-gone\tzone-1\nhost-a\taws\tvm-a\tregion-1\n'),
      { gcp: new Map([['vm-other', 'RUNNING']]), 'aws@region-1': null }, ['host-gone', 'host-a']);
    expect([...cloud.entries()]).toEqual([['host-gone', 'absent']]);   // aws did not answer → host-a unknown, never «absent»
    const rows = vmHostRows({ catalog: cloudCat([['host-gone', 0.7]]), leases: [], holds: new Map(), absent: [], cloud, nowMs: T0, policy: POLICY });
    expect(rows[0]!.status).toBe('absent');
    setAbsent(root, 'host-gone', 'cloud list', at(0));
    expect(loadCatalog(root, world).find(h => h.host === 'host-gone')?.leasable).toBe(false);
    const back = vmHostRows({ catalog: cloudCat([['host-gone', 0.7]]), leases: [], holds: new Map(), absent: readAbsent(root), cloud: new Map([['host-gone', 'stopped' as const]]), nowMs: T0, policy: POLICY });
    expect(back[0]!.status).toBe('returned');
    expect(clearAbsent(root, 'host-gone')).toBe(true);
    expect(loadCatalog(root, world).find(h => h.host === 'host-gone')?.leasable).toBe(undefined);
    expect(withAbsentOverlay(cloudCat([['x', 1]]), [{ host: 'x', since: at(0), why: 'w' }])[0]!.leasable).toBe(false);
  });
});

describe('vm-lease rows — a draining lease that never closed (12-03 «stop exit 3» blocked new leases on its host)', () => {
  test('closed only when the cloud says the VM is not running', () => {
    const l = lease({ id: 'L-host-b-1', host: 'host-b', state: 'draining', startedAt: at(0), note: 'stop exit 3', requester: 'GATE-DESK' });
    const stale = vmLeaseRows([l], new Map([['host-b', 'stopped']]), T0 + 40 * 60_000, POLICY);
    expect([stale[0]!.status, stale[0]!.facts.ageMin]).toEqual(['draining-stale', 40]);
    expect(closeVerdict(stale[0]!).ok).toBe(true);
    expect(closeVerdict(vmLeaseRows([l], new Map([['host-b', 'running']]), T0 + 40 * 60_000, POLICY)[0]!)).toEqual({ ok: false, why: 'cloud says running — the VM still runs (stop again or the owner)' });
    expect(closeVerdict(vmLeaseRows([l], null, T0 + 40 * 60_000, POLICY)[0]!).ok).toBe(false);
    expect(vmLeaseRows([l], null, T0 + 20 * 60_000, POLICY)[0]!.status).toBe('draining');
  });
});

test('unmapped aws3: census-confirmed absence closes a draining lease; unavailable census remains unknown', () => {
  expect(liveCloudStates(root, ['aws3'], 1000, () => { throw new Error('must not run without a map'); })).toBeNull();
  mkdirSync(join(root, 'OP', 'tools'), { recursive: true });
  writeFileSync(join(root, 'OP', 'tools', 'cloud-vm.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const measured: CloudHostSnapshot = { hosts: [], providers: [{ provider: 'aws', status: 'measured' }, { provider: 'gcp', status: 'measured' }] };
  const unavailable: CloudHostSnapshot = { hosts: [], providers: [{ provider: 'aws', status: 'unavailable' }, { provider: 'gcp', status: 'measured' }] };
  const l = lease({ id: 'L-aws3', host: 'aws3', state: 'draining' });
  const absent = vmLeaseRows([l], liveCloudStates(root, ['aws3'], 1000, () => measured), T0 + 40 * 60_000, POLICY)[0]!;
  expect(absent.facts.cloud).toBe('absent');
  expect(closeVerdict(absent).ok).toBe(true);
  const unknown = vmLeaseRows([l], liveCloudStates(root, ['aws3'], 1000, () => unavailable), T0 + 40 * 60_000, POLICY)[0]!;
  expect(unknown.facts.cloud).toBe(null);
  expect(closeVerdict(unknown)).toEqual({ ok: false, why: 'cloud state unknown — the lease stays draining (never closed blind)' });
  const instance = { provider: 'aws' as const, id: 'i-123', name: 'aws3', state: 'running', protected: null };
  const running = { ...measured, hosts: [instance] };
  expect(liveCloudStates(root, ['aws3'], 1000, () => running)?.get('aws3')).toBe('running');
  expect(liveCloudStates(root, ['aws3'], 1000, () => ({ ...running, hosts: [instance, instance] }))?.get('aws3')).toBeUndefined();
  expect(liveCloudStates(root, ['aws3'], 1000, () => { throw new Error('census failed'); })?.get('aws3')).toBeUndefined();
});

test('an unmapped registry host matches its «elanous-<host>» cloud instance — never absent while that VM runs (12-07 jzey)', () => {
  mkdirSync(join(root, 'OP', 'tools'), { recursive: true });
  writeFileSync(join(root, 'OP', 'tools', 'cloud-vm.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const providers: CloudHostSnapshot['providers'] = [{ provider: 'aws', status: 'measured' }, { provider: 'gcp', status: 'measured' }];
  const vm = (name: string, state: string) => ({ provider: 'aws' as const, id: `i-${name}`, name, state, protected: null });
  const snap: CloudHostSnapshot = { providers, hosts: [vm('elanous-spot-aws-12061303-jzey', 'running'), vm('elanous-spot-aws-12062150-5o2n', 'terminated')] };
  const m = liveCloudStates(root, ['spot-aws-12061303-jzey', 'spot-aws-12062150-5o2n', 'spot-aws-12061225-byc4'], 1000, () => snap)!;
  expect(m.get('spot-aws-12061303-jzey')).toBe('running');
  expect(m.get('spot-aws-12062150-5o2n')).toBe('stopped');
  expect(m.get('spot-aws-12061225-byc4')).toBe('absent');
});

test('live census subprocess distinguishes provider failure from an empty census', () => {
  const bin = join(root, 'bin'); mkdirSync(bin);
  mkdirSync(join(root, 'OP', 'tools'), { recursive: true });
  writeFileSync(join(root, 'OP', 'tools', 'cloud-vm.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'aws'), '#!/bin/sh\n[ "$FAIL_AWS" = 1 ] && exit 1\nprintf \'{"Reservations":[]}\'\n', { mode: 0o755 });
  writeFileSync(join(bin, 'gcloud'), '#!/bin/sh\nprintf \'[]\'\n', { mode: 0o755 });
  const module = join(import.meta.dir, 'live.ts');
  const code = `import { liveCloudStates } from ${JSON.stringify(module)}; console.log(JSON.stringify([...liveCloudStates(${JSON.stringify(root)}, ['aws3'], 10000)]));`;
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root,
    ELANOUS_RES_ACTUATOR_MAP: join(root, 'OP', 'tools', 'cloud-vm.sh'), PATH: `${bin}:${process.env.PATH}`, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test' };
  const run = (fail: string) => spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 20000, env: { ...env, FAIL_AWS: fail } });
  const success = run('0');
  expect(success.status).toBe(0);
  expect(success.stdout.trim()).toBe('[["aws3","absent"]]');
  const failure = run('1');
  expect(failure.status).toBe(0);
  expect(failure.stdout.trim()).toBe('[]');
});

describe('hands — the ONE worker census (WORKER-UNIFY: idle = the census)', () => {
  // the census input the way src/worker/census.ts liveWorkerCensus joins it: pool hands ⊕ discovery (VM hands bound only as seat
  // registry rows) ⊕ worker registry rows
  const census = (hands: CensusHand[], seatRows: RegistryWorkerRow[], panes: PaneRow[] | null, registry: RegistryFacts[]) =>
    buildWorkerCensus({ hands, registry, policy: loadWorkerProfilePolicy(), census: null, now: T0,
      discovery: discoverWorkers({ registry: seatRows, panes, live: new Set(hands.filter(h => h.state !== 'no-pane').map(h => h.seat)), isWorker: () => true }) });

  test('18 VM hands bound on a cloud host, idle 70 min (the pool saw them «no pane») → 18 idle hand rows (vm) · supply idle 18', () => {
    const pool: CensusHand[] = Array.from({ length: 18 }, (_, i) => ({ seat: `HAND-V${i + 1}`, home: 'TC', state: 'no-pane' as const }));
    const seatRows = pool.map((h, i) => ({ address: h.seat, host: 'cloud-a', target: `els:w9:p${i + 1}`, wake: 'els', runtime: 'claude' }));
    const panes = seatRows.map((r, i) => ({ address: `cloud-a:w9:p${i + 1}`, host: 'cloud-a', status: { state: 'IDLE', since: T0 - 70 * 60_000 } }));
    const c = census(pool, seatRows, panes, []);
    const hands = censusHandRows(c, c.policy, new Set(['cloud-a']), T0);
    expect(hands.length).toBe(18);
    expect(hands.every(h => h.status === 'idle' && h.facts.vm === true && h.facts.idleMin === 70)).toBe(true);
    const sup = supplyRow(4, c.kpi, hands);
    expect([sup.status, sup.facts.idle, sup.facts.idleVm, sup.facts.readyPerIdle]).toEqual(['ok', 18, 18, 0.22]);
    const unseen = census(pool, seatRows, null, []);
    expect(censusHandRows(unseen, unseen.policy, new Set(['cloud-a']), T0).map(h => h.status)).toEqual(Array.from({ length: 18 }, () => 'unobserved'));
  });

  test('supply idle = census kpi.idle exactly — local idle · VM idle · working · stalled · ACP harness child idle · one unobserved host', () => {
    const pool: CensusHand[] = [
      { seat: 'HAND-01', home: 'TC', state: 'idle', host: 'mshq', model: 'x-ai/grok-4.1-fast', since: T0 - 30 * 60_000, heartbeatAt: T0 - 60_000, stalled: false },
      { seat: 'HAND-02', home: 'TC', state: 'working', cell: 'LAND-QUEUE-1', host: 'mshq', model: 'gpt-6.1-terra', since: T0 - 5 * 60_000, heartbeatAt: T0 - 60_000, stalled: false },
      { seat: 'HAND-03', home: 'TC', state: 'idle', host: 'mshq', model: 'z-ai/glm-5.3', since: T0 - 90 * 60_000, heartbeatAt: T0 - 90 * 60_000, stalled: true },
      { seat: 'HAND-24', home: 'TC', state: 'no-pane' },
      { seat: 'HAND-40', home: 'TC', state: 'no-pane' },
    ];
    const seatRows: RegistryWorkerRow[] = [
      { address: 'HAND-24', host: 'gcp3', target: 'els:w042/t624/p174', wake: 'els', runtime: 'eln' },
      { address: 'HAND-40', host: 'minih', target: 'els:w060/t640/p400', wake: 'els', runtime: 'eln' },
    ];
    // gcp3 answered · minih did not
    const panes: PaneRow[] = [{ address: 'gcp3:w042/t624/p174', host: 'gcp3', model: 'claude:claude-sonnet-5-5', status: { state: 'IDLE', since: T0 - 50 * 60_000 } }];
    const registry: RegistryFacts[] = [{ id: 'w-acp-idle', kind: 'pane-agent', actualState: 'idle', updatedAt: new Date(T0 - 40 * 60_000).toISOString(), host: null, owner: 'DSP', parent: null,
      capabilitiesJson: '{"fleet":{"driver":"child-harness"},"model":"claude:claude-sonnet-5-5"}' }];
    const c = census(pool, seatRows, panes, registry);
    expect(c.kpi.idle).toBe(3);
    const hands = censusHandRows(c, c.policy, new Set(['gcp3']), T0);
    expect(hands.map(h => `${h.id}=${h.status}`)).toEqual(['HAND-01=idle', 'HAND-02=working', 'HAND-03=stalled', 'HAND-24=idle', 'HAND-40=unobserved']);
    expect(hands.find(h => h.id === 'HAND-24')!.facts).toEqual({ host: 'gcp3', vm: true, brain: 'acp:claude', idleMin: 50 });
    const sup = supplyRow(6, c.kpi, hands);
    expect([sup.facts.idle, sup.facts.idleVm, sup.facts.readyPerIdle]).toEqual([3, 1, 2]);
    expect(supplyRow(6, null, hands).status).toBe('unknown');
  });
});

describe('ladder ② input cut — a clamp the consumers read (expires = undo)', () => {
  test('one step down per fire · floor 1 · the reader returns the lower cap · expiry restores', () => {
    const now = T0;
    expect(writeClamp(root, { stage: 'test', current: 4, step: 1, untilMs: now + 60 * 60_000, why: 'f1', at: at(0) }, now).cap).toBe(3);
    expect(writeClamp(root, { stage: 'test', current: 4, step: 1, untilMs: now + 60 * 60_000, why: 'f2', at: at(1) }, now).cap).toBe(2);
    expect(writeClamp(root, { stage: 'impl', current: 1, step: 1, untilMs: now + 60 * 60_000, why: 'f3', at: at(1) }, now).cap).toBe(1);
    expect(activeClamps(root, now + 5 * 60_000)).toEqual({ test: 2, impl: 1 });
    // the reader returns the lower cap on a floor-1 stage (impl) · the clamp never cuts below the stage floor (test floor = stage-slots.yaml
    // LAND-30-RECEIPT-SUPPLY 12-09 · floor 6 — the old «test 6→2» line pinned the pre-12-09 floor 1)
    expect(withGuardianClamp('impl', { cap: 6, hostOrder: [], why: 'p' }, { stateRoot: root, now: now + 5 * 60_000 })).toEqual({ cap: 1, hostOrder: [], why: 'p · 수호자 입력 줄이기 6→1' });
    expect(withGuardianClamp('test', { cap: 12, hostOrder: [], why: 'p' }, { stateRoot: root, now: now + 5 * 60_000 })!.cap).toBe(liveStageSlotsPolicy().stages.test!.floor);
    expect(withGuardianClamp('impl', { cap: 6, hostOrder: [], why: 'p' }, { stateRoot: root, now: now + 61 * 60_000 })!.cap).toBe(6);
    expect(clampCeilings({ test: 8, review: 4 }, { test: 3 })).toEqual({ test: 3, review: 4 });
  });
});

describe('ladder ③ VM burst — inside the month cap and the per-day count', () => {
  const spend = { estKrw: 100_000, capKrw: 3_000_000, usdKrw: 1400 };
  const rowsOk = (hosts: string[]) => hosts.map(id => ({ kind: 'vm-host', id, owner: null, status: 'ok', facts: {} }));
  test('cheapest ok host · held / leased / failed hosts skipped · over the cap or the day count = refused', () => {
    const cat = cloudCat([['host-a', 1.1], ['host-b', 0.7], ['host-c', 1.3]]);
    const pick = pickBurst({ catalog: cat, leases: [], hostRows: rowsOk(['host-a', 'host-b', 'host-c']), spend, nowMs: T0, policy: { ttlMin: 120, perDayMax: 4 }, requester: 'GUARDIAN' });
    expect(pick).toEqual({ host: 'host-b', rateUsd: 0.7, costKrw: 1960 });
    const heldB = pickBurst({ catalog: cat, leases: [], hostRows: [...rowsOk(['host-a', 'host-c']), { kind: 'vm-host', id: 'host-b', owner: null, status: 'held', facts: {} }], spend, nowMs: T0, policy: { ttlMin: 120, perDayMax: 4 }, requester: 'GUARDIAN' });
    expect('host' in heldB && heldB.host).toBe('host-a');
    expect(pickBurst({ catalog: cat, leases: [], hostRows: rowsOk(['host-b']), spend: { ...spend, estKrw: 2_999_000 }, nowMs: T0, policy: { ttlMin: 120, perDayMax: 4 }, requester: 'GUARDIAN' }))
      .toEqual({ refused: 'budget', why: '이번 달 추정 ₩2999000 + 이 버스트 ₩1960 > 상한 ₩3000000' });
    const four = [1, 2, 3, 4].map(i => lease({ id: `L-g-${i}`, host: 'host-x', state: 'stopped', requester: 'GUARDIAN', requestedAt: at(i) }));
    expect(pickBurst({ catalog: cat, leases: four, hostRows: rowsOk(['host-b']), spend, nowMs: T0 + 10 * 60_000, policy: { ttlMin: 120, perDayMax: 4 }, requester: 'GUARDIAN' })).toEqual({ refused: 'per-day', why: '오늘 수호자 버스트 4/4' });
    expect(pickBurst({ catalog: cat, leases: [], hostRows: rowsOk(['host-b']), spend: { ...spend, capKrw: null }, nowMs: T0, policy: { ttlMin: 120, perDayMax: 4 }, requester: 'GUARDIAN' })).toEqual({ refused: 'budget', why: '월 예산(res-budget.yaml)을 읽지 못함 — 돈은 모르면 켜지 않는다' });
  });
});

describe('swarm — a child Elan past its TTL is reclaimed whatever it did', () => {
  test('running → overdue after TTL + grace · a stopped lease = done', () => {
    recordChild(root, { id: 'vm-burst:L-host-b-1', template: 'vm-burst', host: 'host-b', lease: 'L-host-b-1', startedAt: at(0), ttlMin: 120, spawn: 'pid 1' });
    const live = [lease({ id: 'L-host-b-1', host: 'host-b', state: 'active', requester: 'GUARDIAN' })];
    expect(swarmRows(readSwarm(root), live, T0 + 100 * 60_000, 15)[0]!.status).toBe('running');
    expect(swarmRows(readSwarm(root), live, T0 + 136 * 60_000, 15)[0]!.status).toBe('overdue');
    expect(swarmRows(readSwarm(root), [{ ...live[0]!, state: 'stopped' }], T0 + 136 * 60_000, 15)[0]!.status).toBe('done');
  });
});

describe('resident facet — what the subs do not count', () => {
  test('idle hands past the alarm with ready cells · broken VM hosts · stale drains → demand ⊕ the body\'s own choices', () => {
    const hands = [{ kind: 'hand', id: 'HAND-V1', owner: null, status: 'idle', facts: { idleMin: 70, vm: true } }, { kind: 'hand', id: 'HAND-2', owner: null, status: 'idle', facts: { idleMin: 10, vm: false } }];
    const f = resourceFacet({ hands, supply: { kind: 'supply', id: 'land', owner: null, status: 'ok', facts: { ready: 5 } },
      vmHosts: [{ kind: 'vm-host', id: 'host-a', owner: null, status: 'flapping', facts: { fails: 4 } }, { kind: 'vm-host', id: 'host-gone', owner: null, status: 'absent', facts: { cloud: 'absent' } }],
      vmLeases: [{ kind: 'vm-lease', id: 'L-host-b-1', owner: null, status: 'draining-stale', facts: { host: 'host-b', ageMin: 40, cloud: 'stopped' } }], swarm: [], idleAlarmMin: 60 });
    expect(f.demand).toBe(4);
    expect(f.choices.map(c => `${c.action} ${c.target}`)).toEqual(['assign-proposal supply:land', 'flap-hold host-a', 'catalog-mark host-gone', 'lease-close L-host-b-1']);
  });
});

describe('voice door — OP gets only the first-class lines the agent.yaml names', () => {
  test('the shipped guardian door: reattach / fuel-low / baseline → COS · credentials / money / the ladder card → OP · other seats untouched', () => {
    resetGuardianDef();
    const door = guardianDef({ fresh: true }).compiled!.voice.door!;
    expect(door.to).toBe('COS');
    const front = new Set(['OP']);
    expect(voiceDoorRoute(door, front, 'guardian-reattach:land-graph:2026-12-03', 'OP').to).toBe('COS');
    expect(voiceDoorRoute(door, front, 'guardian-fuel:codex:team:2026-12-03T02', 'OP').to).toBe('COS');
    expect(voiceDoorRoute(door, front, 'guardian-case:baseline:host-a:x', 'OP').to).toBe('COS');
    expect(voiceDoorRoute(door, front, 'guardian-vm-cred:host-c:2026-12-03', 'OP').to).toBe('OP');
    expect(voiceDoorRoute(door, front, 'guardian-expose:logs:9', 'OP').to).toBe('OP');
    expect(voiceDoorRoute(door, front, 'fire:guardian:host:host-a@2026-12-03T02:00:00.000Z:card', 'OP').to).toBe('OP');
    expect(voiceDoorRoute(door, front, 'guardian-reattach:x', 'DSP').to).toBe('DSP');
    const sent: Array<[string, string]> = [];
    const post = withVoiceDoor(door, ['OP'], (k, to, b) => { sent.push([to, b]); return sent.length; });
    post('guardian-reattach:x', 'OP', 'body');
    expect(sent).toEqual([['COS', '[→ COS 문 · 원래 OP] body']]);
    expect(readFileSync(join(import.meta.dir, '../../../graphs/policies/vm-organs.yaml'), 'utf8').includes('start_failure')).toBe(true);
  });
});
