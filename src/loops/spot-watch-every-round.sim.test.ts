import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConditionProbes } from './trigger-conditions.js';
import { loadRunTimeoutPolicy, runLaunchChild } from './trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from './trigger-registry.js';

const EVERY_ROUND = ['guardian-spot-watch', 'spot-checkpoint', 'four-hour-clear-sweep', 'host-registry-reconcile', 'hq-standby',
  'cron-mirror-freshness-watch-cdf4', 'cron-ops-health-check-436d'];

test('ten calm minutes: the watches of spots, copies, main, machines, mirrors and the standby run in every one, an ordinary loop with the same results does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-every-round-')), t0 = Date.UTC(2026, 11, 23, 6, 0);
  const db = openTriggerRegistry(root);
  let now = new Date(t0);
  try {
    writeFileSync(join(root, 'recipes.yaml'), `observe:\n  command: ${JSON.stringify(`echo '{"outcome":"ok","wrote":[]}'`)}\n`);
    writeFileSync(join(root, 'goal'), 'ok');
    const launched: Record<string, number> = {}, skipped: Record<string, number> = {};
    const deps: TriggerTickDeps = {
      now: () => now, probes: defaultConditionProbes(), vars: { stateRoot: root, seatState: root },
      runGraph: async () => { throw new Error('expected a detached launch'); }, scheduleAction: async () => { throw new Error('unexpected'); },
      postCard: async () => 'card',
      launcher: {
        root, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
        start: async ({ runId }) => { await runLaunchChild(db, runId, root, undefined, () => now); return { pid: process.pid, pidStartedAt: now.toISOString() }; },
      },
    };
    for (const [i, graphId] of [...EVERY_ROUND, 'an-ordinary-loop'].entries()) {
      const file = join(root, `${graphId}.yaml`);
      // 출처: #33859 graph fixture convention (version 1, max_visits 1)
      writeFileSync(file, `graph_id: ${graphId}\nversion: 1\nentry_node: observe\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: observe, kind: agent, recipe: 'cmd:observe', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - { from: observe, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`);
      registerTrigger(db, { graphId, file, owner: 'SIM', cron: '* * * * *', timeZone: 'UTC', goal: { kind: 'ledger-line', path: join(root, 'goal'), contains: 'ok' },
        goalDeadlineMin: 5, maxAttempts: 1, backoffSec: [1], cutoverAfter: 0, staleAfterMin: 15 });
      for (let minute = 0; minute < 10; minute++) {
        now = new Date(t0 + (i * 20 + minute) * 60_000);
        for (const e of await tickTriggers(db, deps, { only: graphId })) {
          if (e.event === 'launched') launched[graphId] = (launched[graphId] ?? 0) + 1;
          if (e.event === 'memo-skipped') skipped[graphId] = (skipped[graphId] ?? 0) + 1;
        }
      }
    }
    expect(launched).toMatchObject(Object.fromEntries(EVERY_ROUND.map(id => [id, 10])));
    expect(Object.keys(skipped)).toEqual(['an-ordinary-loop']);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}, 60_000);
