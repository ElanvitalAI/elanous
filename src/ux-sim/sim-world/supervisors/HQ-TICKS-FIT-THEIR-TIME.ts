// HQ-TICKS-FIT-THEIR-TIME: Regular HQ jobs fit their time — reuse fresh GUARDIAN disk readings,
// stop refused contract-cell tries, report stale fed snapshots with what was last seen, ignore
// stopped council windows, and save room measurements + holds before slow clean-up.
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { topBlockerLinesOf } from '../../../fed-observe/fed-observe-cli.js';
import { loadRoomPolicy, roomTick } from '../../../guardian/host-room.js';
import { yellowMachineMailCells } from '../../../kit/elan-organ/act-doors.js';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { liveHostSpreadPolicy } from '../../../kit/resource-facts/host-spread.js';
import { diskFactYoung, filterRoutable, hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import {
  listFires,
  openTriggerRegistry,
  readTriggerDecl,
  registerTrigger,
  retireTrigger,
  reviveTrigger,
  tickTriggers,
} from '../../../loops/trigger-registry.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const KB = 2 ** 20; // not-policy: KB per GB for parseRoom

function makeFacts(hosts: readonly HostFact[], resolvedAt: string): ResourceFacts {
  return {
    hosts,
    warmPoolQuotas: {},
    accounts: [],
    accountNames: {},
    review: { primary: 'terra', fallback: 'grok', fallbackAfterFailures: 2, fallbackMaxUsedPercent: 70, forbidden: ['glm'], also: [], fallbackWhenPrimaryUnavailable: true },
    llm: { alarmTo: 'OP', routes: {}, uses: {} },
    caps: { accountCap: 0.95, fuelLow: 0.9, grokWeeklyExhaustedPercent: 70, claudeSwitchPercent: 85, codexDefaultCapPercent: 95 },
    expiries: {},
    retryHosts: [],
    creditAccounts: {},
    resolvedAt,
    sources: ['ledger'],
    warnings: [],
    retiredHosts: [],
  };
}

function hostFact(host: string, partial: Partial<HostFact> = {}): HostFact {
  return {
    host,
    roles: ['test', 'gate', 'review', 'hand'],
    paid: false,
    paidApproved: false,
    hq: false,
    health: 'healthy',
    priority: 1,
    ncpu: 16,
    note: null,
    source: 'ledger',
    ...partial,
  };
}

async function runProof(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, `hq-ticks-seed-${ctx.seed}`);
  mkdirSync(root, { recursive: true });

  // 1. C1 / U1: Regular jobs reuse GUARDIAN's recent disk reading (< diskFactMaxAgeMin = 15m) without ssh.
  const policy = liveHostSpreadPolicy();
  assert.equal(policy.diskFactMaxAgeMin, 15, 'pregate-host-spread.yaml must keep disk_fact_max_age_min=15');

  const nowMs = Date.now();
  const at = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  const youngHost = `sim-s${ctx.seed}-young`;
  const youngFullHost = `sim-s${ctx.seed}-young-full`;
  const oldHost = `sim-s${ctx.seed}-old`;
  const aheadHost = `sim-s${ctx.seed}-ahead`;
  const undatedHost = `sim-s${ctx.seed}-undated`;

  const facts = makeFacts([
    hostFact(youngHost, { factsAt: at(3), diskFreeMb: 90_000 }),
    hostFact(youngFullHost, { factsAt: at(3), diskFreeMb: 9_000 }),
    hostFact(oldHost, { factsAt: at(16), diskFreeMb: 9_000 }),
    hostFact(aheadHost, { factsAt: at(-5), diskFreeMb: 90_000 }),
    hostFact(undatedHost, { diskFreeMb: 90_000 }),
  ], at(0));

  const asked: string[] = [];
  const probe = (host: string): HostProbe => {
    asked.push(host);
    return { host, reachable: true, load1: 1, ncpu: 8, diskFreeMb: 90_000 };
  };

  const routed = hostsFor('pregate', { facts, nowMs, capacity: null, probe }).sort();
  assert.deepEqual(
    [routed, asked],
    [[aheadHost, oldHost, undatedHost, youngHost].sort(), [oldHost, aheadHost, undatedHost]],
    'hostsFor(pregate) must reuse young disk facts without probing and only probe stale/future/undated hosts',
  );

  const filterAsked: string[] = [];
  const filtered = filterRoutable([youngHost, youngFullHost, oldHost], 'pregate', facts, (host: string) => {
    filterAsked.push(host);
    return { host, reachable: true, load1: 1, ncpu: 8, diskFreeMb: 90_000 };
  });
  assert.deepEqual(
    [filtered, filterAsked],
    [[youngHost, oldHost], [oldHost]],
    'filterRoutable(pregate) must reuse young disk facts without probing',
  );
  assert.deepEqual(
    [diskFactYoung({ factsAt: at(0) }, 0, nowMs), diskFactYoung({ factsAt: at(0) }, 15, nowMs), diskFactYoung({ factsAt: at(15) }, 15, nowMs)],
    [false, true, false],
    'diskFactYoung boundary check (0, <15, ==15)',
  );

  // 2. C1: Even if the slow clean-up pass is cut off, roomTick has already saved the measured reading and roomHold.
  const healRoot = join(root, 'heal');
  const ledger = join(healRoot, 'events.jsonl');
  mkdirSync(healRoot, { recursive: true });
  const shortHost = `sim-s${ctx.seed}-room-short`;
  recordWorldEventsWith(ledger, () => [{
    event: 'world-actor' as const,
    at: at(0),
    by: 'sim',
    actor: {
      id: `host:${shortHost}`,
      kind: 'host' as const,
      mode: 'owner' as const,
      host: shortHost,
      meta: { health: 'healthy', paid: true, paidApproved: true, ncpu: 16, tags: ['role:gate', 'cloud:aws'] },
    },
  }]);
  const roomHosts = [{ host: shortHost, roles: ['gate'], state: 'active', health: 'healthy', hq: false, paid: true, paidApproved: true, ncpu: 16, priority: 1, note: null, source: 'ledger' as const }] as unknown as readonly HostFact[];
  const roomJsonPath = join(healRoot, 'loop-agents/heal/room.json');
  let savedBeforeSlowCleanUp = false;
  let holdRecordedBeforeSlowCleanUp = false;
  await roomTick(healRoot, {
    hosts: roomHosts,
    ledger,
    now: () => new Date(nowMs),
    policy: { ...loadRoomPolicy(), clean: 1, clean_host: '*' },
    hqHost: 'sim-hq',
    ssh: async (_host, script) => {
      if (script.includes('hand workspace gc')) {
        savedBeforeSlowCleanUp = existsSync(roomJsonPath)
          && JSON.parse(readFileSync(roomJsonPath, 'utf8')).hosts?.[shortHost]?.reading?.freeGb === 18;
        holdRecordedBeforeSlowCleanUp = foldWorld(readResourceLedger(ledger), new Date(nowMs))
          .actors.some(a => a.host === shortHost && a.meta.roomHold);
        throw new Error('cut-before-slow-cleanup');
      }
      return {
        status: 0,
        stdout: [`FREE ${18 * KB}`, `AVAIL ${16 * KB}`, `TOTAL ${250 * KB}`, `RAM ${64 * KB}`, `SWAP ${0}`].join('\n'),
        stderr: '',
        startMs: nowMs,
        endMs: nowMs,
      };
    },
  });
  assert.equal(savedBeforeSlowCleanUp, true, 'room.json must be saved before the slow clean-up pass');
  assert.equal(holdRecordedBeforeSlowCleanUp, true, 'roomHold must be recorded in ledger before slow clean-up');
  assert.equal(existsSync(roomJsonPath), true, 'room.json must remain after slow clean-up is cut off');
  const savedRoom = JSON.parse(readFileSync(roomJsonPath, 'utf8'));
  assert.equal(savedRoom.hosts?.[shortHost]?.reading?.freeGb, 18, 'saved room.json must preserve measured freeGb');

  // 3. C1 / U1: TC machine-mail drain skips contract cells that only the judge can close.
  const mailRoot = join(root, 'mail');
  mkdirSync(join(mailRoot, 'release'), { recursive: true });
  const mailDb = new Database(join(mailRoot, 'release', 'features.sqlite'));
  const contractCell = `TC-MAIL-${ctx.seed}-1`;
  const openCell = `TC-MAIL-${ctx.seed}-3`;
  try {
    mailDb.exec(`
      CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, goal_contract TEXT, PRIMARY KEY(feature_id, version));
    `);
    mailDb.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [contractCell, '[LAND-GRAPH mail#1] incident', 'TC', at(10)]);
    mailDb.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [openCell, '[RUN-DOCTOR mail#3] stalled', 'TC', at(5)]);
    mailDb.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL, ?)', [contractCell, '0.4.25', 'yellow', at(10), 'sim', '{}']);
    mailDb.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL)', [openCell, '0.4.25', 'yellow', at(5), 'sim']);
  } finally {
    mailDb.close();
  }
  const pickedCells = yellowMachineMailCells(mailRoot, 'TC-MAIL-', ['LAND-GRAPH', 'RUN-DOCTOR', 'GRAPH-TRIGGER'], 400).map(c => c.id);
  assert.deepEqual(pickedCells, [openCell], 'yellowMachineMailCells must skip cells with goal_contract');

  // 4. U1: Stale fed snapshot reports what it last saw and when, without FIRST action.
  const staleAt = at(40);
  const blockerLines = topBlockerLinesOf(
    { at: staleAt, top: { kind: 'ready-drought', count: 3, owner: 'op', at: staleAt, route: 'owner', signal: '', ids: [], handler: null, result: null, why: null, recheckAt: staleAt, since: staleAt, routes: {}, candidates: 1 } },
    new Date(nowMs),
    15,
    540,
  );
  assert.ok(blockerLines[0]?.includes('not measured now (stale snapshot'), 'stale snapshot must say not measured now');
  assert.ok(blockerLines[0]?.includes('it read ready-drought ×3 · owner op'), 'stale snapshot must say what it read');
  assert.equal(blockerLines.join(' ').includes('FIRST action'), false, 'stale snapshot must not suggest FIRST action');

  // 5. E1 / U1: Windows while a council was stopped on purpose are not misses; windows after restart are.
  const trigRoot = join(root, 'triggers');
  mkdirSync(trigRoot, { recursive: true });
  const repo = resolve(import.meta.dir, '../../../..');
  const trigDb = openTriggerRegistry(trigRoot);
  try {
    const trigNow = new Date('2027-01-04T01:23:00Z');
    const council = readTriggerDecl('graphs/triggers/capacity-council.yaml', repo);
    const ordinary = readTriggerDecl('graphs/triggers/pr-triage.yaml', repo);
    const cards: { to: string; body: string }[] = [];
    const starts: string[] = [];
    const deps = tickDeps({
      now: () => trigNow,
      hqGate: null,
      isolate: null,
      postCard: async (to, body) => { cards.push({ to, body }); return 'posted'; },
      launcher: {
        root: repo,
        timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
        load: () => ({ load1: 8, ncpu: 8 }),
        alive: () => true,
        stop: () => 'stopped',
        ledgerStatus: () => 'running',
        async start(row) {
          starts.push(row.graphId);
          return { pid: 1000 + starts.length, pidStartedAt: trigNow.toISOString() };
        },
      },
    }, repo, trigRoot);
    deps.tickShort = undefined;
    deps.tickLimit = 7;
    deps.vars.seatState = trigRoot;
    deps.tickStages = new Map();

    for (let i = 0; i < 7; i++) {
      const graphId = `ordinary-${i}`;
      registerTrigger(trigDb, { ...ordinary, graphId, cron: council.cron, condition: undefined }, { now: trigNow, packageRoot: repo });
      await tickTriggers(trigDb, deps, { only: graphId });
    }
    registerTrigger(trigDb, council, { now: trigNow, packageRoot: repo });
    await tickTriggers(trigDb, deps, { only: council.graphId });
    retireTrigger(trigDb, council.graphId, trigNow);
    trigNow.setUTCHours(4, 30);
    reviveTrigger(trigDb, council.graphId, trigNow);
    const alarms = () => cards.filter(c => c.body.includes('[Council incident]')).length;
    trigNow.setUTCHours(5, 23);
    await tickTriggers(trigDb, deps, { only: council.graphId });
    assert.deepEqual(
      [listFires(trigDb, council.graphId).map(f => f.status), alarms()],
      [['retry-wait', 'retry-wait'], 0],
      'windows before council restart must not raise incident alarms',
    );
    trigNow.setUTCHours(6);
    await tickTriggers(trigDb, deps, { only: council.graphId });
    await tickTriggers(trigDb, deps, { only: council.graphId });
    assert.equal(alarms(), 2, 'two missed windows after council restart must raise incident alarms');
    assert.equal(tickLoadPolicy().council.missed > 0, true, 'council missed threshold should be positive');
  } finally {
    trigDb.close();
    rmSync(dirname(join(trigRoot, 'sentinel')), { recursive: true, force: true });
    utimesSync(root, new Date(nowMs), new Date(nowMs));
  }

  ctx.recorder.event('hq-ticks-fit-their-time', {
    seed: ctx.seed,
    routed,
    asked,
    filtered,
    filterAsked,
    savedFreeGb: savedRoom.hosts?.[shortHost]?.reading?.freeGb,
    pickedCells,
    blockerLine: blockerLines[0],
  });
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-TICKS-FIT-THEIR-TIME',
  title: 'Regular HQ jobs reuse fresh readings, stop refused tries, and save before slow work',
  async run(ctx) {
    try {
      return await runProof(ctx);
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
