import { expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { runGraph } from '../../../graph-runner/runner.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { liveFacts } from '../../../loops/trigger-facts.js';
import { outcomeIncident } from '../../../loops/trigger-nodes.js';
import { listFires, type TriggerLauncher } from '../../../loops/trigger-registry.js';
import { createRehearsal, createRun, loadRun, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { Command } from 'commander';
import { registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadReservation } from '../../../res-graphs/burst.js';
import { runTrafficNode, trafficHostsOf } from '../../../res-graphs/release-traffic.js';
import { runNode, type NodeDeps } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenarioContext } from '../types.js';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NIGHT-ALARMS-OWN-SLOT',
  title: 'Release deadlines and graph checks survive a full ordinary queue',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'release-slots-'));
    const db = openTriggerRegistry(root);
    const now = new Date('2026-12-22T16:59:00.000Z');
    let pid = 2000;
    const deps = tickDeps({
      now: () => now, hqGate: null, isolate: null,
      postCard: async () => 'sent',
      launcher: {
        root: repo, timeouts: loadRunTimeoutPolicy(),
        load: () => ({ load1: 90, ncpu: 18 }),
        alive: () => true, stop: () => 'stopped',
        async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; },
      },
    }, repo, root);
    deps.vars.seatState = root;
    deps.tickShort = undefined;
    const fire = async (id: string, file: string) => {
      registerTrigger(db, { ...readTriggerDecl(file, repo), graphId: id }, { now, packageRoot: repo });
      setTriggerStage(db, id, 'live', now);
      requestFire(db, id, now);
      return (await tickTriggers(db, deps, { only: id })).some(e => e.event === 'launched');
    };
    try {
      let ordinary = 0;
      while (ordinary < 20 && await fire(`ordinary-${ordinary}`, 'graphs/triggers/pr-triage.yaml')) ordinary++;
      if (ordinary === 0 || ordinary === 20) return simWorldFailure('ordinary queue did not saturate');
      const agent = await fire('release-rocket-agent', 'graphs/triggers/release-rocket-agent.yaml');
      const traffic = await fire('release-traffic', 'graphs/triggers/release-traffic.yaml');
      const alarm = await fire('outcome-cut-run-absent', 'graphs/triggers/outcome-cut-run-absent.yaml');
      const overflow = await fire('ordinary-overflow', 'graphs/triggers/pr-triage.yaml');
      ctx.recorder.event('release.slots', { ordinary, agent, traffic, alarm, overflow });
      if (!agent || !traffic || !alarm || overflow) return simWorldFailure('dedicated release slots failed under ordinary saturation');
      try {
        await releaseNight(ctx);
      } catch (error) {
        const detail = error instanceof Error ? `${error.message} ${error.stack ?? ''}` : String(error);
        ctx.recorder.event('release.failure', { detail });
        return simWorldFailure(detail);
      }
      return { ok: true } as const;
    } finally { db.close(); }
  },
}];

async function releaseNight(ctx: SimWorldScenarioContext) {
  const root = mkdtempSync(join(ctx.universeRoot, 'release-night-own-slot-'));
  const seatState = join(root, 'seat');
  const resRoot = join(seatState, 'RES', 'graph-state');
  mkdirSync(resRoot, { recursive: true });
  const db = openTriggerRegistry(root);
  const previousPolicy = process.env.RESOURCE_FACTS_POLICY;
  const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
  try {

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
  const rehearsal = createRehearsal(root, { version: V, clock: CLOCK }, new Date('2026-12-22T16:49:00.000Z'));
  writeFileSync(join(root, 'release-graph', `${V}-rehearsal`, 'state.json'), JSON.stringify({
    ...rehearsal, done: true, steps: { ...rehearsal.steps, cut: { status: 'done' } },
  }));
  createRun(root, { version: V, quick: true, clock: CLOCK, profile: 'quick-surgery', by: 'sim' }, new Date('2026-12-22T16:49:00.000Z'));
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
  const stopped: number[] = [];
  const incidents: Array<{ key: string; owner: string; severity?: string }> = [];
  const launchedAt: Array<{ graphId: string; at: string }> = [];
  const pendingGraphs: Array<() => Promise<void>> = [];

  const trafficId = readTriggerDecl('graphs/triggers/release-traffic.yaml', repo).graphId;
  const alarmId = readTriggerDecl('graphs/triggers/outcome-cut-run-absent.yaml', repo).graphId;
  const agentId = readTriggerDecl('graphs/triggers/release-rocket-agent.yaml', repo).graphId;
  expect(trafficId).toBe('release-traffic');
  expect(alarmId).toBe('outcome-cut-run-absent');
  expect(agentId).toBe('release-rocket-agent');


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
      stop: (p: number) => { stopped.push(p); dead.add(p); return 'stopped'; },
      async start(stored: Parameters<TriggerLauncher['start']>[0]) {
        const nextPid = ++pid;
        launchedAt.push({ graphId: stored.graphId, at: now.toISOString() });
        const input = JSON.parse(stored.inputJson) as { window?: string; reason?: string };
        if (stored.graphId === trafficId || stored.graphId === alarmId) {
          pendingGraphs.push(async () => {
            const path = stored.graphId === trafficId ? 'graphs/triggers/release-traffic.yaml' : 'graphs/triggers/outcome-cut-run-absent.yaml';
            const graph = await runGraph(join(repo, path), {
              runId: stored.runId,
              input: { window: input.window, reason: input.reason, stage: 'live', vars: { stateRoot: root, seatState } },
              deps: {
                root,
                runBash: async (command, options) => {
                  const graphCtx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
                  let out: Record<string, unknown>;
                  if (command.includes('res-graphs/release-traffic.ts')) {
                    out = runTrafficNode(graphCtx, {
                      getSlots: h => config[h] ?? null,
                      setSlots: (h, n) => { config[h] = n; return true; },
                      hostUp: () => true, hostLoad: () => 5,
                      requestCapacity: () => 'ok', updateAll: () => true, card: () => {}, owner: () => 'OP',
                      hosts: () => trafficHostsOf('rel-host-1', 'rel-absorb-1'),
                      root: resRoot, live: true, now: () => now, facts: () => liveFacts(root, seatState, now),
                    });
                    trafficWalked.push(`tick=${String(out.outcome)}`);
                  } else if (command.includes('reservation-sync')) {
                    out = runNode('reservation-sync', graphCtx, { now: () => now } as NodeDeps);
                    trafficWalked.push(`reserve=${String(out.outcome)}`);
                  } else if (command.includes('outcome-incident')) {
                    out = outcomeIncident(graphCtx, {
                      now: () => now,
                      raise: (key, owner, _by, severity) => {
                        incidents.push({ key, owner, severity });
                        return { outcome: 'created' };
                      },
                    });
                  } else {
                    throw new Error(`unexpected graph recipe: ${command}`);
                  }
                  ctx.recorder.event('release.graph-node', { command, out });
                  return { exitCode: 0, stdout: JSON.stringify(out), stderr: '' };
                },
              },
              quiet: true,
            });
            expect(graph.status).toBe('done');
          });
        }
        return { pid: nextPid, pidStartedAt: now.toISOString() };
      },
    },
  }, repo, root);
  deps.vars.seatState = seatState;
  deps.tickShort = undefined;

  const runTick = async () => {
    const events = await tickTriggers(db, deps);
    for (const fn of pendingGraphs.splice(0)) await fn();
    return events;
  };

  // One ordinary start per minute avoids mistaking the start-rate brake for a full queue.
  const countOrdinary = () => (db.query("SELECT count(*) AS n FROM tick_groups WHERE graph LIKE 'ordinary-%'").get() as { n: number }).n;
  let ordinarySerial = 0;
  const fillOrdinary = async (from: string) => {
    setClock(from);
    for (let attempt = 0; attempt < 10; attempt++) {
      const id = `ordinary-${ordinarySerial++}`;
      registerTrigger(db, { ...readTriggerDecl('graphs/triggers/pr-triage.yaml', repo), graphId: id }, { now, packageRoot: repo });
      setTriggerStage(db, id, 'live', now);
      requestFire(db, id, now);
      const ev = await tickTriggers(db, deps, { only: id });
      ctx.recorder.event('release.ordinary-admission', { id, events: ev });
      if (!ev.some(e => e.graphId === id && e.event === 'launched')) {
        const detail = ev.filter(e => e.event === 'deferred').map(e => e.detail).join(' ');
        expect(detail).toContain('tick_spawn');
        setTriggerStage(db, id, 'retired', now);
        return countOrdinary();
      }
      setClock(new Date(now.getTime() + 60_000).toISOString());
    }
    throw new Error('ordinary queue never reached its tick_spawn limit');
  };
  const ordinaryHeld = await fillOrdinary('2026-12-22T16:50:00.000Z');
  expect(ordinaryHeld).toBeGreaterThan(0);
  setClock('2026-12-22T16:59:00.000Z');

  // Register the 3 release-night triggers with their real YAML declarations.
  for (const file of ['graphs/triggers/release-rocket-agent.yaml', 'graphs/triggers/release-traffic.yaml', 'graphs/triggers/outcome-cut-run-absent.yaml']) {
    const decl = readTriggerDecl(file, repo);
    registerTrigger(db, decl, { now, packageRoot: repo });
    setTriggerStage(db, decl.graphId, 'live', now);
  }

  // Baseline tick at 16:59Z: release-rocket-agent launches via state-changed; release-traffic only sees idle (not cutAt - 2h yet).
  writeFileSync(lastTickPath, JSON.stringify({ at: now.toISOString(), seq: 1 }));
  await runTick();
  expect(launchedAt.some(l => l.graphId === agentId)).toBe(true);
  expect(loadReservation(resRoot)?.active ?? false).toBe(false);
  expect(launchedAt.some(l => l.graphId === alarmId)).toBe(false);
  // Finish the initial idle release-traffic pass if it ran for res:release-phase, leaving release-rocket-agent running (624s).
  for (const row of db.query("SELECT pid FROM tick_groups WHERE graph = 'release-traffic'").all() as { pid: number }[]) dead.add(row.pid);
  trafficWalked.length = 0;

  // Deadline 1: within 2 minutes of cutAt - 2h (17:00Z -> 17:01Z), while release-rocket-agent is STILL running (624s)
  // and ordinary slots are STILL full, real tickTriggers launches release-traffic and executes its graph.
  setClock('2026-12-22T17:01:00.000Z');
  const beforeTraffic = countOrdinary();
  expect(beforeTraffic).toBe(ordinaryHeld);
  await runTick();
  expect(countOrdinary()).toBe(beforeTraffic);
  const trafficLaunch = launchedAt.filter(l => l.graphId === trafficId && l.at === '2026-12-22T17:01:00.000Z')[0];
  expect(trafficLaunch).toBeDefined();
  expect(Date.parse(trafficLaunch!.at) - (Date.parse(CLOCK.cutAt) - 2 * 60 * 60_000)).toBeGreaterThanOrEqual(0);
  expect(Date.parse(trafficLaunch!.at) - (Date.parse(CLOCK.cutAt) - 2 * 60 * 60_000)).toBeLessThanOrEqual(2 * 60_000);
  expect(trafficWalked).toEqual(['tick=ok', 'reserve=ok']);
  expect(config['rel-host-1']).toBe(1);
  expect(loadReservation(resRoot)).toMatchObject({ active: true, nonReleaseSlots: 1, version: V });
  expect(existsSync(join(root, 'loops', 'release-traffic.jsonl'))).toBe(true);
  const trafficFires = listFires(db, 'release-traffic', 10);
  expect(trafficFires.length).toBeGreaterThan(0);
  expect(trafficFires.every(f => f.status !== 'exception')).toBe(true);
  for (const row of db.query("SELECT pid FROM tick_groups WHERE graph = 'release-traffic'").all() as { pid: number }[]) dead.add(row.pid);

  // Finish the first release-rocket-agent run after 624s, then start another 624s run at 19:09Z (just before cutAt + 10m).
  const firstAgentPid = (db.query('SELECT pid FROM tick_groups WHERE graph = ?').get('release-rocket-agent') as { pid: number }).pid;
  dead.add(firstAgentPid);
  for (let i = 0; i < ordinarySerial; i++) setTriggerStage(db, `ordinary-${i}`, 'retired', now);
  setClock('2026-12-22T19:00:00.000Z');
  await runTick();
  const secondOrdinaryHeld = await fillOrdinary('2026-12-22T19:00:00.000Z');
  expect(secondOrdinaryHeld).toBe(ordinaryHeld);
  setClock('2026-12-22T19:09:00.000Z');
  writeFileSync(lastTickPath, JSON.stringify({ at: now.toISOString(), seq: 2 }));
  await runTick();
  expect(launchedAt.filter(l => l.graphId === agentId).length).toBe(2);

  // Deadline 2: within 2 minutes of cutAt + 10m (19:10Z -> 19:11Z), while release-rocket-agent is STILL running
  // and ordinary slots are STILL full, real tickTriggers launches outcome-cut-run-absent and raises the P0 incident.
  setClock('2026-12-22T19:11:00.000Z');
  const beforeAlarm = countOrdinary();
  expect(beforeAlarm).toBe(ordinaryHeld);
  await runTick();
  expect(countOrdinary()).toBe(beforeAlarm);
  const alarmLaunch = launchedAt.find(l => l.graphId === alarmId);
  expect(alarmLaunch).toBeDefined();
  expect(Date.parse(alarmLaunch!.at) - (Date.parse(CLOCK.cutAt) + 10 * 60_000)).toBeGreaterThanOrEqual(0);
  expect(Date.parse(alarmLaunch!.at) - (Date.parse(CLOCK.cutAt) + 10 * 60_000)).toBeLessThanOrEqual(2 * 60_000);
  ctx.recorder.event('release.deadlines', { ordinaryHeld, launchedAt, trafficWalked, incidents });
  expect(incidents.length).toBe(1);
  expect(incidents[0]).toMatchObject({ owner: 'RELEASE-ROCKET', severity: 'P0' });
  expect(existsSync(join(root, 'loops', 'absent-mismatch.jsonl'))).toBe(true);
  const secondAgentPid = (db.query('SELECT pid FROM tick_groups WHERE graph = ?').get('release-rocket-agent') as { pid: number }).pid;
  expect(dead.has(secondAgentPid)).toBe(false);
  await releaseSteps(ctx, { root, version: V, clock: CLOCK, now });
  expect(countOrdinary()).toBe(beforeAlarm);
  expect(dead.has(secondAgentPid)).toBe(false);
  setClock('2026-12-22T19:19:24.000Z'); // 624 seconds after the 19:09 start
  await runTick();
  ctx.recorder.event('release.agent-lifetime', { secondAgentPid, stopped, stillAlive: !dead.has(secondAgentPid) });
  expect(dead.has(secondAgentPid)).toBe(false);
  expect(stopped).not.toContain(secondAgentPid);
  expect((db.query('SELECT pid FROM tick_groups WHERE graph = ?').get('release-rocket-agent') as { pid: number } | null)?.pid).toBe(secondAgentPid);

  } finally {
    db.close();
    if (previousPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = previousPolicy;
    if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

async function releaseSteps(ctx: SimWorldScenarioContext, shared: {
  root: string; version: string; clock: { rehearsalAt: string; cutAt: string; publishAt: string }; now: Date;
}) {
  const root = shared.root;
  const previousDir = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  try {

  const V = shared.version;
  const now = shared.now;
  const cfgPath = join(root, 'config.json');
  writeFileSync(cfgPath, `${JSON.stringify({ release: { graph: { mode: 'live', version: V } } })}\n`);
  setElanousConfigDir(root);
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

  const rocketDeps = liveDeps(root, card);
  // The observation reads the synthetic universe through the real release readers.
  const observed = rocketDeps.readRelease(now);
  expect(observed?.version).toBe(V);
  expect(observed?.run?.exists).toBe(true);
  expect(observed?.clock?.cutAt).toBe('2026-12-22T19:00:00.000Z');
  rocketDeps.post = (key, to, body) => { posts.push({ key, to, body }); return 200 + posts.length; };

  const body = createBody({ stateRoot: root, card }, rocketDeps);
  let tickResult: Awaited<ReturnType<typeof tickAgent>> | undefined;
  const agentGraph = await runGraph(join(repo, 'graphs/triggers/release-rocket-agent.yaml'), {
    input: { vars: { stateRoot: root, seatState: root } },
    deps: { root, runBash: async command => {
      if (!command.includes('loop agent release-rocket tick')) throw new Error(`unexpected agent recipe: ${command}`);
      tickResult = await tickAgent(card, body, ports, now);
      return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok' }), stderr: '' };
    } },
    quiet: true,
  });
  expect(agentGraph.status).toBe('done');
  expect(tickResult).toBeDefined();
  expect(tickResult!.acted).toEqual([]);
  const createdRun = loadRun(root, V);
  expect(createdRun).not.toBeNull();
  expect(createdRun!.createdBy).toBe('sim');
  expect(createdRun!.profile).toBe('quick-surgery');

  // Exercise the product's tick CLI, including admission over all runs, with external shell/git boundaries mocked.
  // This is not yet connected to the scheduled trigger launcher above.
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
    handCut: () => null,
    cutCommit: () => ({ sha: 'a'.repeat(40), tip: 'a'.repeat(40), behind: 0 }),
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
  const tick = async () => {
    const beats: Array<{ saw: number; err?: string }> = [];
    const program = new Command().exitOverride();
    registerReleaseGraphCommands(program.command('release'), {
      stateRoot: root,
      graphConfig: () => ({ mode: 'live', version: V }),
      schedule: () => null,
      heartbeat: event => { beats.push(event); ctx.recorder.event('release.executor-heartbeat', event); },
      exec: () => execDeps,
    });
    await program.parseAsync(['release', 'graph', 'tick', '--json'], { from: 'user' });
    expect(beats).toHaveLength(1);
    expect(beats[0]!.err).toBeUndefined();
    expect(beats[0]!.saw).toBeGreaterThan(0);
  };
  await tick();
  await tick();
  const afterCut = loadRun(root, V)!;
  ctx.recorder.event('release.graph-steps', { acted: tickResult!.acted, executedSteps });
  expect(executedSteps).toContain('cut');
  expect(executedSteps).toContain('roster');
  expect(executedSteps).toContain('schedule');
  expect(afterCut.steps.cut?.status).toBe('done');
  expect(afterCut.steps.roster?.status).toBe('done');
  expect(afterCut.steps.schedule?.status).toBe('done');
  expect(existsSync(join(root, 'release-graph', V, 'state.json'))).toBe(true);

  } finally { if (previousDir) setElanousConfigDir(previousDir, previousSource); else resetElanousConfigDir(); }
}
