// Synthetic devices, real registry and scheduler: 273 folded windows across 61 loops.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldedWindows } from '../../../loops/trigger-ledger-read.js';
import { claimLaunch, finishLaunch, recordLaunchPid, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';

export async function replayFoldedWindows(root: string) {
  const base = Date.parse('2026-12-23T00:00:00Z');
  const minute = 60_000;
  const ids = ['cron-away-tick-9c25', 'cron-harness-queue-tick-1435', 'cos-capacity', ...Array.from({ length: 58 }, (_, i) => `other-${String(i).padStart(2, '0')}`)];
  const work = 'sim-line-progress';
  const failed = 'sim-failed';
  const all = [...ids, work];
  const graphRoot = join(root, 'package');
  mkdirSync(join(graphRoot, 'graphs/triggers'), { recursive: true });
  for (const id of all) writeFileSync(join(graphRoot, 'graphs/triggers', `${id}.yaml`), `graph_id: ${id}\n`);
  const schedules = ids.map((_, i) => {
    const count = i < 2 ? 15 : i === 2 ? 13 : i === 3 ? 6 : 5;
    return Array.from({ length: count }, (_, n) => Math.floor(n * 29 / (count - 1)));
  });
  const db = openTriggerRegistry(root);
  let clock = base;
  let pid = 10000;
  const alive = new Set<number>([10000]);
  const starts: number[] = [];
  const stops: number[] = [];
  const policy: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 100 };
  const blocked = { name: 'blocked', max: 1, dedicated: true };
  const separate = { name: 'independent', max: 1, dedicated: true };
  const stages = new Map(all.map(id => [id, id === work ? separate : blocked]));
  stages.set(failed, blocked);
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot: root, seatState: root },
    runGraph: async () => { throw Error('unexpected in-process run'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    tickLimit: 1, tickStages: stages,
    launcher: { root: graphRoot, timeouts: policy,
      start: async l => { const p = ++pid; alive.add(p); starts.push(clock); return { pid: p, pidStartedAt: new Date(clock).toISOString() }; },
      alive: p => alive.has(p), stop: p => { stops.push(p); alive.delete(p); return 'stopped'; },
    },
  };
  const decl = (id: string, cron: string): TriggerDecl => ({ graphId: id, file: `graphs/triggers/${id}.yaml`, owner: 'SIM', group: `SIM-${id}`, cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${id}.json` }, goalDeadlineMin: 1, maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 60 });
  try {
    for (const [i, id] of ids.entries()) registerTrigger(db, decl(id, `${schedules[i]!.join(',')} * * * *`), { now: new Date(base - minute) });
    registerTrigger(db, decl(work, '* * * * *'), { now: new Date(base - minute) });
    // Create admission tables via a genuine tick while no trigger is selected.
    await tickTriggers(db, deps, { rows: [] });
    const started = new Date(base).toISOString();
    claimLaunch(db, { runId: 'failed-run', graphId: failed, window: started, attempt: 1, launchKey: 'failed', graphPath: join(graphRoot, 'graphs/triggers', `${work}.yaml`), startedAt: started, timeoutSec: 1800, inputJson: '{}' });
    recordLaunchPid(db, 'failed-run', 10000, started);
    finishLaunch(db, 'failed-run', 'failed', started, 'synthetic failure');
    db.query('INSERT INTO tick_groups VALUES (?, ?, ?, ?)').run('failed-run', failed, 10000, started);
    const progress: number[] = [];
    for (let m = 0; m < 30; m++) {
      clock = base + m * minute;
      const due = ids.filter((_, i) => schedules[i]!.includes(m));
      const events = await tickTriggers(db, deps, { rows: [...due, work] });
      progress.push(events.filter(e => e.graphId === work && e.event === 'launched').length);
      // Fake external device finishes this minute's independent work; only the failed group remains live.
      for (const p of alive) if (p !== 10000) alive.delete(p);
      for (const l of db.query("SELECT run_id FROM graph_trigger_launches WHERE graph_id = ? AND status = 'running'").all(work) as { run_id: string }[])
        finishLaunch(db, l.run_id, 'done', new Date(clock).toISOString());
      // A successful fake goal is external evidence of that job's completion.
      mkdirSync(join(root, 'goals'), { recursive: true });
      writeFileSync(join(root, 'goals', `${work}.json`), '{}');
    }
    const reading = foldedWindows(root, new Date(base).toISOString());
    clock = base + 30 * minute + 1000;
    const after = await tickTriggers(db, deps, { rows: [ids[0]!] });
    const failure = db.query('SELECT status, error FROM graph_trigger_launches WHERE run_id = ?').get('failed-run');
    return { reading, progress, starts: starts.length, stops, after, failure };
  } finally { db.close(); }
}
