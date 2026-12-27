import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function restartSteward(root: string, options: { disableRestart?: boolean } = {}) {
  const repo = resolve(import.meta.dir, '../../../..');
  const home = join(root, 'loop-agents/steward-mail');
  mkdirSync(home, { recursive: true });
  const file = join(home, 'last-tick.json');
  let now = new Date('2026-12-21T08:06:17.686Z');
  const starts: string[] = [];
  const deps: TriggerTickDeps = {
    now: () => now, vars: { stateRoot: root, seatState: root },
    probes: {
      now: () => now, mtimeMs: () => null, watch: async () => null, readJson: () => undefined, readLines: () => [],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null,
    },
    runGraph: async (row, input, runId) => {
      starts.push(row.graphId + ' ' + input.reason?.split(':')[0]);
      writeFileSync(file, JSON.stringify({ at: now }));
      utimesSync(file, now, now);
      return { status: 'done', runId };
    },
    postCard: async () => 'card', scheduleAction: async () => {},
  };
  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, readTriggerDecl('graphs/triggers/steward-mail.yaml', repo), { now, packageRoot: repo });
    await tickTriggers(db, deps, { only: 'steward-mail' });
    // Legacy crash image after marking the five-minute deadline but before claiming the fire.
    db.query("UPDATE graph_trigger_conditions SET max_wait_done = 'max-wait@2026-12-21T08:11:17.686Z' WHERE graph_id = 'steward-mail'").run();
  } finally { db.close(); }
  const reopened = openTriggerRegistry(root);
  try {
    const before = JSON.parse(readFileSync(file, 'utf8')).at;
    for (const stamp of ['2026-12-21T08:31:00Z', '2026-12-21T08:32:00Z']) {
      now = new Date(stamp);
      if (!options.disableRestart) await tickTriggers(reopened, deps, { only: 'steward-mail' });
    }
    return { before, starts, after: JSON.parse(readFileSync(file, 'utf8')).at };
  } finally { reopened.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-B57D5757392989BC79BB-19',
  title: 'Resume steward-mail after an interrupted max-wait fire',
  async run(ctx) {
    const result = await restartSteward(ctx.universeRoot);
    ctx.recorder.event('steward-restart', result);
    if (result.before !== '2026-12-21T08:06:17.686Z' || result.after !== '2026-12-21T08:31:00.000Z' ||
        result.starts.join(',') !== 'steward-mail condition,steward-mail max-wait')
      return simWorldFailure(JSON.stringify(result), 'Expected one overdue steward-mail fire after restart');
    return { ok: true };
  },
}];
