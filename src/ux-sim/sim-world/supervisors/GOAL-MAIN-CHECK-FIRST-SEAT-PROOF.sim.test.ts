// 12-22 14:14-14:37: 21 main checks found no host while an idle fixed gate (load 1.2 of 8) stood by, and no one was told.
// Real main verifier ⊕ real world ledger, guardian policy and placement; the check itself is stopped before it can reach a host.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { takeHostSeat } from '../../../kit/resource-facts/host-seat.js';
import { newWorkHold } from '../../../kit/resource-facts/route.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { livePaths, loadLandTrainPolicyFile, mainVerifier, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy as parseLandTrainPolicyText } from '../../../land-graph/train/plan.js';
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
async function seats(): Promise<{ chosen: string | null }[]> {
  await mainVerifier(root, [], process.cwd()).check(HEAD, 1);
  const events = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return events.filter((e: { ev: string; kind: string }) => e.ev === 'placement' && e.kind === 'ratchet');
}
/** The first server that was given the check: after a result without a measurement the verifier asks again, and the servers it asked are then left out. */
async function seat() {
  const all = await seats();
  return all.find(e => e.chosen !== null) ?? all.at(-1);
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
  const all = await seats();
  expect(all[0]).toMatchObject({ chosen: 'local' });
  // Not by a later try either.
  expect(all.map(e => e.chosen).filter(host => host !== null && host !== 'local')).toEqual([]);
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
  const all = await seats();
  expect(all.length).toBeGreaterThan(0);
  expect(all.filter(e => e.chosen !== null)).toEqual([]);
});

/** The gate with the least load could not measure the last two tips. */
const unmeasured = (host: string) => {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  for (let i = 0; i < 2; i++) appendFileSync(join(root, 'land-graph', 'train.jsonl'), JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt',
    shard: 'ratchet', host, sec: 469, rc: 2, verdict: 'unmeasured', carsKey: '[]' }) + '\n');
};
const runMain = (execute: (args: string[]) => void) => runShard({ ...livePaths(), stateRoot: root, repo: process.cwd(), ledgerFile: join(root, 'land-graph', 'train.jsonl') },
  parseLandTrainPolicyText(loadLandTrainPolicyFile(undefined, root)), 'ratchet', { host: 'local', spot: false }, HEAD, HEAD, [], undefined, undefined,
  { first: true, gates: ['local', 'fixed-a', 'fixed-b'], timeoutMs: 60_000, execute: async (_cmd, args) => { execute(args); return { rc: 2, out: '' }; } });

const hostsOf = (args: string[]) => args[args.indexOf('--hosts') + 1]!;

test('MAIN-CHECK-SEAT: a gate that measured nothing twice in a row goes last, however idle it is', async () => {
  world({ local: 3, 'fixed-a': 2, 'fixed-b': 1 });
  let hosts: string[] = [];
  await runMain(args => { hosts.push(hostsOf(args)); });
  expect(hosts).toEqual(['fixed-b', 'fixed-a', 'local']);
  unmeasured('fixed-b');
  hosts = [];
  await runMain(args => { hosts.push(hostsOf(args)); });
  expect(hosts).toEqual(['fixed-a', 'local', 'fixed-b']);
});

test('MAIN-CHECK-SEAT: the host that measures main takes no new work, the seat follows the check, and everything opens when it ends', async () => {
  world({ local: 3, 'fixed-a': 2, 'fixed-b': 1 });
  const dir = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const all = ['local', 'fixed-a', 'fixed-b'];
  const held = () => all.filter(h => newWorkHold(h)); // the facts stay cached on purpose
  const other = () => gatePlacement(Date.now(), { event() {} }, root)({ kind: 'ratchet', purpose: 'tsc', action: 'test-shard', candidates: [{ host: 'local' }, { host: 'fixed-b' }] });
  try {
    expect(held()).toEqual([]);
    const seen: { on: string; held: string[]; placed: string[]; health?: string }[] = [];
    await runMain(args => { const on = hostsOf(args); seen.push({ on, held: held(), placed: other(), health: resourceFacts().hosts.find(h => h.host === on)?.health }); });
    expect(seen.map(s => [s.on, ...s.held])).toEqual([['fixed-b', 'fixed-b'], ['fixed-a', 'fixed-a'], ['local', 'local']]);
    expect(seen.slice(0, 2).map(s => s.placed)).toEqual([['local'], ['local', 'fixed-b']]); // what other work gets meanwhile: the first host is open again
    expect(seen[2]!.placed).not.toContain('local');
    expect(seen.every(s => s.health === 'healthy')).toBeTrue(); // what runs there is left alone
    expect(held()).toEqual([]);
    // A checker that was killed leaves its row behind. The row ends at the deadline.
    expect(other()).toContain('local');
    takeHostSeat(root, 'main-check', 'local', Date.now() + 1500);
    expect(other()).not.toContain('local');
    await Bun.sleep(1600);
    expect(other()).toContain('local');
    // Two canaries at once and the main check: each run has its own row and gives back only that.
    const leave = [takeHostSeat(root, 'canary', 'local', Date.now() + 60_000), takeHostSeat(root, 'canary', 'fixed-b', Date.now() + 60_000),
      takeHostSeat(root, 'main-check', 'fixed-a', Date.now() + 60_000)];
    expect(held()).toEqual(all);
    leave[1]!();
    expect(held()).toEqual(['local', 'fixed-a']);
    leave.forEach(l => l());
    expect(held()).toEqual([]);
    // One that cannot be written stops nobody.
    rmSync(join(root, 'land-rail'), { recursive: true, force: true });
    writeFileSync(join(root, 'land-rail'), 'not a folder');
    let ran = 0;
    await runMain(() => { ran++; });
    expect(ran).toBe(3);
  } finally { if (dir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = dir; }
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
