// 칸: HQ-LOAD-TICK-SPAWN-BUDGET · SCENE-AUTHOR-CDACDC051A933EDD1A60CD53
// #48501 bounds detached tick runners across passes, not just launches in one pass.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LOAD-TICK-SPAWN-BUDGET',
  title: 'Simultaneous tick fires respect the shared child budget',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tick-budget');
    mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
    const db = openTriggerRegistry(root);
    const alive = new Set<number>();
    let now = Date.parse('2026-12-20T01:50:00Z'), pid = 1000, peak = 0;
    const launch = async () => {
      alive.add(++pid);
      peak = Math.max(peak, alive.size);
      return { pid, pidStartedAt: new Date(now).toISOString() };
    };
    const deps = tickDeps({ now: () => new Date(now), isolate: null, hqGate: null,
      postCard: async () => 'card',
      launcher: { root, timeouts: { hqMax: 100, defaultSec: 300, perGraph: {}, lagWarnSec: 60, deferSec: 30 },
        start: launch, alive: id => alive.has(id), stop: id => { alive.delete(id); return 'stopped'; } } }, root, root);
    deps.vars.seatState = root;
    try {
      for (let i = 0; i < 30; i++) {
        const graphId = `sim-${i}`, file = `graphs/triggers/${graphId}.yaml`;
        writeFileSync(join(root, file), `graph_id: ${graphId}`);
        registerTrigger(db, { graphId, file, owner: graphId, cron: '* * * * *', timeZone: 'UTC',
          goal: { kind: 'file-mtime', path: '{stateRoot}/goal' }, goalDeadlineMin: 5, maxAttempts: 2,
          backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(now - 60000) });
      }
      const first = await tickTriggers(db, deps);
      const firstAlive = alive.size;
      now += 60000;
      const second = await tickTriggers(db, deps);
      const stillAlive = alive.size;
      alive.clear();
      now += 60000;
      await tickTriggers(db, deps);
      const nextAlive = alive.size;
      // The op and urgent shares each reserve one of six slots, leaving four for ordinary graphs.
      const deferred = first.filter(e => e.event === 'deferred').length;
      const skipped = second.filter(e => e.detail === 'skipped: previous tick running').length;
      ctx.recorder.event('tick-budget', { firstAlive, deferred, skipped, stillAlive, nextAlive, peak });
      if (firstAlive !== 4 || deferred !== 26 || skipped !== 4 || stillAlive !== 4 || nextAlive !== 4 || peak !== 4)
        return { ok: false, diff: `expected 4 children, 26 deferred, 4 skipped, 4 held and 4 in next wave, peak 4; got ${JSON.stringify({ firstAlive, deferred, skipped, stillAlive, nextAlive, peak })}` };
      return { ok: true };
    } finally { db.close(); }
  },
}];
