import { deepStrictEqual, ok } from 'node:assert';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import { memoSkipCounts } from '../../../loops/trigger-ledger-read.js';
import { listFires, openTriggerRegistry, parseTriggerRegistryPolicy, registerTrigger, requestFire, tickTriggers, triggerDeclDefaults, triggerRegistryPolicyPath,
  type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LOOP-PRELAUNCH-GATE-MEMO',
  title: 'Repeated graph results back off, explicit wakes bypass, and repeated failures notify the owner once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'prelaunch-memo');
    mkdirSync(root, { recursive: true });
    const db = openTriggerRegistry(root);
    const t0 = Math.floor(Date.now() / 60_000) * 60_000;
    let now = new Date(t0);
    let count = 3;
    let fail = false;
    const payload = join(root, 'output.json');
    const events = join(root, 'events.jsonl');
    const wake = join(root, 'wake.signal');
    const cards: string[] = [];
    writeFileSync(join(root, 'recipes.yaml'), `observe:\n  command: ${JSON.stringify(`cat "${payload}"`)}\n`);
    const register = (graphId: string, condition?: TriggerDecl['condition']) => {
      const file = join(root, `${graphId}.yaml`);
      writeFileSync(file, `graph_id: ${graphId}
version: 1
entry_node: observe
terminal_nodes: [done, failed]
nodes:
  - { node_id: observe, kind: agent, recipe: 'cmd:observe', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: observe, on: outcome, map: { ok: done, fail: failed, error: failed } }
`);
      utimesSync(file, new Date(t0 - 60_000), new Date(t0 - 60_000));
      registerTrigger(db, {
        graphId, file, owner: 'SIM-OWNER', ...(condition ? { condition } : { cron: '* * * * *' }), timeZone: 'UTC',
        goal: { kind: 'ledger-line', path: payload, contains: 'queue' }, goalDeadlineMin: 5,
        maxAttempts: 2, backoffSec: [1], cutoverAfter: 0, staleAfterMin: 15,
      });
      return file;
    };
    const deps: TriggerTickDeps = {
      now: () => now, probes: defaultConditionProbes(), vars: { stateRoot: root, seatState: root },
      runGraph: async () => { throw new Error('expected detached launch'); },
      scheduleAction: async () => { throw new Error('unexpected legacy action'); },
      postCard: async (owner, body) => { cards.push(`${owner} ${body}`); return 'sim-card'; },
      launcher: {
        root, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'unexpected stop',
        start: async ({ runId }) => {
          await runLaunchChild(db, runId, root, undefined, () => now);
          return { pid: process.pid, pidStartedAt: now.toISOString() };
        },
      },
    };
    const tick = (only: string, minute: number, sec = 0, overlap = false) => {
      now = new Date(t0 + minute * 60_000 + sec * 1000);
      writeFileSync(payload, JSON.stringify({ outcome: fail ? 'fail' : 'ok', queue: count, at: now, nested: {
        runId: randomUUID(), window: minute, durationMs: minute, ageMs: minute, stamp: now.toISOString(), uuid: randomUUID(),
      } }));
      return overlap ? Promise.all([tickTriggers(db, deps, { only }), tickTriggers(db, deps, { only })]).then(rows => rows.flat())
        : tickTriggers(db, deps, { only });
    };
    const fingerprints = (id: string) => db.query<{ result_fp: string }, [string]>(
      'SELECT result_fp FROM graph_trigger_launches WHERE graph_id = ? ORDER BY started_at').all(id).map(r => r.result_fp);
    try {
      const pack = readFileSync(triggerRegistryPolicyPath(), 'utf8');
      const { memo, ...defaults } = triggerDeclDefaults();
      deepStrictEqual(parseTriggerRegistryPolicy(pack, root), { ...defaults, memo: null },
        'missing freshness policy disables memo and preserves declaration defaults');

      const id = 'memo-scene';
      const graph = register(id);
      const skip = async (minute: number, overlap = false) => (await tick(id, minute, 0, overlap)).filter(e => e.event === 'memo-skipped');
      await tick(id, 0);
      await tick(id, 1);
      const [a, b] = fingerprints(id);
      ok(a && a === b, 'normalized outputs fingerprint equally');
      deepStrictEqual((await skip(2, true)).length, 1);
      deepStrictEqual(listFires(db, id)[0], { ...listFires(db, id)[0], status: 'memo-skipped', attempt: 0, runId: null });
      for (const minute of [3, 4, 5]) await tick(id, minute);
      deepStrictEqual(fingerprints(id), [a, a, a]);
      count = 4;
      utimesSync(graph, new Date(t0 + 5 * 60_000), new Date(t0 + 5 * 60_000));
      await tick(id, 6);
      ok(fingerprints(id).at(-1) !== a, 'a changed count changes the fingerprint');
      ok((await tick(id, 7)).some(e => e.event === 'launched'), 'changed output resets streak');
      for (let minute = 8; minute <= 14; minute++) {
        ok(requestFire(db, id, new Date(t0 + minute * 60_000)));
        await tick(id, minute);
      }
      const capped = (await skip(15))[0]?.detail;
      deepStrictEqual(capped, `memo: 9 same · next >= ${new Date(t0 + 14 * 60_000 + memo!.maxSkipMs).toISOString()}`);
      const skipsBeforeRearm = memoSkipCounts(db, new Date(t0).toISOString()).get(id);
      ok(requestFire(db, id, now));
      deepStrictEqual(listFires(db, id)[0]?.status, 'retry-wait');
      deepStrictEqual(memoSkipCounts(db, new Date(t0).toISOString()).get(id), skipsBeforeRearm);
      for (const sec of [0, 1, 2]) await tick(id, 15, sec);
      db.exec('ALTER TABLE graph_trigger_launches DROP COLUMN result_fp');
      const missingColumn = await tick(id, 16);
      ok(missingColumn.some(e => e.event === 'launched'), 'missing fingerprint column fails open');
      ok(!missingColumn.some(e => e.event === 'memo-skipped'));
      ok(fingerprints(id).at(-1), 'launch repairs the missing column for subsequent runs');

      for (const [graphId, event] of [['cron-loop-guardian-deadman-fixture', false], ['memo-event', true]] as const) {
        writeFileSync(events, JSON.stringify({ id: 'synthetic', at: now.toISOString(), topic: 'wake' }) + '\n');
        register(graphId, event ? { predicate: { kind: 'all', of: [{ kind: 'event', ledger: events, match: { topic: 'wake' } }] },
          cooldownMin: 1, maxWaitMin: 1, onMaxWait: 'fire' } : undefined);
        for (let minute = 16; minute < 26; minute++) await tick(graphId, minute);
        deepStrictEqual(fingerprints(graphId).length, 10);
      }
      register('memo-wake', { predicate: { kind: 'state-changed', parts: [{ file: wake }] },
        cooldownMin: 1, onMaxWait: 'fire' });
      writeFileSync(wake, 'wake');
      for (const minute of [26, 27, 28]) {
        const changed = new Date(t0 + minute * 60_000);
        utimesSync(wake, changed, changed);
        ok((await tick('memo-wake', minute)).some(e => e.event === 'launched'));
      }
      const failure = 'memo-failure';
      register(failure);
      const alarmCards = () => cards.filter(card => card.startsWith('SIM-OWNER [graph-outcome alarm]'));
      const exceptionCards = () => cards.filter(card => card.includes('[graph-trigger exception]'));
      const failWindow = async (minute: number, queue: number) => {
        fail = true;
        count = queue;
        ok(requestFire(db, failure, new Date(t0 + minute * 60_000)));
        for (const sec of [0, 1, 2, 3]) await tick(failure, minute, sec);
      };
      await failWindow(30, 3);
      await failWindow(31, 3);
      deepStrictEqual([alarmCards().length, exceptionCards().length], [1, 2]);
      await failWindow(32, 4);
      deepStrictEqual([alarmCards().length, exceptionCards().length], [2, 3]);

      await failWindow(32 + 3 * 7 * 24 * 60, 3);
      deepStrictEqual([alarmCards().length, exceptionCards().length], [3, 4]);
      deepStrictEqual(alarmCards()[0], alarmCards()[2], 'the original failure gets another alarm after the streak resets');
      ctx.recorder.event('sup:loop-prelaunch-gate-memo', { skipped: capped, alarms: alarmCards().length, failOpen: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'memo contract', diff: error instanceof Error ? `${error.message} ${error.stack?.split('\n')[1]?.trim() ?? ''}` : String(error) };
    } finally { db.close(); }
  },
}];
