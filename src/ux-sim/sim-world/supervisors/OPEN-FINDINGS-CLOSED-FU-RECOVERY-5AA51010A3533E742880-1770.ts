import { Command } from 'commander';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadHostSchedulePolicy, migrateCrontabToTriggers } from '../../../loops/host-schedule-migrate.js';
import { hostScheduleRun } from '../../../loops/host-schedule-run.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listLaunches, loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import {
  listFires,
  listTriggers,
  openTriggerRegistry,
  readTriggerDecl,
  registerTrigger,
  tickTriggers,
  triggerScope,
  type TriggerRunInput,
  type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const IMAGE_BAKE_CRONTAB = [
  'CRON_TZ=Asia/Seoul',
  "40 3 * * * /home/op/.elanous/bin/hq-fence cron 'cd /home/op && BAKE_EDGE_DIR=/home/op/hq/work/RES-IMAGE-2B233-79178 ELANOUS_BUILD_REGISTRY_TAG_KEEP=100 GIT_TERMINAL_PROMPT=0 /usr/bin/nice -n 19 /bin/sh /home/op/hq/seat-state/RES/tools/image-bake-daily-mshq-79178.sh >> /home/op/hq/seat-state/OP/tools/image-bake-daily.cron.log 2>&1'",
].join('\n');

function makeTickDeps(opts: {
  db: ReturnType<typeof openTriggerRegistry>;
  home: string;
  stateRoot: string;
  seatState: string;
  triggersDir: string;
  graphId: string;
  isHqHolder: boolean;
  now: Date;
  cards: { owner: string; body: string }[];
}): TriggerTickDeps {
  return {
    now: () => opts.now,
    vars: { stateRoot: opts.stateRoot, seatState: opts.seatState },
    hqGate: () => opts.isHqHolder
      ? { run: true, reason: 'holder', holder: 'mshq', generation: 1 }
      : { run: false, reason: 'not-holder', holder: 'mshq', generation: 1 },
    launcher: {
      root: opts.triggersDir,
      timeouts: loadRunTimeoutPolicy(),
      start: async (launch) => {
        await runLaunchChild(opts.db, launch.runId, opts.stateRoot, async (graphPath, launchInput) => {
          const graph = parseYaml(readFileSync(graphPath, 'utf8')) as {
            entry_node: string;
            nodes: Array<{ node_id: string; input?: Record<string, unknown> }>;
          };
          const nodeInput = graph.nodes.find((n) => n.node_id === graph.entry_node)?.input;
          const res = await hostScheduleRun(
            { graphId: opts.graphId, runId: launch.runId, input: launchInput as TriggerRunInput, nodeInput },
            { home: opts.home, runtimeRoot: REPO },
          );
          return {
            status: res.outcome === 'ok' ? 'done' : 'failed',
            ...(res.error ? { error: `${graph.entry_node}: ${res.error}` } : {}),
          };
        }, () => opts.now);
        return { pid: process.pid, pidStartedAt: opts.now.toISOString() };
      },
      alive: () => false,
      stop: () => 'stopped',
    },
    runGraph: async () => { throw new Error('expected detached launch'); },
    probes: defaultConditionProbes({ now: () => opts.now }),
    postCard: async (owner, body) => { opts.cards.push({ owner, body }); return 'card-1'; },
    scheduleAction: async () => {},
  };
}

async function runRegisterUpdateCli(opts: { root: string; stateRoot: string }): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const program = new Command();
  registerTriggerCommands(program.command('loop'), {
    root: opts.root,
    stateRoot: opts.stateRoot,
    reconcileTabs: async () => {},
  });
  const logs: string[] = [];
  const errs: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origExitCode = process.exitCode;
  process.exitCode = 0;
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { errs.push(args.map(String).join(' ')); };
  try {
    await program.parseAsync(['loop', 'trigger', 'register', '--update', '--state-root', opts.stateRoot, '--json'], { from: 'user' });
    return { exitCode: typeof process.exitCode === 'number' ? process.exitCode : 0, stdout: logs.join('\n'), stderr: errs.join('\n') };
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exitCode = origExitCode;
  }
}

function seedPre52296HostScopedTrigger(triggersDir: string, stateRoot: string, now: Date): string {
  const basePolicy = loadHostSchedulePolicy(REPO);
  // Pre-#52296 policy had image-bake classified as scope: host.
  const prePolicy = {
    ...basePolicy,
    host: [...basePolicy.host, { id: 'image-bake', tokens: ['bake_edge_dir'], reason: 'host-local image build' }],
  };
  const preMigrated = migrateCrontabToTriggers({
    crontab: IMAGE_BAKE_CRONTAB,
    dirs: { repo: triggersDir, ops: triggersDir },
    home: '/home/op',
    policy: prePolicy,
  });
  const graphId = preMigrated.rows[0]?.graphId;
  if (!graphId) throw new Error('failed to seed pre-#52296 trigger');
  const yamlPath = join(triggersDir, `${graphId}.yaml`);
  const decl = readTriggerDecl(yamlPath, triggersDir);
  if (triggerScope(decl) !== 'host') throw new Error(`expected pre-#52296 seed scope=host, got ${triggerScope(decl)}`);

  const db = openTriggerRegistry(stateRoot, REPO);
  try {
    registerTrigger(db, decl, { now: new Date(now.getTime() - 60_000), packageRoot: REPO });
  } finally {
    db.close();
  }
  return graphId;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  // 1. Setup isolated standby host holding an already-registered pre-#52296 scope: host image-bake trigger.
  const standbyRoot = join(ctx.universeRoot, 'standby-msb1');
  const standbyHome = join(standbyRoot, 'home');
  const standbyState = join(standbyRoot, 'state');
  const standbySeatState = join(standbyRoot, 'seat-state');
  const standbyTriggersDir = join(standbySeatState, 'OPS', 'triggers');
  mkdirSync(standbyHome, { recursive: true });
  mkdirSync(standbyTriggersDir, { recursive: true });

  // 03:40:00 KST = 18:40:00Z previous day
  const beforeNow = new Date('2026-12-22T18:40:00.000Z');
  const graphId = seedPre52296HostScopedTrigger(standbyTriggersDir, standbyState, beforeNow);

  // 2. Tick BEFORE regeneration/re-registration on standby host: old scope: host runs and fails with exit code 2.
  let beforeEvents: Array<{ event: string; detail?: string }> = [];
  let beforeLaunches = 0;
  {
    const db = openTriggerRegistry(standbyState, REPO);
    try {
      const cards: { owner: string; body: string }[] = [];
      const deps = makeTickDeps({
        db,
        home: standbyHome,
        stateRoot: standbyState,
        seatState: standbySeatState,
        triggersDir: standbyTriggersDir,
        graphId,
        isHqHolder: false,
        now: beforeNow,
        cards,
      });
      const e1 = await tickTriggers(db, deps);
      const e2 = await tickTriggers(db, deps);
      beforeEvents = [...e1, ...e2].map((e) => ({ event: e.event, detail: e.detail }));
      beforeLaunches = listLaunches(db, { graphId }).length;
    } finally {
      db.close();
    }
  }
  ctx.recorder.event('standby.before-update', { beforeLaunches, beforeEvents });
  if (beforeLaunches !== 1) {
    return fail('expected-pre-update-host-scope-to-launch', { beforeLaunches, beforeEvents });
  }

  // 3. Re-run real trigger register --update pass against main's host-schedule.yaml policy.
  const cliResult = await runRegisterUpdateCli({ root: REPO, stateRoot: standbyState });
  ctx.recorder.event('standby.register-update', cliResult);
  if (cliResult.exitCode !== 0) {
    return fail('register-update-failed', cliResult);
  }

  // 4. Verify scope in isolated registry is now hq, and tick AFTER update on standby host fences it (0 new launches).
  const afterNow = new Date('2026-12-23T18:40:00.000Z');
  let afterScope: 'hq' | 'host' | null = null;
  let afterEvents: Array<{ event: string; detail?: string }> = [];
  let afterLaunches = 0;
  let afterFires = 0;
  {
    const db = openTriggerRegistry(standbyState, REPO);
    try {
      const row = listTriggers(db).find((r) => r.graphId === graphId);
      afterScope = row ? triggerScope(row) : null;
      const cards: { owner: string; body: string }[] = [];
      const deps = makeTickDeps({
        db,
        home: standbyHome,
        stateRoot: standbyState,
        seatState: standbySeatState,
        triggersDir: standbyTriggersDir,
        graphId,
        isHqHolder: false,
        now: afterNow,
        cards,
      });
      const e1 = await tickTriggers(db, deps);
      const e2 = await tickTriggers(db, deps);
      afterEvents = [...e1, ...e2].map((e) => ({ event: e.event, detail: e.detail }));
      afterLaunches = listLaunches(db, { graphId }).length;
      afterFires = listFires(db, graphId).length;
    } finally {
      db.close();
    }
  }
  ctx.recorder.event('standby.after-update', { afterScope, afterLaunches, afterFires, afterEvents });
  if (afterScope !== 'hq') {
    return fail('registered-trigger-scope-not-updated-to-hq', { afterScope, cliResult });
  }
  if (afterLaunches !== beforeLaunches || !afterEvents.some((e) => e.event === 'hq-fenced')) {
    return fail('standby-after-update-should-fence-hq-trigger', { afterLaunches, beforeLaunches, afterEvents });
  }

  // 5. Verify HQ holder still runs and succeeds with the updated trigger.
  const hqRoot = join(ctx.universeRoot, 'hq-mshq');
  const hqHome = join(hqRoot, 'home');
  const hqState = join(hqRoot, 'state');
  const hqSeatState = join(hqRoot, 'seat-state');
  const hqResTools = join(hqHome, 'hq', 'seat-state', 'RES', 'tools');
  const hqOpTools = join(hqHome, 'hq', 'seat-state', 'OP', 'tools');
  mkdirSync(hqResTools, { recursive: true });
  mkdirSync(hqOpTools, { recursive: true });
  mkdirSync(hqSeatState, { recursive: true });
  const scriptPath = join(hqResTools, 'image-bake-daily-mshq-79178.sh');
  writeFileSync(scriptPath, '#!/bin/sh\necho baked\n');
  chmodSync(scriptPath, 0o755);

  const hqDb = openTriggerRegistry(hqState, REPO);
  try {
    const decl = readTriggerDecl(join(standbyTriggersDir, `${graphId}.yaml`), standbyTriggersDir);
    registerTrigger(hqDb, decl, { now: new Date(afterNow.getTime() - 60_000), packageRoot: REPO });
    const cards: { owner: string; body: string }[] = [];
    const deps = makeTickDeps({
      db: hqDb,
      home: hqHome,
      stateRoot: hqState,
      seatState: hqSeatState,
      triggersDir: standbyTriggersDir,
      graphId,
      isHqHolder: true,
      now: afterNow,
      cards,
    });
    await tickTriggers(hqDb, deps);
    await tickTriggers(hqDb, deps);
    const hqLaunches = listLaunches(hqDb, { graphId });
    const stampExists = existsSync(join(hqState, 'loops', 'host-schedule', `${graphId}.stamp`));
    ctx.recorder.event('hq.after-update', { launches: hqLaunches.map((l) => l.status), stampExists });
    if (hqLaunches.length !== 1 || hqLaunches[0]?.status !== 'done' || !stampExists) {
      return fail('hq-should-run-and-succeed', { hqLaunches, stampExists });
    }
  } finally {
    hqDb.close();
  }

  // 6. Edge E1: damaged/missing input refuses with reason and changes nothing in the registry.
  const edgeRoot = join(ctx.universeRoot, 'edge-damaged');
  const edgeState = join(edgeRoot, 'state');
  const edgeTriggersDir = join(edgeRoot, 'seat-state', 'OPS', 'triggers');
  mkdirSync(edgeTriggersDir, { recursive: true });
  const edgeGraphId = seedPre52296HostScopedTrigger(edgeTriggersDir, edgeState, beforeNow);
  // Corrupt the trigger YAML on disk so it is damaged.
  writeFileSync(join(edgeTriggersDir, `${edgeGraphId}.yaml`), 'graph_id: [broken\n');

  const edgeCli = await runRegisterUpdateCli({ root: REPO, stateRoot: edgeState });
  ctx.recorder.event('edge.damaged-yaml', edgeCli);
  const edgeDb = openTriggerRegistry(edgeState, REPO);
  try {
    const edgeRow = listTriggers(edgeDb).find((r) => r.graphId === edgeGraphId);
    const edgeScope = edgeRow ? triggerScope(edgeRow) : null;
    if (edgeCli.exitCode === 0 || edgeScope !== 'host') {
      return fail('edge-damaged-input-should-refuse-and-change-nothing', { edgeCli, edgeScope });
    }
  } finally {
    edgeDb.close();
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-FU-RECOVERY-5AA51010A3533E742880-1770',
  title: 'Already-registered scope: host image-bake trigger updates to scope: hq on register --update and is fenced on standby hosts',
  run,
}];
