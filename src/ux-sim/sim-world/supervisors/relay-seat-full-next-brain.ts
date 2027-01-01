// RELAY-SEAT-FULL-NEXT-BRAIN: the real placement with the real brain door, in a world whose HQ relay seats are taken.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord } from '../../../secret/static-lease.js';
import { liveBrainDoor, thisHost } from '../../../kit/brain-door/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveDeps, loadFleetConductorPolicy, nodePlace, readLedger, type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import type { SimWorldScenario } from '../types.js';
import { BACKENDS, makeDoor } from './FAILED-GOAL-NEXT-BRAIN.js';

const now = new Date('2026-12-22T01:30:00Z'), at = now.toISOString(), HOST = 'worker', URL = 'http://127.0.0.1:1';
// A child harness takes one of the shared sessions nobody has to name; Claude's are taken by name only (mix.yaml hq_relay.order).
const SHARED = [BACKENDS[0]!, { id: 'codex', provider: 'codex', route: 'terra' }] as const;
type World = { readonly full: readonly string[]; readonly gateway?: boolean; readonly native?: boolean; readonly path: 'mission' | 'capsule'; readonly goals: Readonly<Record<string, Partial<GoalRow>>> };

/** What the live capsule pick reads on HQ, in this world only: the host is a rented one, it holds the relay key, and HQ serves with two logins. */
function liveWorld<T>(root: string, run: (pin: ConductorPorts['accountPin']) => T): T {
  const keep = Object.fromEntries(['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER'].map(k => [k, process.env[k]])), config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  mkdirSync(root, { recursive: true });
  const facts = join(root, 'facts.jsonl'), today = new Date().toISOString();
  writeFileSync(facts, `${JSON.stringify({ event: 'world-actor', at: today, by: 'GUARDIAN', actor: { id: `host:${HOST}`, kind: 'host', mode: 'owner', registered: true, host: HOST, meta: { preemptible: true, roles: ['hand'], health: 'ready' } } })}\n`);
  Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root), RESOURCE_FACTS_LEDGER: facts }); setElanousConfigDir(root); resetResourceFactsCache();
  try {
    writeRelayUrl(URL);
    writeStaticLeaseRecord(root, { format: STATIC_LEASE_RECORD_FORMAT, kind: 'static', leaseId: 'fixture-lease', id: 'brain-relay', envName: 'ELANOUS_BRAIN_RELAY_TOKEN', cacheName: 'fixture-cache', target: HOST, targetType: 'host', fingerprint8: 'fixture', issuedAt: today, expiresAt: '2099-01-01T00:00:00Z', ttlMs: 1 });
    for (const b of [...BACKENDS, ...SHARED]) liveBrainDoor().signin(thisHost(), b.provider, true, 'sim');
    return run(liveDeps({ input: { vars: { stateRoot: root, seatState: root } } } as never).ports.accountPin);
  } finally {
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, source);
    resetResourceFactsCache();
  }
}

/** One tick → goal → the relay backend it sits on (`direct` = it needs no seat) · a goal that is not in the answer still waits. */
function tick(root: string, w: World): { placed: Record<string, string>; waits: string[] } {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goals = Object.fromEntries(Object.entries(w.goals).map(([id, more]) => [id, { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Edit.', ...more } as GoalRow]));
  const batches = Object.fromEntries(w.full.map((relayBackend): [string, BatchRow] => [`old-${relayBackend}`, { id: `old-${relayBackend}`, host: 'elsewhere', goals: [], at, state: 'placed', account: null, executionPath: 'mission', missionDoor: 'relay', hostClass: 'local', relayBackend }]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
  const paths = { implement: w.path };
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: paths, spot: paths }, limited: {} }));
  const loaded = loadFleetConductorPolicy();
  const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, forcedCapsule: w.path === 'capsule' /* without a share to try and without this no capsule is placed at all */, missionRelay: true } };
  const door = makeDoor(root, +now, Date.parse('2026-12-26T21:58:00Z'));
  const live = (accountPin: ConductorPorts['accountPin']) => {
  const ports = {
    prView: () => null, hosts: () => [HOST], gateway: () => w.gateway === true, preemptible: () => w.path === 'capsule',
    relaySeats: () => ({ errors: [], policy: { ...RELAY_OFF, enabled: true, order: (w.path === 'capsule' ? SHARED : BACKENDS).map(b => b.id), backends: Object.fromEntries((w.path === 'capsule' ? SHARED : BACKENDS).map(b => [b.id, { id: b.id, route: b.id, payer: b.id, enabled: true, maxSessions: 1 }])) } }),
    missionAvailable: () => ({ door: w.native ? 'native' : 'relay', why: 'sim' }),
    relayDoor: () => ({ door: 'relay', why: 'sim' }), prepareRelayMission: () => ({ ok: true, url: URL }),
    missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay }, ask),
    accountPin,
    launch: () => ({ ok: true, detail: 'started' }), launchMission: () => ({ ok: true, id: 'sim-mission' }), readMission: () => ({ status: 'running', id: 'sim-mission' }),
  } as Partial<ConductorPorts> as ConductorPorts;
  const d: ConductorDeps = { dir, now, policy, ports, runId: 'sim' };
  nodePlace(d);
  return readLedger(d);
  };
  const l = liveWorld(root, live);
  const placed = Object.fromEntries(Object.values(l.batches).filter(b => !b.id.startsWith('old-')).flatMap(b => b.goals.map(g => [g, b.relayBackend ?? 'direct'])));
  return { placed, waits: Object.values(l.goals).filter(g => g.status === 'verified' && g.brainWait?.why.includes('relay seats')).map(g => g.id) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-SEAT-FULL-NEXT-BRAIN',
  title: 'A brain with no free relay seat is passed over, and a goal that finds none waits alone',
  async run(ctx) {
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const one = { A: {} }, all = BACKENDS.map(b => b.id), root = (name: string) => join(ctx.universeRoot, name);
      const got = {
        free: tick(root('free'), { full: [], gateway: true, path: 'mission', goals: one }),
        gateway: tick(root('gateway'), { full: ['agy'], gateway: true, path: 'mission', goals: one }),
        relayHost: tick(root('relay-host'), { full: ['agy'], path: 'mission', goals: one }),
        capsule: tick(root('capsule'), { full: ['agy'], native: true, path: 'capsule', goals: one }),
        // Both seats taken: A waits, and B, which its host can run by itself, goes in the same tick.
        behind: tick(root('behind'), { full: SHARED.map(b => b.id), native: true, path: 'capsule', goals: { A: {}, B: { missionAgent: 'agy' } } }),
        // Another brain has a seat, only A cannot use it (A names a security class, which that brain never gets): B still thinks there.
        narrow: tick(root('narrow'), { full: ['claude'], path: 'mission', goals: { A: { contract: { core: [{ security4: 'authz' }] } } as unknown as Partial<GoalRow>, B: {} } }),
        gatewayFull: tick(root('gateway-full'), { full: all, gateway: true, path: 'mission', goals: one }),
      };
      ctx.recorder.event('relay-seat-full', got);
      const want: typeof got = {
        free: { placed: { A: 'agy' }, waits: [] }, gateway: { placed: { A: 'claude' }, waits: [] }, relayHost: { placed: { A: 'claude' }, waits: [] },
        capsule: { placed: { A: 'codex' }, waits: [] }, behind: { placed: { B: 'direct' }, waits: ['A'] }, narrow: { placed: { B: 'agy' }, waits: ['A'] }, gatewayFull: { placed: {}, waits: ['A'] },
      };
      const failed = (Object.keys(want) as (keyof typeof want)[]).filter(k => JSON.stringify(got[k]) !== JSON.stringify(want[k]));
      return failed.length ? { ok: false, diff: failed.map(k => `${k}: ${JSON.stringify(got[k])}`).join(' · ') } : { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
