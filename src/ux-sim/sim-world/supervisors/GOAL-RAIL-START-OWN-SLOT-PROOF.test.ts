import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { createBody, type ReleaseRocketDeps } from '../../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { liveFacts } from '../../../loops/trigger-facts.js';
import { ensureLaunchTable, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { outcomeIncident } from '../../../loops/trigger-nodes.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers, type TriggerLauncher } from '../../../loops/trigger-registry.js';
import { createRun, loadRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { startCutRun } from '../../../release-loop/release-graph-knob.js';
import { loadReservation } from '../../../res-graphs/burst.js';
import { runTrafficNode } from '../../../res-graphs/release-traffic.js';
import { runNode, type NodeDeps } from '../../../res-graphs/res-nodes.js';

const repo = resolve(import.meta.dir, '../../../..');
const cleanup: (() => void)[] = [];
afterEach(() => {
  delete process.env.RESOURCE_FACTS_POLICY;
  delete process.env.RESOURCE_FACTS_LEDGER;
  resetResourceFactsCache();
  for (const close of cleanup.splice(0)) close();
});

/** The shipped limits (tick_spawn, start rate, open-run cap) on a host past the load brake · `split` = short runs have their lane. */
function busyHost(split = false) {
  const root = mkdtempSync(join(tmpdir(), 'rail-slot-'));
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  let now = new Date('2026-12-22T04:31:00Z');
  let pid = 1000;
  const dead = new Set<number>();
  const host = { load1: 90 as number | null };
  const deps = tickDeps({ now: () => now, hqGate: null, postCard: async () => 'sent', launcher: { root: repo, timeouts: loadRunTimeoutPolicy(),
    load: () => ({ load1: host.load1, ncpu: 18 }), alive: (p: number) => !dead.has(p), stop: () => 'stopped',
    async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, root);
  deps.vars.seatState = root;
  if (!split) deps.tickShort = undefined;
  const fire = async (graphId: string, file: string) => {
    registerTrigger(db, { ...readTriggerDecl(file, repo), graphId }, { now, packageRoot: repo });
    setTriggerStage(db, graphId, 'live', now);
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  };
  /** The running tick of a graph ends. */
  const end = (graphId: string) => { const pids = db.query('SELECT pid FROM tick_groups WHERE graph = ?').all(graphId) as { pid: number }[]; for (const { pid } of pids) dead.add(pid); };
  /** Later: the next ask of a graph is a new window. */
  const later = (min: number) => { now = new Date(now.getTime() + min * 60_000); };
  /** Earlier finished runs of a graph, each `min` minutes long. */
  const ran = (graphId: string, ...mins: number[]) => { ensureLaunchTable(db); mins.forEach((m, i) => { const at = now.getTime() - (i + 1) * 3_600_000;
    db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json)
      VALUES (?, ?, ?, 1, ?, 'x', ?, 60, 'done', ?, '{}')`).run(`${graphId}-${i}`, graphId, `old-${i}`, `${graphId}-${i}`, new Date(at).toISOString(), new Date(at + m * 60_000).toISOString()); }); };
  const running = (name: string) => (db.query('SELECT pid FROM tick_groups WHERE graph LIKE ?').all(`${name}-%`) as { pid: number }[]).filter(g => !dead.has(g.pid)).length;
  return { end, later, fire, ran, host, running, launched: async (graphId: string, file: string) => (await fire(graphId, file)).some(e => e.event === 'launched') };
}

test('release alarm, traffic, and the long agent have independent slots under ordinary saturation', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(held).toBeGreaterThan(0);
  expect(await h.launched('release-rocket-agent', 'graphs/triggers/release-rocket-agent.yaml')).toBe(true);
  expect(await h.launched('release-traffic', 'graphs/triggers/release-traffic.yaml')).toBe(true);
  expect(await h.launched('outcome-cut-run-absent', 'graphs/triggers/outcome-cut-run-absent.yaml')).toBe(true);
  expect(await h.launched('release-rocket-agent', 'graphs/triggers/release-rocket-agent.yaml')).toBe(false);
  expect(await h.launched('release-traffic', 'graphs/triggers/release-traffic.yaml')).toBe(false);
  expect(await h.launched('outcome-cut-run-absent', 'graphs/triggers/outcome-cut-run-absent.yaml')).toBe(false);
  expect(await h.launched('ordinary-overflow', 'graphs/triggers/pr-triage.yaml')).toBe(false);
}, 60000);

test('an install and its landing decision start while every shared slot is taken and the load brake is on', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('one-more', 'graphs/triggers/pr-triage.yaml')).toBe(false);
  expect(await h.launched('rail-on-condition', 'graphs/triggers/rail-on-condition.yaml')).toBe(true);
  expect(await h.launched('rail', 'graphs/ops/rail.yaml')).toBe(true);
  expect(await h.launched('rail', 'graphs/ops/rail.yaml')).toBe(false); // never two rails
  expect(await h.launched('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml')).toBe(true); // CEO-TICK-OWN-SLOT
  expect(await h.launched('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml')).toBe(false);
}, 60000);

test('SCHEDULE-SLOT-STARVATION: an urgent short tick starts while the ordinary queue is full, one at a time, and the total stays the same', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('spot-checkpoint', 'graphs/triggers/spot-checkpoint.yaml')).toBe(true);
  expect(await h.launched('guardian-spot-watch', 'graphs/triggers/guardian-spot-watch.yaml')).toBe(false); // the slot is taken
  const shipped = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });
  const own = new Set([shipped.stages.get('op-ceo-tick')!, shipped.stages.get('spot-checkpoint')!, shipped.stages.get('tc-super-agent')!]);
  expect(shipped.max + [...own].reduce((n, s) => n + s.max, 0)).toBe(6); // not-policy: the shipped max_children, unchanged by the shares
  for (const id of ['guardian-spot-watch', 'res-burst-lease', 'guardian-vm-autoscale', 'hq-standby', 'cron-hq-survival-backup-ready-b71b', 'pregate-receipt-collect'])
    expect(shipped.stages.get(id)).toBe(shipped.stages.get('spot-checkpoint'));
}, 60000);

test('CHAIR-OWN-SLOT: the chair of the pipeline starts while the ordinary queue is full, and shares its slot with the doctor of stopped runs', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('tc-super-agent', 'graphs/triggers/pr-triage.yaml')).toBe(true);
  expect(await h.launched('run-doctor-agent', 'graphs/triggers/pr-triage.yaml')).toBe(false); // the slot is taken
  // the doctor holds the slot and the chair keeps asking for 40 minutes: once the slot is free the chair takes it, even when the doctor asks first
  const file = 'graphs/triggers/pr-triage.yaml', w = busyHost();
  expect(await w.launched('run-doctor-agent', file)).toBe(true);
  for (let i = 0; i < 5; i++) { expect(await w.launched('tc-super-agent', file)).toBe(false); w.later(10); }
  w.end('run-doctor-agent');
  const refused = await w.fire('run-doctor-agent', file);
  expect(refused.filter(e => e.event === 'deferred').map(e => e.detail).join()).toContain('chair_share: tc-super-agent goes first');
  expect(refused.some(e => e.event === 'launched')).toBe(false);
  w.later(1);
  expect(await w.launched('tc-super-agent', file)).toBe(true);
  // a chair that stopped asking does not hold the slot
  const s = busyHost();
  expect(await s.launched('run-doctor-agent', file)).toBe(true);
  expect(await s.launched('tc-super-agent', file)).toBe(false);
  s.end('run-doctor-agent');
  s.later(16);
  expect(await s.launched('run-doctor-agent', file)).toBe(true);
  const shipped = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });
  expect(shipped.stages.get('run-doctor-agent')).toBe(shipped.stages.get('tc-super-agent'));
}, 60000);

test('COS-KEEPS-ITS-ROUND: the chief of staff starts while the ordinary queue is full, and the CEO tick goes first', async () => {
  const h = busyHost(), file = 'graphs/triggers/pr-triage.yaml';
  for (let i = 0; await h.launched(`ordinary-${i}`, file); i++);
  expect(await h.launched('steward-mail', file)).toBe(true);
  expect(await h.launched('op-ceo-tick', file)).toBe(false); // the slot is taken
  h.end('steward-mail');
  h.later(1);
  expect((await h.fire('steward-mail', file)).filter(e => e.event === 'deferred').map(e => e.detail).join()).toContain('op_share: op-ceo-tick goes first');
  h.later(1);
  expect(await h.launched('op-ceo-tick', file)).toBe(true);
}, 60000);

test('MIRROR-COPY-OWN-SLOT: the standby copy starts while the ordinary and urgent slots are full, never two copies', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('spot-checkpoint', 'graphs/triggers/spot-checkpoint.yaml')).toBe(true);
  expect(await h.launched('cron-hq-survival-backup-t1-d017', 'graphs/triggers/hq-standby.yaml')).toBe(true);
  expect(await h.launched('cron-hq-survival-backup-t1-d017', 'graphs/triggers/hq-standby.yaml')).toBe(false);
}, 60000);

test('LONG-TICKS-APART: two long ticks run beside a full ordinary queue, a third waits, and the PR triage takes the next free place', async () => {
  const h = busyHost(), file = 'graphs/triggers/hq-standby.yaml';
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('cron-wt-hygiene-run-26f5', file)).toBe(true);
  expect(await h.launched('memory-steward-agent', file)).toBe(true);
  expect(await h.launched('pr-triage', file)).toBe(false);
  h.end('memory-steward-agent');
  h.later(1);
  expect(await h.launched('els-update-all', file)).toBe(false);
  h.later(1);
  expect(await h.launched('pr-triage', file)).toBe(true);
}, 60000);

/** Fills one lane with loops of one kind · how many it took. The ordinary queue starts one a minute at this load, so long loops come apart. */
async function fill(h: ReturnType<typeof busyHost>, name: string, ...runs: number[]): Promise<number> {
  for (let i = 0; ; i++) { if (name === 'long') h.later(1.1); h.ran(`${name}-${i}`, ...runs); if (!await h.launched(`${name}-${i}`, 'graphs/triggers/pr-triage.yaml')) return i; }
}
const lanes = tickLoadPolicy(), short = lanes.short!;

test('SHORT-RUNS-OWN-LANE: short loops start while long runs hold every ordinary slot; the median of the last runs decides, not a name', async () => {
  const h = busyHost(true);
  expect(await fill(h, 'long', 30, 10, 0.3)).toBe(lanes.max);           // the median is long
  expect(await fill(h, 'quick', 0.3, 30, 0.5)).toBe(short.busyMax);     // the median is short · HQ is over its load limit
  h.host.load1 = short.busyLoad1; h.later(0.5);
  expect(await fill(h, 'calm', 0.3)).toBe(short.max - short.busyMax);
  h.host.load1 = null; h.end('quick-0'); h.end('quick-1');              // an unread load counts as a high one
  expect(await h.launched('unread', 'graphs/triggers/pr-triage.yaml')).toBe(false);
  expect(await h.launched('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml')).toBe(true);   // a slot of its own stays its own
});

test('SHORT-RUNS-OWN-LANE: a loop with no run yet starts among the short ones; over the limit it is long from that run on, and all runs together stay within the two lanes', async () => {
  const h = busyHost(true); h.host.load1 = 10;
  const both = () => h.running('new') + h.running('next') + h.running('long') + h.running('last');
  expect(await fill(h, 'new')).toBe(short.max);
  h.later(short.limitMs / 60_000 + 0.5); h.host.load1 = short.busyLoad1;
  // The four went over and stand among the long ones, one more than that lane holds: the short lane is free but for that one.
  expect(await fill(h, 'next', 0.3)).toBe(short.max - (short.max - lanes.max));
  expect(await fill(h, 'long', 20)).toBe(0);
  expect(both()).toBe(lanes.max + short.max);
  h.later(short.limitMs / 60_000 + 0.5);                                 // these run over too: nobody more starts
  expect(await fill(h, 'last', 0.3)).toBe(0);
  expect(both()).toBe(lanes.max + short.max);
});

test('WARM-POOL-OWN-SLOT: a lent spot is made ready again while the ordinary slots are full, never two passes at once', async () => {
  const h = busyHost();
  expect(await h.launched('warm-pool-keeper', 'graphs/triggers/warm-pool-keeper.yaml')).toBe(true);
  expect(await h.launched('warm-pool-keeper', 'graphs/triggers/warm-pool-keeper.yaml')).toBe(false);
});
test('GREEN-COMMAND-OWN-SLOT: the round that plans the yellow cells starts while every shared slot is taken, one round at a time', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('ordinary-overflow', 'graphs/triggers/pr-triage.yaml')).toBe(false);
  expect(await h.launched('green-command', 'graphs/triggers/green-command.yaml')).toBe(true);
  h.later(5);
  expect(await h.launched('green-command', 'graphs/triggers/green-command.yaml')).toBe(false);
  h.end('green-command'); h.later(5);
  expect(await h.launched('green-command', 'graphs/triggers/green-command.yaml')).toBe(true);
});

test('INSTALL-VOTE-WAITS-FOR-RAIL-WATCH: a landing decision starts while the check after an install runs, one of each at a time', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('rail-watch', 'graphs/triggers/rail-watch.yaml')).toBe(true);
  expect(await h.launched('rail-on-condition', 'graphs/triggers/rail-on-condition.yaml')).toBe(true);
  expect(await h.launched('rail-watch', 'graphs/triggers/rail-watch.yaml')).toBe(false);
  expect(await h.launched('rail-on-condition', 'graphs/triggers/rail-on-condition.yaml')).toBe(false);
}, 60000);

test('the CEO slot comes out of the ordinary limit, so the total stays at max_children for every value of it', () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-slot-')); // no ledger rows
  try {
    const yaml = (max: number, slots: number) => `max_children: ${max}\nmax_children_ceiling: ${max * 4}\nstage_shares:\n  op: { graphs: [op-ceo-tick], max_children: ${slots}, dedicated: true, from_ordinary: true }\n`;
    for (const max of [6, 9]) {
      const on = tickLoadPolicy(() => yaml(max, 1), { stateRoot: root });
      expect([on.max + on.stages.get('op-ceo-tick')!.max, on.ceiling + 1]).toEqual([max, max * 4]);
      expect(tickLoadPolicy(() => yaml(max, 0), { stateRoot: root }).max).toBe(max); // slot off: the ordinary ticks get it back
    }
    expect(tickLoadPolicy(() => yaml(1, 1), { stateRoot: root }).max).toBe(1); // the last ordinary slot is never taken
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('A measurement starts while the ordinary slots are full, one of its slot mates at a time', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('fed-observe', 'graphs/ops/fed-observe.yaml')).toBe(true);
  expect(await h.launched('stage-meter', 'graphs/triggers/stage-meter.yaml')).toBe(false); // they share the slot, not the ordinary queue
  expect(await h.launched('heal-agent', 'graphs/triggers/heal-agent.yaml')).toBe(true); // a measurement never keeps the repair waiting
  expect(await h.launched('op-landing-auditor', 'graphs/triggers/op-landing-auditor.yaml')).toBe(true); // nor does the audit wait for the numbers
  h.end('fed-observe'); h.later(1);
  expect(await h.launched('stage-meter', 'graphs/triggers/stage-meter.yaml')).toBe(true); // or keep them waiting while it acts
  const { stages } = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' }); const caps = loadRunTimeoutPolicy().perGraph;
  for (const [id, share] of stages) if (share.name === 'meter') expect(caps).toHaveProperty(id); // one slow reading is stopped at its own limit, not waited for
  h.end('stage-meter'); h.later(1);
  expect(await h.launched('fed-observe', 'graphs/ops/fed-observe.yaml')).toBe(true);
  expect(await h.launched('heal-agent', 'graphs/triggers/heal-agent.yaml')).toBe(false);
  expect(await h.launched('fed-observe', 'graphs/ops/fed-observe.yaml')).toBe(false);
}, 60000);

interface TriggerGraphDoc {
  entry_node: string;
  nodes: { node_id: string; recipe?: string; input?: Record<string, unknown> }[];
  edges: { from: string; map: Record<string, string> }[];
}

function readTriggerGraph(file: string): TriggerGraphDoc {
  return readGraphFile(join(repo, file)) as TriggerGraphDoc;
}

test('RELEASE-NIGHT-ALARMS-OWN-SLOT: real tickTriggers schedule hits both 2-minute cut deadlines (cutAt - 2h traffic, cutAt + 10m absent) and runs their graphs while release-rocket-agent runs 624s', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-night-own-slot-'));
  const seatState = join(root, 'seat');
  const resRoot = join(seatState, 'RES', 'graph-state');
  mkdirSync(resRoot, { recursive: true });
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

  const V = '0.4.20';
  const CLOCK = {
    rehearsalAt: '2026-12-22T17:30:00.000Z',
    cutAt: '2026-12-22T19:00:00.000Z',
    publishAt: '2026-12-22T21:00:00.000Z',
  };
  writeFileSync(join(root, 'policy.json'), JSON.stringify({
    hosts: {
      'rel-host-1': { tags: ['role:release-host'] },
      'rel-absorb-1': { tags: ['role:release-absorb'], paidApproved: true },
    },
  }));
  process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
  process.env.RESOURCE_FACTS_LEDGER = join(root, 'no-ledger.jsonl');
  resetResourceFactsCache();

  mkdirSync(join(root, 'release-graph', V), { recursive: true });
  mkdirSync(join(root, 'release-graph', `${V}-rehearsal`), { recursive: true });
  writeFileSync(join(root, 'release-graph', `${V}-rehearsal`, 'state.json'), JSON.stringify({
    version: V, kind: 'rehearsal', done: true, clock: CLOCK, steps: { cut: { status: 'done' } },
  }));
  writeFileSync(join(root, 'release-graph', V, 'state.json'), JSON.stringify({
    version: V, clock: CLOCK, steps: {},
  }));
  writeFileSync(join(resRoot, 'leases.json'), JSON.stringify([
    { host: 'rel-absorb-1', state: 'active', endsAt: '2026-12-23T00:00:00.000Z' },
  ]));
  const lastTickPath = join(root, 'release-graph', 'last-tick.json');

  let now = new Date('2026-12-22T16:59:00.000Z');
  const setClock = (iso: string) => { now = new Date(iso); };
  let pid = 2000;
  const dead = new Set<number>();
  const config: Record<string, number> = { 'rel-host-1': 5, 'rel-absorb-1': 2 };
  const trafficWalked: string[] = [];
  const incidents: Array<{ key: string; owner: string; severity?: string }> = [];
  const launchedAt: Array<{ graphId: string; at: string }> = [];
  const pendingGraphs: Array<() => Promise<void>> = [];

  const trafficGraph = readTriggerGraph('graphs/triggers/release-traffic.yaml');
  const absentGraph = readTriggerGraph('graphs/triggers/outcome-cut-run-absent.yaml');

  const probes: ConditionProbes = {
    now: () => now,
    watch: async () => null,
    mtimeMs: path => (existsSync(path) ? statSync(path).mtimeMs : null),
    readJson: path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } },
    readLines: path => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []),
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };

  const deps = tickDeps({
    now: () => now,
    hqGate: null,
    isolate: null,
    probes,
    postCard: async () => 'sent',
    launcher: {
      root: repo,
      timeouts: loadRunTimeoutPolicy(),
      load: () => ({ load1: 90, ncpu: 18 }),
      alive: (p: number) => !dead.has(p),
      stop: () => 'stopped',
      async start(stored: Parameters<TriggerLauncher['start']>[0]) {
        const nextPid = ++pid;
        launchedAt.push({ graphId: stored.graphId, at: now.toISOString() });
        const input = JSON.parse(stored.inputJson) as { window?: string; reason?: string };
        if (stored.graphId === 'release-traffic') {
          pendingGraphs.push(async () => {
            let node = trafficGraph.entry_node;
            for (let i = 0; i < 5 && node !== 'done' && node !== 'failed'; i++) {
              const recipe = trafficGraph.nodes.find(n => n.node_id === node)?.recipe;
              const ctx = { graphId: 'release-traffic', runId: stored.runId, input: { window: input.window, stage: 'live', vars: { stateRoot: root, seatState } } };
              const out = recipe === 'cmd:release-traffic-tick'
                ? runTrafficNode(ctx, {
                    getSlots: h => config[h] ?? null,
                    setSlots: (h, n) => { config[h] = n; return true; },
                    hostUp: () => true,
                    hostLoad: () => 90 / 18, // the load of this launcher's host: the check slots follow it since 12-26
                    requestCapacity: () => 'ok',
                    updateAll: () => true,
                    card: () => {},
                    owner: () => 'OP',
                    root: resRoot,
                    live: true,
                    now: () => now,
                    facts: () => liveFacts(root, seatState, now),
                  })
                : runNode('reservation-sync', ctx, { now: () => now } as NodeDeps);
              trafficWalked.push(`${node}=${String(out.outcome)}`);
              node = trafficGraph.edges.find(e => e.from === node)?.map[String(out.outcome)] ?? 'failed';
            }
          });
        } else if (stored.graphId === 'outcome-cut-run-absent') {
          pendingGraphs.push(async () => {
            const nodeDef = absentGraph.nodes.find(n => n.node_id === absentGraph.entry_node)!;
            const out = outcomeIncident({
              graphId: 'outcome-cut-run-absent',
              runId: stored.runId,
              input: { window: input.window, reason: input.reason, stage: 'live', vars: { stateRoot: root, seatState } },
              nodeInput: nodeDef.input,
            }, {
              now: () => now,
              raise: (key, owner, _by, severity) => {
                incidents.push({ key, owner, severity });
                return { outcome: 'created' };
              },
            });
            expect(out.outcome).toBe('ok');
          });
        }
        return { pid: nextPid, pidStartedAt: now.toISOString() };
      },
    },
  }, repo, root);
  deps.vars.seatState = seatState;

  const runTick = async () => {
    const events = await tickTriggers(db, deps);
    for (const fn of pendingGraphs.splice(0)) await fn();
    return events;
  };

  // Register and saturate ordinary slots first (no requestFire for the 3 release-night triggers).
  let ordinaryHeld = 0;
  while (ordinaryHeld < 10) {
    const id = `ordinary-${ordinaryHeld}`;
    registerTrigger(db, { ...readTriggerDecl('graphs/triggers/pr-triage.yaml', repo), graphId: id }, { now, packageRoot: repo });
    setTriggerStage(db, id, 'live', now);
    requestFire(db, id, now);
    const ev = await runTick();
    if (!ev.some(e => e.graphId === id && e.event === 'launched')) break;
    ordinaryHeld++;
  }
  expect(ordinaryHeld).toBeGreaterThan(0);

  // Register the 3 release-night triggers with their real YAML declarations.
  for (const file of ['graphs/triggers/release-rocket-agent.yaml', 'graphs/triggers/release-traffic.yaml', 'graphs/triggers/outcome-cut-run-absent.yaml']) {
    const decl = readTriggerDecl(file, repo);
    registerTrigger(db, decl, { now, packageRoot: repo });
    setTriggerStage(db, decl.graphId, 'live', now);
  }

  // Baseline tick at 16:59Z: release-rocket-agent launches via state-changed; release-traffic only sees idle (not cutAt - 2h yet).
  writeFileSync(lastTickPath, JSON.stringify({ at: now.toISOString(), seq: 1 }));
  await runTick();
  expect(launchedAt.some(l => l.graphId === 'release-rocket-agent')).toBe(true);
  expect(loadReservation(resRoot)?.active ?? false).toBe(false);
  expect(launchedAt.some(l => l.graphId === 'outcome-cut-run-absent')).toBe(false);
  // Finish the initial idle release-traffic pass if it ran for res:release-phase, leaving release-rocket-agent running (624s).
  for (const row of db.query("SELECT pid FROM tick_groups WHERE graph = 'release-traffic'").all() as { pid: number }[]) dead.add(row.pid);
  trafficWalked.length = 0;

  // Deadline 1: within 2 minutes of cutAt - 2h (17:00Z -> 17:01Z), while release-rocket-agent is STILL running (624s)
  // and ordinary slots are STILL full, real tickTriggers launches release-traffic and executes its graph.
  setClock('2026-12-22T17:01:00.000Z');
  await runTick();
  const trafficLaunch = launchedAt.filter(l => l.graphId === 'release-traffic' && l.at === '2026-12-22T17:01:00.000Z')[0];
  expect(trafficLaunch).toBeDefined();
  expect(Date.parse(trafficLaunch!.at) - (Date.parse(CLOCK.cutAt) - 2 * 60 * 60_000)).toBeLessThanOrEqual(2 * 60_000);
  expect(trafficWalked).toEqual(['tick=ok', 'reserve=ok']);
  expect(config['rel-host-1']).toBe(1);
  expect(loadReservation(resRoot)).toMatchObject({ active: true, nonReleaseSlots: 1, version: V });
  expect(existsSync(join(root, 'loops', 'release-traffic.jsonl'))).toBe(true);
  expect(listFires(db, 'release-traffic', 10).every(f => f.status !== 'exception')).toBe(true);
  for (const row of db.query("SELECT pid FROM tick_groups WHERE graph = 'release-traffic'").all() as { pid: number }[]) dead.add(row.pid);

  // Finish the first release-rocket-agent run after 624s, then start another 624s run at 19:09Z (just before cutAt + 10m).
  const firstAgentPid = (db.query('SELECT pid FROM tick_groups WHERE graph = ?').get('release-rocket-agent') as { pid: number }).pid;
  dead.add(firstAgentPid);
  setClock('2026-12-22T19:09:00.000Z');
  writeFileSync(lastTickPath, JSON.stringify({ at: now.toISOString(), seq: 2 }));
  await runTick();
  expect(launchedAt.filter(l => l.graphId === 'release-rocket-agent').length).toBe(2);

  // Deadline 2: within 2 minutes of cutAt + 10m (19:10Z -> 19:11Z), while release-rocket-agent is STILL running
  // and ordinary slots are STILL full, real tickTriggers launches outcome-cut-run-absent and raises the P0 incident.
  setClock('2026-12-22T19:11:00.000Z');
  await runTick();
  const alarmLaunch = launchedAt.find(l => l.graphId === 'outcome-cut-run-absent');
  expect(alarmLaunch).toBeDefined();
  expect(Date.parse(alarmLaunch!.at) - (Date.parse(CLOCK.cutAt) + 10 * 60_000)).toBeLessThanOrEqual(2 * 60_000);
  expect(incidents.length).toBe(1);
  expect(incidents[0]).toMatchObject({ owner: 'RELEASE-ROCKET', severity: 'P0' });
  expect(existsSync(join(root, 'loops', 'absent-mismatch.jsonl'))).toBe(true);
}, 60000);

test('RELEASE-NIGHT-NO-CLAUDE-SESSION: release-rocket-agent runs without a Claude session (llm: null), opens the cut run, and advances release-graph steps', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-night-no-claude-'));
  cleanup.push(() => { rmSync(root, { recursive: true, force: true }); });

  const V = '0.4.21';
  const CLOCK = {
    rehearsalAt: '2026-12-22T13:00:00.000Z',
    cutAt: '2026-12-22T19:00:00.000Z',
    publishAt: '2026-12-22T21:00:00.000Z',
  };
  let now = new Date('2026-12-22T19:01:00.000Z');
  const cfgPath = join(root, 'config.json');
  writeFileSync(cfgPath, `${JSON.stringify({ release: { graph: { mode: 'live', version: '0.4.20' } } })}\n`);
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });

  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const ports: AgentPorts = {
    memory,
    post(key, to, body) { posts.push({ key, to, body }); return 100 + posts.length; },
    beat: () => {},
    speak: () => {},
    llm: null, // Night without any Claude session.
  };

  const rocketDeps: ReleaseRocketDeps = {
    readRelease: () => ({
      version: '0.4.20',
      published: false,
      clock: CLOCK,
      clockSource: 'schedule',
      run: { exists: false, done: false, hardStop: null, steps: {} },
      rehearsal: { exists: true, done: true, hardStop: null, steps: { cut: 'done' } },
      yellow: [],
      cutDue: { version: V, clock: CLOCK, graphVersion: '0.4.20', graphMode: 'live', hasRun: false, handCut: null },
    }),
    startRehearsal: () => ({ ok: true, line: 'noop' }),
    archiveRehearsal: () => null,
    post: (key, to, body) => { posts.push({ key, to, body }); return 200 + posts.length; },
    startCutRun: (version, clock, t) => {
      const r = startCutRun({ stateRoot: root, version, clock, by: 'release-rocket', cause: 'cut time', now: t, path: cfgPath });
      return { ok: true, line: `cut run ${version} (${r.from ?? 'none'} -> ${r.to})`, from: r.from };
    },
  };

  const body = createBody({ stateRoot: root, card }, rocketDeps);
  const tickResult = await tickAgent(card, body, ports, now);
  expect(tickResult.acted).toEqual([`start-cut-run:${V}`]);
  const createdRun = loadRun(root, V);
  expect(createdRun).not.toBeNull();
  expect(createdRun!.createdBy).toBe('release-rocket');
  expect(createdRun!.profile).toBe('quick-surgery');

  // Now advance the release graph steps deterministically with only external shell/git boundaries mocked.
  const executedSteps: string[] = [];
  let execPid = 500;
  const probes: ConditionProbes = {
    now: () => now,
    watch: async () => null,
    mtimeMs: () => null,
    readJson: () => ({ ok: true }),
    readLines: () => [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };
  const execDeps: ExecDeps = {
    now: () => now,
    stateRoot: root,
    mode: () => 'live',
    probes,
    detect: async () => null,
    alive: () => false,
    start: (step, _cmd, logPath, rcPath) => {
      executedSteps.push(step.id);
      writeFileSync(logPath, 'ok\n');
      writeFileSync(rcPath, '0\n');
      return ++execPid;
    },
    post: () => 'msg#1',
    planOptions: { seatState: root, repo: root, instanceRoot: root, cli: 'elanous' },
    readNextNotes: () => '## What you get\nA benefit\n',
  };
  await tickRelease(V, execDeps);
  await tickRelease(V, execDeps);
  const afterCut = loadRun(root, V)!;
  expect(executedSteps).toContain('cut');
  expect(afterCut.steps.cut?.status).toBe('done');
  expect(existsSync(join(root, 'release-graph', V, 'state.json'))).toBe(true);
}, 60000);
