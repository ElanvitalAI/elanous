// MEMO-SKIP-KEEPS-SIGNAL-FRESH (P0 · owner GUARDIAN · co TC · 12-10 02:5x KST). Live: the hand-pool trigger's repeats were
// memo-skipped («memo: 3 same · next >= …») and its cap-deferred windows coalesced, so the impl stage signal it writes went
// 42 min stale (> signal_max_age_min 15) and stage-slots held impl at 16 «no-signal» under a 343 queue (ceiling 40 installed).
// Scene: two twins print the same result every minute and append one impl signal row per real run — the think twin is
// memo-skipped and its signal ages past the max (→ planStageCap blocked no-signal); the reflex twin (hand-pool's lane) runs
// every window, its signal stays ≤ max, and the shipped impl policy steps the cap up from 16.
import { deepStrictEqual, ok } from 'node:assert';
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { planStageCap, stageSignals } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // 출처: the scene clock unit (one cron window), not a bound

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'MEMO-SKIP-KEEPS-SIGNAL-FRESH',
  title: 'A reflex signal producer is never memo-skipped — its stage signal stays fresh and the impl cap steps up',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'memo-skip-signal');
    mkdirSync(root, { recursive: true });
    const db = openTriggerRegistry(root);
    const t0 = Math.floor(Date.now() / (10 * MIN)) * 10 * MIN;
    let now = new Date(t0);
    const payload = join(root, 'payload.json');
    const sig = (id: string) => join(root, `${id}.signals.jsonl`);
    const twins = { reflex: 'sim-hand-pool-reflex', think: 'sim-hand-pool-think' } as const;
    // Same printed result every window (only `at` moves · an ignored field) ⊕ one impl signal row per real run.
    writeFileSync(join(root, 'recipes.yaml'), Object.values(twins).map(id =>
      `${id}:\n  command: ${JSON.stringify(`cat "${payload}" && cat "${payload}" >> "${sig(id)}" && echo >> "${sig(id)}"`)}\n`).join(''));
    for (const [lane, id] of Object.entries(twins)) {
      const file = join(root, `${id}.yaml`);
      writeFileSync(file, `graph_id: ${id}\nversion: 1\nentry_node: tick\nterminal_nodes: [done, failed]\nnodes:\n` +
        `  - { node_id: tick, kind: agent, recipe: 'cmd:${id}', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n` +
        `  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`);
      utimesSync(file, new Date(t0 - MIN), new Date(t0 - MIN));
      registerTrigger(db, { graphId: id, file, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
        goal: { kind: 'ledger-line', path: payload, contains: 'impl' }, goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [1],
        cutoverAfter: 0, staleAfterMin: 15, ...(lane === 'reflex' ? { lane: 'reflex' as const } : {}) });
    }
    const deps: TriggerTickDeps = {
      now: () => now, probes: defaultConditionProbes(), vars: { stateRoot: root, seatState: root },
      runGraph: async () => { throw new Error('expected detached launch'); },
      scheduleAction: async () => { throw new Error('unexpected legacy action'); },
      postCard: async () => 'sim-card',
      launcher: { root, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'unexpected stop',
        start: async ({ runId }) => { await runLaunchChild(db, runId, root, undefined, () => now); return { pid: process.pid, pidStartedAt: now.toISOString() }; } },
    };
    try {
      // The shipped declaration: hand-pool is a reflex (own lane · no memo).
      const shipped = readTriggerDecl('graphs/triggers/hand-pool.yaml', REPO_ROOT);
      deepStrictEqual(shipped.lane, 'reflex', 'graphs/triggers/hand-pool.yaml declares loop.lane: reflex');
      const skips = { reflex: 0, think: 0 };
      const LAST = 42; // the live gap: 42 min of an unchanged queue
      for (let minute = 0; minute <= LAST; minute++) {
        now = new Date(t0 + minute * MIN);
        writeFileSync(payload, JSON.stringify({ outcome: 'ok', at: now.toISOString(), stage: 'impl', waiting: 343, cap: 16, done: 0, refused: {} }));
        for (const [lane, id] of Object.entries(twins) as Array<[keyof typeof twins, string]>)
          skips[lane] += (await tickTriggers(db, deps, { only: id })).filter(e => e.event === 'memo-skipped').length;
      }
      ok(skips.think > 0, 'the think twin with repeated results is memo-skipped (the live hand-pool shape)');
      deepStrictEqual(skips.reflex, 0, 'the reflex twin is never memo-skipped');

      const policy = liveStageSlotsPolicy(join(REPO_ROOT, 'graphs', 'policies', 'stage-slots.yaml')).stages.impl!;
      const rows = (id: string) => existsSync(sig(id)) ? readFileSync(sig(id), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as unknown) : [];
      const plan = (id: string) => planStageCap({ now: now.getTime(), stage: 'impl', policy, signals: stageSignals(rows(id), 'impl'),
        current: 16, lastChangeAt: t0 - 60 * MIN, lastGood: 16, laneRoom: 60, ghShareLeft: null });
      const fresh = plan(twins.reflex);
      ok((fresh.signalAgeMin ?? Infinity) <= policy.signalMaxAgeMin, `reflex signal age ${String(fresh.signalAgeMin)} ≤ ${String(policy.signalMaxAgeMin)}`);
      ok(fresh.blocked !== 'no-signal' && fresh.cap > 16, `impl cap steps up from 16 on the fresh signal (${fresh.cap} · ${fresh.why})`);
      // Control: the skipped twin's last row (written before its skips) can only age; at the live 42-min gap it reads no-signal.
      const lastThink = stageSignals(rows(twins.think), 'impl').at(-1);
      ok(lastThink, 'the think twin ran at least once');
      const staleAt = lastThink.at + LAST * MIN;
      const stale = planStageCap({ now: staleAt, stage: 'impl', policy, signals: [lastThink], current: 16, lastChangeAt: t0 - 60 * MIN, lastGood: 16, laneRoom: 60, ghShareLeft: null });
      deepStrictEqual([stale.blocked, stale.cap], ['no-signal', 16], 'a frozen signal holds the cap «신호 없음 · 그대로»');
      const reflexRows = rows(twins.reflex).length;
      deepStrictEqual(reflexRows, LAST + 1, 'one impl signal row per window from the reflex twin');
      ctx.recorder.event('sup:memo-skip-keeps-signal-fresh', { thinkSkips: skips.think, reflexRows, cap: fresh.cap, ageMin: fresh.signalAgeMin ?? null });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'memo-skip signal freshness', diff: error instanceof Error ? `${error.message} ${error.stack?.split('\n')[1]?.trim() ?? ''}` : String(error) };
    } finally { db.close(); }
  },
}];
