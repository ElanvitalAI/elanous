import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TICK-SPAWN-THINK-CAP-DEMAND',
  title: 'Think capacity follows load and demand',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'think-cap');
    mkdirSync(join(root, 'loop-logs'), { recursive: true });
    const db = openTriggerRegistry(root);
    const now = new Date('2026-12-20T09:15:00Z');
    let pid = 1000, load1: number | null = 0;
    const starts: string[] = [];
    try {
      const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
        launcher: { root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
          alive: () => true, stop: () => 'stopped',
          load() { if (load1 === null) throw new Error('unavailable'); return { load1, ncpu: 8 }; },
          async start(row) { starts.push(row.graphId); return { pid: ++pid, pidStartedAt: now.toISOString() }; },
        } }, repo, root);
      // Model ordinary work with a fixed floor and ceiling, independently of live policy changes. Each loop's history makes it a long run, so the
      // short share stays as the policy has it and none of these loops uses it.
      deps.tickLimit = 4;
      deps.vars.seatState = root;
      const rows: Array<Record<string, unknown>> = [];
      if (!deps.tickThink) throw new Error('Expected think policy, observed missing policy.');
      deps.tickThink = { ceiling: 24, report: row => rows.push(row as Record<string, unknown>) };
      const queue = (id: string, source = 'pr-triage') => {
        const { condition, ...decl } = readTriggerDecl('graphs/triggers/' + source + '.yaml', repo);
        registerTrigger(db, { ...decl, graphId: id }, { now, packageRoot: repo });
        const short = deps.tickShort;
        if (!short) throw new Error('Expected short policy, observed missing policy.');
        const end = new Date(now.getTime() - 1000).toISOString();
        const start = new Date(now.getTime() - 1000 - short.limitMs - 60_000).toISOString();
        db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` )
          .run('history-' + id, id, start, 1, 'history-' + id, join(repo, 'graphs/triggers/' + source + '.yaml'), start, Math.ceil((short.limitMs + 60_000) / 1000) + 1, 'done', end, '{}');
        requestFire(db, id, now);
      };
      const floor = deps.tickLimit;
      if (floor === undefined) throw new Error('Expected tick limit, observed missing policy.');
      for (let i = 0; i < floor; i++) queue('holder-' + i);
      await tickTriggers(db, deps);
      const waiting = Math.min(15, deps.tickThink.ceiling - deps.tickShort!.max - floor - 1);
      if (waiting < 1) throw new Error(`Expected room for demand above the floor, observed ${waiting}.`);
      for (let i = 0; i < waiting; i++) queue('waiting-' + i);
      load1 = 12;
      const blocked = await tickTriggers(db, deps);
      load1 = 0;
      await tickTriggers(db, deps);
      queue('next');
      load1 = null;
      const closed = await tickTriggers(db, deps);
      const seen = { blocked: blocked.filter(e => e.event === 'deferred' && e.detail?.includes(`tick_spawn: ${floor}/${floor}`)).length,
        starts: starts.length, waiting: rows[2]?.waiting, cap: rows[2]?.cap, reason: rows[2]?.reason,
        closedCap: rows[3]?.cap, closedReason: rows[3]?.reason,
        closedDeferred: closed.some(e => e.detail?.includes(`tick_spawn: ${floor + waiting}/${floor}`)) };
      const want = { blocked: waiting, starts: floor + waiting, waiting, cap: floor + waiting, reason: 'demand', closedCap: floor, closedReason: 'load-unreadable', closedDeferred: true };
      ctx.recorder.event('think-cap', seen);
      if (JSON.stringify(seen) !== JSON.stringify(want)) {
        const message = `Think capacity expected ${JSON.stringify(want)}, observed ${JSON.stringify(seen)}.`;
        return { ok: false, reason: message, diff: message };
      }
      return { ok: true };
    } finally { db.close(); }
  },
}];
