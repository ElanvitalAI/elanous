// 12-22 14:14-14:37: 21 main checks found no host while an idle fixed gate (load 1.2 of 8) stood by, and no one was told.
// Real main verifier ⊕ real world ledger, guardian policy and placement; the check itself is stopped before it can reach a host.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { mainVerifier } from '../../../land-graph/train/live.js';
import { mainStatus, watchMainStatus } from '../../../land-graph/train/main-status.js';
import { createBody } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';

let root = '';
const keys = ['RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const;
const saved = keys.map(k => process.env[k]);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'main-seat-'));
  process.env.RESOURCE_FACTS_LEDGER = join(root, 'world.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
  resetResourceFactsCache();
});
afterEach(() => {
  keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  resetResourceFactsCache();
  rmSync(root, { recursive: true, force: true });
});

const HEAD = 'a'.repeat(40);
/** Three gate machines: a local one, and two fixed machines whose paid approval is only in the guardian's policy file. */
function world(load: Record<'local' | 'fixed-a' | 'fixed-b', number>, approved = true, o: { rolesInRow?: boolean; room?: Partial<Record<string, 'less' | 'stop'>> } = {}) {
  const at = new Date().toISOString();
  recordWorldEvents(Object.entries(load).map(([host, load1]) => {
    const f = missionFact(host, Date.now(), false);
    const readiness = { ...f.readiness!, passed: [...(f.readiness?.passed ?? []), 'bun', 'node', 'git', 'repo', 'node_modules', 'ssh', 'tailnet', 'disk', 'memory', 'clock',
      'gate_mirror', 'build_smoke', 'userns', 'tsc_slot', 'root_disk', 'root_scratch', 'data_disk', 'unheld', 'gate_role', 'gate_runtime', 'tailnet_name', 'hq_harvest', 'brain_auth'] };
    return { event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host,
      meta: { ...(o.rolesInRow === false && host !== 'local' ? {} : { roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard'] }),
        ...(o.room?.[host] ? { roomHold: { stage: o.room[host], stops: ['tsc', 'pregate'], until: new Date(Date.now() + 3_600_000).toISOString(), why: 'disk 96 GB free, line 100' } } : {}), paid: host !== 'local', health: 'healthy', ncpu: 8, load1, factsAt: at,
        memAvailGb: 58, diskFreeMb: 120_000, readiness, capability: f.capability } } };
  }), process.env.RESOURCE_FACTS_LEDGER!);
  writeFileSync(process.env.RESOURCE_FACTS_POLICY!, JSON.stringify({ hosts: Object.fromEntries(['fixed-a', 'fixed-b'].map(h => [h, { paid: true, paidApproved: approved, preemptible: false, ...(o.rolesInRow === false ? { roles: ['gate', 'test-shard'] } : {}) }])) }));
  resetResourceFactsCache();
}
async function seat() {
  await mainVerifier(root, [], process.cwd()).check(HEAD, 1);
  const events = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return events.filter((e: { ev: string; kind: string }) => e.ev === 'placement' && e.kind === 'ratchet').at(-1);
}

test('an idle approved fixed gate takes the main check while the local gate is overloaded', async () => {
  world({ local: 40, 'fixed-a': 12, 'fixed-b': 1 });
  expect(await seat()).toMatchObject({ chosen: 'fixed-b' });
});

test('with every gate overloaded the main check still gets the least loaded one, and other work keeps being refused', async () => {
  world({ local: 40, 'fixed-a': 12, 'fixed-b': 20 });
  expect(await seat()).toMatchObject({ chosen: 'fixed-a' });
  expect(gatePlacement(Date.now(), { event() {} }, root)({ kind: 'ratchet', purpose: 'tsc', action: 'test-shard',
    candidates: ['local', 'fixed-a', 'fixed-b'].map(host => ({ host })) })).toEqual([]);
});

test('a paid machine nobody approved is never used', async () => {
  world({ local: 40, 'fixed-a': 1, 'fixed-b': 1 }, false);
  expect(await seat()).toMatchObject({ chosen: 'local' });
});

// 12-23 23:48-00:33: main had no host for 45 minutes. Four gates were short of room and the other 22 were never asked.
test('a gate whose role is only in the guardian policy takes the main check when the others may take nothing', async () => {
  world({ local: 1, 'fixed-a': 2, 'fixed-b': 1 }, true, { rolesInRow: false, room: { local: 'stop' } });
  expect(await seat()).toMatchObject({ chosen: 'fixed-b' });
});

test('a host asked to take less work still takes the main check, and refuses other checks', async () => {
  world({ local: 1, 'fixed-a': 1, 'fixed-b': 1 }, true, { room: { local: 'less', 'fixed-a': 'stop', 'fixed-b': 'stop' } });
  expect(await seat()).toMatchObject({ chosen: 'local' });
  expect(gatePlacement(Date.now(), { event() {} }, root)({ kind: 'ratchet', purpose: 'tsc', action: 'test-shard', candidates: [{ host: 'local' }] })).toEqual([]);
});

test('a host told to stop never takes the main check', async () => {
  world({ local: 1, 'fixed-a': 1, 'fixed-b': 1 }, true, { room: { local: 'stop', 'fixed-a': 'stop', 'fixed-b': 'stop' } });
  expect(await seat()).toMatchObject({ chosen: null });
});

test('no new GREEN for 20 minutes is told to OP once an hour, although the tip keeps moving', async () => {
  const start = Date.parse('2026-12-22T05:14:23Z');
  writeJsonAtomic(mainRedStatePath(root), { status: 'green', head: HEAD, checkedAt: new Date(start).toISOString(), failingChecks: [] });
  const letters: string[] = [];
  const keys = new Set<string>();
  const card = readGraphBody('silence-watch-agent').card;
  const at = async (min: number) => {
    const now = new Date(start + min * 60_000);
    const tip = min.toString(16).padStart(40, '0');
    const post = (key: string, to: string, text: string) => {
      if (keys.has(key)) return null;
      keys.add(key); letters.push(`${min} ${to} ${text}`);
      return keys.size;
    };
    const body = createBody({ stateRoot: root, card }, { overdue: () => [], readers: () => new Map(), stalled: () => [], ring: () => false,
      mainRed: () => watchMainStatus(root, now, tip), refreshMain: async () => {}, post });
    await tickAgent(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat() {}, speak() {}, llm: null }, now);
    return mainStatus(root, now, tip);
  };
  expect((await at(15)).movedGreen).toBeTrue();
  expect(letters).toEqual([]);
  expect((await at(21)).movedGreen).toBeFalse();
  await at(25); await at(40);
  expect(letters).toEqual([`21 OP 🚨 No new GREEN main for 21 min (last ${HEAD.slice(0, 12)}). Landing and installs wait for it.`]);
  await at(61);
  expect(letters).toHaveLength(2);
  const breaches = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').filter(l => l.includes('main_status_stale'));
  expect(breaches).toHaveLength(1);
});
