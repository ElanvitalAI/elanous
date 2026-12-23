import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadHostSchedulePolicy, migrateCrontabToTriggers } from '../../../loops/host-schedule-migrate.js';
import { hostScheduleRun } from '../../../loops/host-schedule-run.js';
import { listLaunches, loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import {
  listFires,
  openTriggerRegistry,
  readTriggerDecl,
  registerTrigger,
  tickTriggers,
  type TriggerRunInput,
  type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

async function exerciseHost(opts: {
  root: string;
  triggersDir: string;
  graphId: string;
  isHqHolder: boolean;
  hasLocalBakeScript: boolean;
  now: Date;
}) {
  const home = join(opts.root, 'home');
  const stateRoot = join(opts.root, 'state');
  const seatState = join(opts.root, 'seat-state');
  mkdirSync(home, { recursive: true });
  mkdirSync(seatState, { recursive: true });

  if (opts.hasLocalBakeScript) {
    const resTools = join(home, 'hq', 'seat-state', 'RES', 'tools');
    const opTools = join(home, 'hq', 'seat-state', 'OP', 'tools');
    mkdirSync(resTools, { recursive: true });
    mkdirSync(opTools, { recursive: true });
    const scriptPath = join(resTools, 'image-bake-daily-mshq-79178.sh');
    writeFileSync(scriptPath, '#!/bin/sh\necho baked\n');
    chmodSync(scriptPath, 0o755);
  }

  const db = openTriggerRegistry(stateRoot, REPO);
  try {
    const yamlPath = join(opts.triggersDir, `${opts.graphId}.yaml`);
    const decl = readTriggerDecl(yamlPath, opts.triggersDir);
    registerTrigger(db, decl, { now: new Date(opts.now.getTime() - 60_000) });

    const cards: { owner: string; body: string }[] = [];
    const deps: TriggerTickDeps = {
      now: () => opts.now,
      vars: { stateRoot, seatState },
      hqGate: () => opts.isHqHolder
        ? { run: true, reason: 'holder', holder: 'mshq', generation: 1 }
        : { run: false, reason: 'not-holder', holder: 'mshq', generation: 1 },
      launcher: {
        root: opts.triggersDir,
        timeouts: loadRunTimeoutPolicy(),
        start: async (launch) => {
          await runLaunchChild(db, launch.runId, stateRoot, async (graphPath, launchInput) => {
            const graph = parseYaml(readFileSync(graphPath, 'utf8')) as {
              entry_node: string;
              nodes: Array<{ node_id: string; input?: Record<string, unknown> }>;
            };
            const nodeInput = graph.nodes.find((n) => n.node_id === graph.entry_node)?.input;
            const res = await hostScheduleRun(
              { graphId: opts.graphId, runId: launch.runId, input: launchInput as TriggerRunInput, nodeInput },
              { home, runtimeRoot: REPO },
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
      postCard: async (owner, body) => { cards.push({ owner, body }); return 'card-1'; },
      scheduleAction: async () => {},
    };

    const firstEvents = await tickTriggers(db, deps);
    const secondEvents = await tickTriggers(db, deps);
    const launches = listLaunches(db, { graphId: opts.graphId });
    const fires = listFires(db, opts.graphId);
    const stampExists = existsSync(join(stateRoot, 'loops', 'host-schedule', `${opts.graphId}.stamp`));

    return {
      scope: decl.scope ?? 'hq',
      events: [...firstEvents, ...secondEvents].map((e) => ({ event: e.event, detail: e.detail })),
      launches: launches.map((l) => ({ status: l.status, error: l.error })),
      fires: fires.map((f) => ({ status: f.status, error: f.error })),
      cards,
      stampExists,
    };
  } finally {
    db.close();
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  const triggersDir = join(ctx.universeRoot, 'shared-ops-triggers');
  const crontab = [
    'CRON_TZ=Asia/Seoul',
    "40 3 * * * /home/op/.elanous/bin/hq-fence cron 'cd /home/op && BAKE_EDGE_DIR=/home/op/hq/work/RES-IMAGE-2B233-79178 ELANOUS_BUILD_REGISTRY_TAG_KEEP=100 GIT_TERMINAL_PROMPT=0 /usr/bin/nice -n 19 /bin/sh /home/op/hq/seat-state/RES/tools/image-bake-daily-mshq-79178.sh >> /home/op/hq/seat-state/OP/tools/image-bake-daily.cron.log 2>&1'",
  ].join('\n');

  const migrated = migrateCrontabToTriggers({
    crontab,
    dirs: { repo: triggersDir, ops: triggersDir },
    home: '/home/op',
    policy: loadHostSchedulePolicy(REPO),
  });
  const row = migrated.rows[0];
  if (!row?.graphId) return fail('migrate-no-graph-id', migrated);

  // 03:40:00 KST = 18:40:00Z previous day
  const now = new Date('2026-12-22T18:40:00.000Z');

  // Non-HQ standby host mirrors shared OPS/triggers without HQ-only image-bake* scripts/dirs.
  const standby = await exerciseHost({
    root: join(ctx.universeRoot, 'standby-msb1'),
    triggersDir,
    graphId: row.graphId,
    isHqHolder: false,
    hasLocalBakeScript: false,
    now,
  });
  ctx.recorder.event('image-bake.standby', standby);

  if (standby.scope !== 'hq' || standby.launches.length !== 0 || standby.fires.length !== 0) {
    return fail('standby-should-fence-hq-image-bake', standby);
  }
  if (!standby.events.some((e) => e.event === 'hq-fenced')) {
    return fail('standby-missing-hq-fenced', standby);
  }

  // Primary HQ host holds the lease and has the local image-bake script and log dir.
  const hq = await exerciseHost({
    root: join(ctx.universeRoot, 'hq-mshq'),
    triggersDir,
    graphId: row.graphId,
    isHqHolder: true,
    hasLocalBakeScript: true,
    now,
  });
  ctx.recorder.event('image-bake.hq', hq);

  if (hq.launches.length !== 1 || hq.launches[0]?.status !== 'done' || !hq.stampExists) {
    return fail('hq-should-run-and-succeed', hq);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5AA51010A3533E742880-1770-PROOF',
  title: 'Migrated image-bake trigger is HQ-scoped and fenced on standby hosts instead of failing with exit code 2',
  run,
}];
