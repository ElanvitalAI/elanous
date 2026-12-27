import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { join } from 'node:path';
import { loadElanImplementPolicy } from '../../../kit/elan-implement/index.js';
import { implementHome, liveElanImplementWorld, runElanImplementTick, type BodyDoorPort } from '../../../kit/elan-implement/live.js';
import { loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

/** Only host, PR, board and clock facts are synthetic; the subagent door writes the conductor's own ledger. */
export async function subagentConductorBoundary(root: string, conductorClosed = false) {
  const policy = loadElanImplementPolicy();
  const actor = policy.actors[0]!;
  const now = new Date();
  const home = implementHome(root, actor);
  mkdirSync(home, { recursive: true });
  // Fix both capsule-tier history facts: the successful subagent has all the
  // weight, rather than competing with the harness's live no-history prior.
  writeFileSync(join(home, 'ledger.jsonl'), [
    { at: now.toISOString(), do: 'harvest', body: 'subagent' },
    { at: now.toISOString(), do: 'giveup', body: 'harness-child' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const real = await liveElanImplementWorld(root, actor);
  const refused: BodyDoorPort = { async start() { return { refused: 'test: no capacity' }; }, async observe() { return { state: 'working' }; }, async stop() {} };
  const pr = 1307, cell = `${policy.cellPrefix}${pr}`;
  const world = { ...real, now: () => now,
    board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt: new Date(now.getTime() - (policy.unpulledMin + 1) * 60000).toISOString() }] }),
    openPrs: () => new Map([[pr, { number: pr, head: 'a'.repeat(40), branch: 'test/1307' }]]),
    commitsSince: () => 0, weights: () => Object.fromEntries(policy.brainDoors.map(b => [b, 1])), prescriptions: () => [],
    doors: { ...real.doors, 'main-thread': refused, 'harness-child': refused },
  };
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  if (conductorClosed) {
    // A placed repair on a different head owns this PR; the real conductor door refuses it.
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: {
      id: cell, status: 'running', repairHead: 'b'.repeat(40), at: now.toISOString(),
    } } }));
  }
  await runElanImplementTick(root, actor, world, policy);
  now.setTime(now.getTime() + 1000);
  const tick = await runElanImplementTick(root, actor, world, policy);
  const queued = Object.values(readLedger({ dir }).goals).map(g => ({ id: g.id, status: g.status }));
  const launches: { host: string; cells: string[]; door: string; agent: string | null }[] = [];
  const ports: ConductorPorts = {
    boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true,
    brain: async () => null, hosts: purpose => purpose === 'ta-launch' ? ['sim-host'] : [],
    accountPin: () => ({ account: 'sim', why: 'external host fact' }), preemptible: () => false, githubLogin: () => true,
    missionAvailable: () => ({ door: 'native', why: 'external host fact' }),
    readMission: () => ({ status: 'running', id: 'test-mission' }),
    launchMission: (host, _batch, _goal, launch, repairPr) => { launches.push({ host, cells: [`${policy.cellPrefix}${repairPr}`], door: 'mission', agent: launch.agent }); return { ok: true, id: 'test-mission' }; },
    launch: (host, _batch, rows) => { launches.push({ host, cells: rows.map(row => row.id), door: 'capsule', agent: null }); return { ok: true, detail: 'remote process started' }; },
    readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'not needed' }), pregatePoll: () => null,
    prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: 'fleet/test-1307', title: 'fleet repair', labels: [] }),
    hqLaneText: () => '', prReady: () => false, mail: () => false,
  };
  const conductorPolicy = loadFleetConductorPolicy();
  const repo = join(import.meta.dir, '../../../..');
  const t0 = now.getTime();
  let clock = t0;
  const probes: ConditionProbes = { now: () => new Date(clock), watch: async () => null, mtimeMs: () => null, readJson: () => undefined,
    readLines: p => { try { return readFileSync(p, 'utf8').split('\n').filter(Boolean); } catch { return []; } },
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null };
  const db = openTriggerRegistry(root, repo);
  const walks: Awaited<ReturnType<typeof walkConductorGraph>>[] = [];
  try {
    registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/fleet-conductor.yaml'), repo), { packageRoot: repo, now });
    db.query('UPDATE graph_trigger_conditions SET last_fire_at = ? WHERE graph_id = ?').run(now.toISOString(), 'fleet-conductor');
    for (let minute = 1; !conductorClosed && minute <= 30 && !launches.length; minute++) {
      clock = t0 + minute * 60000;
      await tickTriggers(db, { now: () => new Date(clock), vars: { stateRoot: root, seatState: root }, probes, cutoverAfterOverride: 0, quietWindowPolicy: null,
        postCard: async () => 'card', scheduleAction: async () => {},
        runGraph: async (_decl, _input, runId) => { walks.push(await walkConductorGraph({ dir, now: new Date(clock), runId, policy: conductorPolicy, ports })); return { status: 'done', runId }; },
      }, { only: 'fleet-conductor' });
    }
  } finally { db.close(); }
  return { tick: tick.status, lines: tick.lines, door: tick.state.leases[0]?.door, queued, launches, walks, goals: readLedger({ dir }).goals };
}
