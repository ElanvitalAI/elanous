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
      deps.vars.seatState = root;
      const rows: Array<Record<string, unknown>> = [];
      if (!deps.tickThink) throw new Error('think policy missing');
      deps.tickThink = { ...deps.tickThink, report: row => rows.push(row as Record<string, unknown>) };
      const queue = (id: string, source = 'pr-triage') => {
        const { condition, ...decl } = readTriggerDecl('graphs/triggers/' + source + '.yaml', repo);
        registerTrigger(db, { ...decl, graphId: id }, { now, packageRoot: repo });
        requestFire(db, id, now);
      };
      for (let i = 0; i < 4; i++) queue('holder-' + i);
      await tickTriggers(db, deps);
      for (let i = 0; i < 15; i++) queue('waiting-' + i);
      load1 = 12;
      const blocked = await tickTriggers(db, deps);
      load1 = 1;
      await tickTriggers(db, deps);
      queue('next');
      load1 = null;
      const closed = await tickTriggers(db, deps);
      const seen = { blocked: blocked.filter(e => e.event === 'deferred' && e.detail?.includes('tick_spawn: 4/4')).length,
        starts: starts.length, waiting: rows[2]?.waiting, cap: rows[2]?.cap, reason: rows[2]?.reason,
        closedCap: rows[3]?.cap, closedReason: rows[3]?.reason,
        closedDeferred: closed.some(e => e.detail?.includes('tick_spawn: 19/4')) };
      const want = { blocked: 15, starts: 19, waiting: 15, cap: 19, reason: 'demand', closedCap: 4, closedReason: 'load-unreadable', closedDeferred: true };
      ctx.recorder.event('think-cap', seen);
      if (JSON.stringify(seen) !== JSON.stringify(want)) return { ok: false, reason: 'think capacity mismatch', diff: JSON.stringify({ seen, want }) };
      return { ok: true };
    } finally { db.close(); }
  },
}];
