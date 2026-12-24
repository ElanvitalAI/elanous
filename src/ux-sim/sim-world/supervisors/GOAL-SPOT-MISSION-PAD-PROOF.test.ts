import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODEX_LEASE_REMOTE_DIR, padMirrorProbe } from '../../../secret/codex-cli-mirror.js';
import { acceptSpotSignal, spotDrain } from '../../../worker/spot-park.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { nodeCheckpoint, nodeExecution, nodeHarvest, nodePlace,
  readCheckpointState, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionParkScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { git, rig } from '../fleet/spot-edge-conductor.js';
import { makeWorld } from '../fleet/spot-work-checkpoint.js';

const ready = 'brain_mirror=ready\nbrain_login=ok';

test('GOAL-SPOT-MISSION-PAD-PROOF · busy local, spot before fixed, interruption resumes both dirty trees once', () => {
  const root = mkdtempSync(join(tmpdir(), 'pads-'));
  try {
    const w = makeWorld(root);
    const markets = ['local', 'fixed', 'spot'] as const;
    const hosts = markets.map(() => crypto.randomUUID().toString());
    const [local, fixed, spot] = hosts as [string, string, string];
    const ids = ['WORK-A', 'WORK-B'];
    const now = new Date('2026-12-21T00:00:00Z'), end = new Date(+now + 120_000);
    const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd()));
    const io = { policy: checkpoint, storeAbs: join(root, 'store'), objectsFromAbs: w.hq, remoteRepo: '',
      url: (h: string) => h === spot ? w.spot : w.next };
    const drain = (h: string) => spotDrain(root, h);
    const launches: string[] = [], resumed: string[] = [], cancelled: string[] = [], probes: string[] = [];
    const world = hosts.map(h => ({ ...missionFact(h, +now, h === spot), paid: h !== local, load1: h === local ? 64 : 0 }));
    const c = rig(join(root, 'fleet'), ids[0]!, h => h === spot, {
      market: h => markets[hosts.indexOf(h)],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 32, load1: hostname === local ? 64 : 0 }),
      missionAvailable: h => missionPad(world.find(f => f.host === h), false, null, +now),
      resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +now, root,
        { facts: world, evidence: world, slots: null }, { event() {} }, bodies),
      hosts: (_purpose, request) => request ? gatePlacement(+now, { event() {} }, root,
        { facts: world, evidence: world, slots: null })({ ...request, purpose: 'ta-launch', kind: 'fleet-batch',
          action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : hosts,
      launchMission: (h, _batch, _text, _agent, _pr, _guard, branch) => {
        launches.push(h);
        if (branch) resumed.push(branch);
        return { ok: true };
      },
      readMission: (h, batch) => { probes.push(h); return { status: 'running', id: batch }; },
      drain, goingAway: h => drain(h)?.signal === 'interrupt',
      parkMission: (_host, _batch, id) => {
        writeFileSync(join(w.spot, 'dirty'), id);
        execFileSync('sh', ['-c', missionParkScript(id, checkpoint, true)], { cwd: w.spot });
        return true;
      },
      cancelMission: (_h, batch) => { cancelled.push(batch); return true; },
      fetchCheckpoints: h => liveFetchCheckpoints(h, io), seedResume: (h, ck) => liveSeedResume(h, ck, io),
    }, checkpoint);
    c.hosts = hosts;
    const d = c.d(now);
    const ledger = readLedger(d);
    for (const id of ids) ledger.goals[id] = { ...ledger.goals[ids[0]!]!, id, missionAgent: 'codex' };
    writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(ledger));
    nodeExecution(d);
    expect(nodePlace(d)).toMatchObject({ outcome: 'placed', goals: 2 });
    expect(launches).toEqual([spot, spot]);
    // HEAL supplied the mirror evidence; placement performs no private repair probe.
    const tick = { ...c.d(end), runId: 'park' };
    acceptSpotSignal(root, spot, 'interrupt', end.toISOString(), +now, () => {}, () => nodeCheckpoint(tick));
    nodeCheckpoint(tick);
    expect(cancelled).toHaveLength(2);
    expect(launches).toEqual([spot, spot, fixed, fixed]);
    expect(probes).toEqual(launches);
    const state = readCheckpointState(tick);
    expect(state.safety).toMatchObject({ lost_work: 0, missing: [] });
    for (const id of ids) {
      const branch = state.goals[id]!.branch!;
      expect(resumed).toContain(branch);
      expect(git(w.next, ['show', branch + ':dirty'])).toBe(id);
      expect(readLedger(tick).goals[id]).toMatchObject({ host: fixed, status: 'placed', attempts: ledger.goals[id]!.attempts });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('A missing receipt reserves the goal without reporting success until harvest confirms running', () => {
  const root = mkdtempSync(join(tmpdir(), 'receipt-'));
  try {
    let confirmed = false, calls = 0;
    const c = rig(join(root, 'fleet'), 'WORK', () => false, {
      missionAvailable: () => ({ door: 'native', why: 'ready' }),
      launchMission: () => { calls++; return { ok: true }; },
      readMission: () => ({ status: 'running', id: confirmed ? 'receipt' : undefined }),
    });
    c.hosts = [crypto.randomUUID()];
    const d = c.d(new Date('2026-12-21T00:00:00Z'));
    nodeExecution(d);
    expect(nodePlace(d).outcome).toBe('none');
    nodePlace(d);
    const reports = () => readFileSync(join(c.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"kind":"placed"'));
    expect(reports()).toHaveLength(0);
    confirmed = true;
    nodeHarvest(d);
    nodeHarvest(d);
    expect(calls).toBe(1);
    expect(reports()).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Missing mission bundle evidence refuses a native mission', () => {
  const now = Date.now();
  const fact = missionFact(crypto.randomUUID(), now);
  for (const missing of ['eln_version', 'gh_auth', 'work_tree', 'codex_mirror']) {
    const capability = { ...(fact.capability as Record<string, unknown>) };
    delete capability[missing];
    expect(missionPad({ ...fact, capability }, false, null, now).door).toBe('none');
  }
});

test('READY-GH-OR-HARVEST · a login or the HQ harvest path opens the mission pad, neither closes it', () => {
  const now = Date.now();
  const fact = missionFact(crypto.randomUUID(), now);
  const door = (gh: boolean, harvest: boolean, drop?: string) => {
    const passed = [...fact.readiness!.passed!.filter(id => id !== 'gh_auth' && id !== drop), ...(gh ? ['gh_auth'] : []), ...(harvest ? ['hq_harvest'] : [])];
    const readiness = { ...fact.readiness!, passed };
    return missionPad({ ...fact, readiness, capability: healMeasurements(readiness, null) }, false, null, now).door;
  };
  expect([door(true, false), door(false, true), door(false, false), door(false, true, 'codex_mirror')])
    .toEqual(['native', 'native', 'none', 'none']);
});

test('The remote pad probe rejects an otherwise live OAuth lease and never prints access data', () => {
  const root = mkdtempSync(join(tmpdir(), 'pad-login-'));
  try {
    const dir = join(root, CODEX_LEASE_REMOTE_DIR);
    const home = join(dir, 'codex-default');
    mkdirSync(home, { recursive: true });
    const access = crypto.randomUUID();
    const issuedAt = Date.now(), expiresAt = issuedAt + 60_000;
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access } }));
    writeFileSync(join(root, 'codex'), '#!/bin/sh\ntest -f "$CODEX_HOME/auth.json"', { mode: 0o700 });
    const probe = (lease?: object) => {
      const entry = { source: 'mirror', codexHome: home, lease, tokens: { accessToken: access, expiresAt } };
      writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers: { 'openai-codex': entry } }));
      return execFileSync('sh', ['-c', padMirrorProbe], { encoding: 'utf8', env: { HOME: root, PATH: root + ':' + process.env.PATH } }).trim();
    };
    expect(probe({ kind: 'oauth', provider: 'codex', leaseId: 'fixture', owner: 'fixture', issuedAt, expiresAt })).toBe('brain_mirror=invalid\nbrain_lease=unverified');
    expect(probe()).toBe('brain_mirror=ready\nbrain_lease=none\nbrain_login=ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
