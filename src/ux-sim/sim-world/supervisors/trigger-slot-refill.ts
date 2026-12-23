// TRIGGER-SLOT-REFILL: 12-23 00:51–02:45 KST, 2.5 of 4 ordinary slots in use while 71–92 loops waited — an emptied slot waited for the next pass.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refillSlots, tickDeps } from '../../../loops/trigger-cli.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { claimLaunch, finishLaunch } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type RowIsolateDeps } from '../../../loops/trigger-registry.js';
import { recordInProcessDurations } from '../../../loops/trigger-row-isolate.js';
import type { SimWorldScenario } from '../types.js';

export const { max: SLOTS, refill: POLICY } = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });

/** The real registry, pass and refill on a fake clock and fake processes. */
export function slotWorld(base: string, n: number, isolated = 0, load?: { load1: number; ncpu: number }) {
  const root = mkdtempSync(join(base, 'slot-refill-'));
  const db = openTriggerRegistry(root);
  const T0 = Date.parse('2026-12-23T01:00:00Z'); let now = T0, pid = 1000, peak = 0, cards = 0;
  const alive = new Map<number, string>(); const starts: { id: string; at: number }[] = [];
  const start = async (id: string) => {
    alive.set(++pid, id); peak = Math.max(peak, alive.size); starts.push({ id, at: (now - T0) / 1000 });
    return { pid, pidStartedAt: new Date(now).toISOString() };
  };
  const isolate: RowIsolateDeps = { policy: { budgetMs: 60000, quarantineAfter: 1, releaseAfter: 2, childTimeoutMs: 300000 },
    alive: id => alive.has(id), launch: start, stop: id => { alive.delete(id); return 'stopped'; } };
  const deps = tickDeps({ now: () => new Date(now), isolate, postCard: async () => { cards++; return 'card'; },
    launcher: { root, timeouts: { hqMax: 100, defaultSec: 300, perGraph: {}, lagWarnSec: 60, deferSec: 30 },
      ...(load ? { load: () => load } : {}), start: row => start(row.graphId), alive: isolate.alive, stop: isolate.stop } }, root, root);
  deps.vars.seatState = root;
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  for (let i = 0; i < n; i++) {
    const graphId = `sim-${String(i).padStart(2, '0')}`, file = `graphs/triggers/${graphId}.yaml`;
    writeFileSync(join(root, file), `graph_id: ${graphId}`);
    // These are ordinary, long-running loops: without history the short-run policy places new graphs in its separate lane.
    const runId = `history-${graphId}`, endedAt = T0 - 3600000;
    const duration = (deps.tickShort?.limitMs ?? 90000) + 60000;
    if (!claimLaunch(db, { runId, graphId, graphPath: join(root, file), window: runId, attempt: 1, launchKey: runId,
      startedAt: new Date(endedAt - duration).toISOString(), timeoutSec: 3600, inputJson: '{}' })
      || !finishLaunch(db, runId, 'done', new Date(endedAt).toISOString())) throw new Error(`could not seed ${runId}`);
    registerTrigger(db, { graphId, file, owner: graphId, cron: '0 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: '{stateRoot}/goal' },
      goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(T0 - 60000) });
    if (i < isolated) recordInProcessDurations(db, new Map([[graphId, 100000]]), isolate.policy, new Date(T0).toISOString());
  }
  /** the fake clock: every sleep moves it, and `at` (second → what happens then) runs on the way */
  const clock = (at: Record<number, () => void> = {}) => ({ now: () => now, sleep: async (ms: number) => {
    for (const end = now + ms; now < end; now += 1000) at[(now - T0) / 1000]?.();
  } });
  return { db, deps, root, alive, starts, clock, T0, peak: () => peak, cards: () => cards,
    full: () => tickTriggers(db, deps), refill: (c: ReturnType<typeof clock>, policy = POLICY) => refillSlots(db, deps, root, T0, c, policy) };
}
export const waits = (w: ReturnType<typeof slotWorld>) => (w.db.query('SELECT graph FROM tick_waits ORDER BY since, graph').all() as { graph: string }[]).map(r => r.graph);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIGGER-SLOT-REFILL',
  title: 'A slot that empties between two passes goes to the loop that waits longest, within seconds and never over the limit',
  async run(ctx) {
    for (const isolated of [0, 12]) {
      const w = slotWorld(ctx.universeRoot, 12, isolated);
      try {
        await w.full();
        const queue = waits(w);
        const end = () => { w.alive.delete([...w.alive.keys()][0]!); };
        await w.refill(w.clock({ 12: end, 31: () => { end(); end(); } }));
        const seen = { full: SLOTS, late: w.starts.slice(SLOTS), peak: w.peak() };
        ctx.recorder.event('trigger.refill', { isolated, ...seen });
        const want = { full: SLOTS, late: queue.slice(0, 3).map((id, k) => ({ id, at: k ? 35 : 15 })), peak: SLOTS };
        if (queue.length !== 12 - SLOTS || JSON.stringify(seen) !== JSON.stringify(want)) return { ok: false, diff: JSON.stringify({ isolated, seen, want }) };
      } finally { w.db.close(); }
    }
    // An idle host widens the limit for the waiting loops (thinkBudget). One run of the widened set ends: more than the floor still run,
    // and the free slot is filled all the same.
    const w = slotWorld(ctx.universeRoot, 30, 0, { load1: 15, ncpu: 18 });
    try {
      await w.full(); await w.full();
      const wide = w.alive.size; const next = waits(w)[0]!;
      await w.refill(w.clock({ 12: () => { w.alive.delete([...w.alive.keys()][0]!); } }));
      const seen = { wide: wide > SLOTS + 1, last: w.starts.at(-1), now: w.alive.size === wide, peak: w.peak() === wide };
      ctx.recorder.event('trigger.refill-wide', { floor: SLOTS, limit: wide, ...seen });
      if (JSON.stringify(seen) !== JSON.stringify({ wide: true, last: { id: next, at: 15 }, now: true, peak: true })) return { ok: false, diff: JSON.stringify({ floor: SLOTS, limit: wide, next, seen }) };
    } finally { w.db.close(); }
    return { ok: true };
  },
}];
