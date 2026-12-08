import { deepStrictEqual, ok } from 'node:assert';
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { randomUUID } from 'node:crypto';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { loadRunTimeoutPolicy, runLaunchChild } from '../../../loops/trigger-launch.js';
import { memoSkipCounts } from '../../../loops/trigger-ledger-read.js';
import { triggerTickSchedule } from '../../../loops/schedule-due.js';
import { listFires, memoCaps, openTriggerRegistry, parseTriggerRegistryPolicy, registerTrigger, requestFire, listTriggers, tickTriggers, triggerDeclDefaults, triggerRegistryPolicyPath,
  type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LOOP-PRELAUNCH-GATE-MEMO',
  title: 'Repeated graph results back off, explicit wakes bypass, and repeated failures notify the owner once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'prelaunch-memo');
    mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
    const db = openTriggerRegistry(root);
    const t0 = Math.floor(Date.now() / 600_000) * 600_000;
    let now = new Date(t0);
    let count = 3;
    let fail = false;
    let runtimeMs = 0;
    const payload = join(root, 'output.json');
    const events = join(root, 'events.jsonl');
    const wake = join(root, 'wake.signal');
    const cards: string[] = [];
    writeFileSync(join(root, 'recipes.yaml'), `observe:\n  command: ${JSON.stringify(`cat "${payload}"`)}\n`);
    const register = (graphId: string, condition?: TriggerDecl['condition'], cron = '* * * * *') => {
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
        graphId, file, owner: 'SIM-OWNER', ...(condition ? { condition } : { cron }), timeZone: 'UTC',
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
          await runLaunchChild(db, runId, root, undefined, () => new Date(now.getTime() + runtimeMs));
          return { pid: process.pid, pidStartedAt: now.toISOString() };
        },
      },
    };
    const advance = (minute: number, sec = 0) => {
      now = new Date(t0 + minute * 60_000 + sec * 1000);
      writeFileSync(payload, JSON.stringify({ outcome: fail ? 'fail' : 'ok', queue: count, at: now, nested: {
        runId: randomUUID(), window: minute, durationMs: minute, ageMs: minute, stamp: now.toISOString(), uuid: randomUUID(),
      } }));
    };
    const tick = (only: string, minute: number, sec = 0, overlap = false) => {
      advance(minute, sec);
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
      writeFileSync(graph, readFileSync(graph, 'utf8') + '# edited\n'); // an edit = a content change (MEMO-GRAPH-DIGEST)
      utimesSync(graph, new Date(t0 + 5 * 60_000), new Date(t0 + 5 * 60_000));
      await tick(id, 6);
      ok(fingerprints(id).at(-1) !== a, 'a changed count changes the fingerprint');
      ok((await tick(id, 7)).some(e => e.event === 'launched'), 'changed output resets streak');
      for (let minute = 8; minute <= 14; minute++) {
        ok(requestFire(db, id, new Date(t0 + minute * 60_000)));
        await tick(id, minute);
      }
      const capped = (await skip(15))[0]?.detail;
      const { effectiveMaxSkipMs } = memoCaps(listTriggers(db).find(row => row.graphId === id)!, now).caps;
      ok(capped?.endsWith(new Date(t0 + 14 * 60_000 + effectiveMaxSkipMs).toISOString()));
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
      const fiveMinute = 'memo-five-minute';
      register(fiveMinute, undefined, '*/5 * * * *');
      runtimeMs = 1000; // Completion after the cron boundary exposes the extra window in the old cap.
      const launchRows = () => db.query<{ started_at: string; result_fp: string }, [string]>(
        'SELECT started_at, result_fp FROM graph_trigger_launches WHERE graph_id = ? ORDER BY started_at').all(fiveMinute);
      for (let minute = 40; launchRows().length < 8 && minute <= 120; minute += 5) {
        advance(minute);
        const cli = new Command().exitOverride();
        registerTriggerCommands(cli.command('loop'), {
          root, configDir: root, stateRoot: root, now: deps.now, launcher: deps.launcher,
          postCard: deps.postCard, hqGate: null, outcomes: {}, cutoverAfterOverride: () => undefined,
        });
        await cli.parseAsync(['loop', 'trigger', 'tick', '--only', fiveMinute], { from: 'user' });
      }
      const rows = launchRows();
      deepStrictEqual(rows.length, 8);
      ok(rows[0]?.result_fp && rows.every(row => row.result_fp === rows[0]!.result_fp));
      const launches = rows.map(row => Date.parse(row.started_at));
      const maxGap = Math.max(...launches.slice(1).map((at, i) => at - launches[i]!));
      ok(maxGap <= memo!.freshnessMs, `five-minute launch gap ${maxGap} exceeds watcher freshness`);
      ok(listFires(db, fiveMinute).some(fire => fire.status === 'memo-skipped'), 'five-minute scene exercised a skip');
      runtimeMs = 0;

      const condition = 'memo-condition-tick';
      register(condition, {
        predicate: { kind: 'state-changed', parts: [{ file: join(root, 'missing') }] },
        cooldownMin: 1, maxWaitMin: 2, onMaxWait: 'fire',
      });
      const conditionEvents = [];
      for (const minute of [122, 124, 126, 126, 128]) conditionEvents.push((await tick(condition, minute)).map(event => [event.event, event.detail]));
      ok(listFires(db, condition).some(fire => fire.status === 'memo-skipped'));
      deepStrictEqual(fingerprints(condition).length, 3, `a skipped fallback remains due on the next tick: ${JSON.stringify(conditionEvents)}`);

      // C1 long-run scene (review #43832): a five-minute cron whose run takes six minutes, ticked at the production cadence.
      // Freshness counts from the last START — a skip may never push the next start past it (00:00 start · 00:06 end must
      // not skip the 00:10 window and fire at 00:16).
      const longRun = 'memo-long-run';
      register(longRun, undefined, '*/5 * * * *');
      runtimeMs = 6 * 60_000;
      const tickMin = triggerTickSchedule.periodMin;
      for (let minute = 140; minute <= 220; minute += tickMin) await tick(longRun, minute);
      runtimeMs = 0;
      const longStarts = db.query<{ started_at: string }, [string]>(
        'SELECT started_at FROM graph_trigger_launches WHERE graph_id = ? ORDER BY started_at').all(longRun).map(row => Date.parse(row.started_at));
      ok(longStarts.length >= 3, `long-run scene launched ${longStarts.length}`);
      const longGap = Math.max(...longStarts.slice(1).map((at, i) => at - longStarts[i]!));
      ok(longGap <= memo!.freshnessMs, `long-run start-to-start gap ${longGap} exceeds watcher freshness`);
      ok(listFires(db, longRun).some(fire => fire.status === 'memo-skipped'), 'long-run scene exercised a skip');

      // MEMO-GRAPH-DIGEST scene (review #43832): after a skip, the graph content changes but its mtime is restored — it launches.
      const mtimeBack = 'memo-mtime-back';
      const mtimeControl = 'memo-mtime-control';
      const mtimeGraph = register(mtimeBack);
      register(mtimeControl);
      const skipped = (events: Awaited<ReturnType<typeof tick>>) => events.some(e => e.event === 'memo-skipped');
      let mtimeSkipAt = -1;
      for (let minute = 230; minute <= 245 && mtimeSkipAt < 0; minute++) {
        await tick(mtimeControl, minute);
        if (skipped(await tick(mtimeBack, minute))) mtimeSkipAt = minute;
      }
      ok(mtimeSkipAt > 0, 'mtime-back scene reached a memo skip');
      // the edit lands in a window where the unedited twin is still skipped — only the edit can launch it
      let edited = false;
      for (let minute = mtimeSkipAt + 1; minute <= mtimeSkipAt + 15 && !edited; minute++) {
        if (!skipped(await tick(mtimeControl, minute))) { await tick(mtimeBack, minute); continue; }
        const kept = statSync(mtimeGraph).mtime;
        writeFileSync(mtimeGraph, readFileSync(mtimeGraph, 'utf8') + '# edited with its mtime kept\n');
        utimesSync(mtimeGraph, kept, kept);
        ok((await tick(mtimeBack, minute)).some(e => e.event === 'launched'), 'a graph edited with its mtime kept launches while its unedited twin is skipped');
        edited = true;
      }
      ok(edited, 'mtime-back scene found a window the unedited twin skips');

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
      ctx.recorder.event('sup:loop-prelaunch-gate-memo', { skipped: capped, maxGap, longGap, alarms: alarmCards().length, failOpen: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'memo contract', diff: error instanceof Error ? `${error.message} ${error.stack?.split('\n')[1]?.trim() ?? ''}` : String(error) };
    } finally { db.close(); }
  },
}];
