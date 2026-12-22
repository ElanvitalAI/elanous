import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { claimLaunch, readLaunch, recordLaunchPid } from '../../../loops/trigger-launch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RESIDENT-TICK-EXEC',
  title: 'A loop agent reuses its detached trigger runner until the graph changes or the worker is lost',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'runner-'));
    mkdirSync(join(root, 'loop-logs'), { recursive: true, mode: 0o700 });
    const dir = join(root, 'graphs', 'triggers');
    mkdirSync(dir, { recursive: true });
    const graphId = 'resident-probe';
    const graphPath = join(dir, graphId + '.yaml');
    writeFileSync(graphPath, `graph_id: resident-probe
version: 1
loop: { from_agent: resident-probe }
entry_node: tick
terminal_nodes: [done, failed]
nodes:
  - { node_id: tick, kind: agent, recipe: 'cmd:probe', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }
`);
    writeFileSync(join(dir, 'recipes.yaml'), "probe:\n  command: 'echo \"{\\\"outcome\\\":\\\"ok\\\"}\"'\n");
    const db = openTriggerRegistry(root);
    db.exec('CREATE TABLE IF NOT EXISTS tick_groups (id TEXT PRIMARY KEY, graph TEXT, pid INTEGER, started TEXT)');
    const launcher = liveLauncher(resolve(import.meta.dir, '../../../..'), root);
    const hasWorkers = () => db.query("SELECT 1 FROM sqlite_master WHERE name='tick_workers'").get();
    async function launch(input: object) {
      const runId = randomUUID();
      claimLaunch(db, { runId, graphId, graphPath, window: runId, attempt: 1, launchKey: runId,
        timeoutSec: 30, startedAt: new Date().toISOString(), inputJson: JSON.stringify(input) });
      const proc = await launcher.start(readLaunch(db, runId)!);
      db.query('INSERT INTO tick_groups VALUES (?, ?, ?, ?)').run(runId, graphId, proc.pid, proc.pidStartedAt);
      recordLaunchPid(db, runId, proc.pid, proc.pidStartedAt);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const row = readLaunch(db, runId)!;
        if (row.status === 'done') {
          // A completed launch releases its budget only once the worker is ready.
          while (db.query('SELECT 1 FROM tick_groups WHERE id=?').get(runId) && Date.now() < deadline) {
            if (!launcher.alive(proc.pid, proc.pidStartedAt)) break;
            await Bun.sleep(50);
          }
          ctx.recorder.event('trigger.launch', { runId, ...proc });
          return proc.pid;
        }
        if (row.status !== 'running') throw new Error(row.error ?? row.status);
        await Bun.sleep(50);
      }
      throw new Error('runner timeout ' + runId);
    }
    try {
      const first = await launch({});
      const second = await launch({ payload: 'x'.repeat(256 * 1024) });
      if (second !== first) return { ok: false, diff: `second tick started a new runner ${first} → ${second}` };
      appendFileSync(graphPath, '# new revision\n');
      const changed = await launch({});
      if (changed === second) return { ok: false, diff: 'stale revision reused' };
      db.exec('UPDATE tick_workers SET pid = -1');
      const recovered = await launch({});
      if (recovered === changed) return { ok: false, diff: 'lost runner reused' };
      return { ok: true };
    } finally {
      if (hasWorkers()) db.exec('DELETE FROM tick_workers');
      db.close();
    }
  },
}];
