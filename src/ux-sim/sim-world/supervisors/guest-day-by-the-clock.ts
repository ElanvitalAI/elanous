import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsCommands } from '../../../cli/guests-cli.js';
import { registerGuestsHoursCommands } from '../../../cli/guests-hours-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { guestsNow } from '../../../device-door/can-do.js';
import { setGuestGraphs } from '../../../device-door/guest-day.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-BY-THE-CLOCK',
  title: 'The evening opens and ends at the times the host wrote down',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-day-by-the-clock');
    const rootE1 = join(ctx.universeRoot, 'guest-day-by-the-clock-e1');
    mkdirSync(root, { recursive: true });
    mkdirSync(rootE1, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource();
    const oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];

    try {
      // not-policy: bounded local polling for the real door to deliver its messages
      // wait-reason: the local websocket delivers work asynchronously
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 600; n += 1) {
          const got = find();
          if (got) return got;
          await Bun.sleep(10);
        }
        throw new Error(`Expected ${expected}; observed no matching message`);
      };

      const atClock = (hour: number, minute: number): number => new Date(2026, 11, 30, hour, minute, 0, 0).getTime();
      let clock = atClock(17, 59);

      const cliFor = (targetRoot: string) => async (...args: string[]): Promise<string> => {
        const out: string[] = [], errs: string[] = [];
        let code = 0;
        const cmd = new Command();
        registerGuestsCommands(cmd);
        registerGuestsHoursCommands(cmd, {
          root: () => targetRoot,
          now: () => clock,
          log: (s) => out.push(s),
          error: (s) => errs.push(s),
          setExitCode: (n) => { code = n; },
        });
        await cmd.parseAsync(['node', 'eln', 'guests', ...args]);
        assert.equal(code, 0, `Expected guests ${args.join(' ')} to succeed; observed exit ${code}, stderr ${errs.join(' ')}`);
        return out.join('\n');
      };

      const cli = cliFor(root);
      const beforeOut = await cli('on', '--from', '18:00', '--until', '21:00');
      assert.match(beforeOut, /18:00.*21:00/, `Expected scheduled hours 18:00..21:00; observed ${beforeOut}`);
      const statusBefore = await cli();
      assert.match(statusBefore, /until 21:00/, `Expected status to report until 21:00; observed ${statusBefore}`);

      let holdInFlight = false;
      let releaseInFlight: (() => void) | undefined;
      const simGraphId = ['guest', 'wish'].join('-');
      const simGraph = join(root, 'guest-wish.yaml'); writeFileSync(simGraph, `graph_id: ${simGraphId}\nnodes: [{ node_id: done, kind: gate }]\nedges: []\n`);
      setGuestGraphs(root, [simGraphId]);
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({
        root,
        store,
        graphs: async () => [{ id: simGraphId, path: simGraph, title: '손님 응답', description: 'guest wish', seats: ['assistant'], trigger: 'manual', nodes: [] } as never],
        plan: async () => [{ seat: 'assistant', graphId: simGraphId, title: '손님 응답', inputs: {} }],
        run: async (_path, opts) => {
          if (holdInFlight) {
            holdInFlight = false;
            await new Promise<void>((resolve) => { releaseInFlight = resolve; });
          }
          return { graphId: simGraphId, runId: opts?.runId ?? 'r1', status: 'done', path: [], executed: 1, dryRun: false, statePath: '', nodes: [] };
        },
      });
      undo.push(() => releaseInFlight?.());

      const door = createDeviceDoor({
        keys: await doorKeys(root),
        devices: createDeviceList(root),
        lookMs: 100, // not-policy: local polling interval
        now: () => clock,
        root,
        sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }),
      });
      undo.push(() => door.close());

      const news: LineNews[] = [];
      const line = deviceLine({
        address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, // not-policy: ephemeral local port
        kind: 'lg',
        name: '거실',
        news: (m) => news.push(m),
      });
      undo.push(line.stop);

      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      assert.ok(accepted.ok, `Expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      const welcomed = await wait(() => news.find((m) => m.k === 'welcome'), 'welcome');
      assert.equal(welcomed.k === 'welcome' && welcomed.may.includes('decide'), false, 'Expected no headquarters decide right for guest screen');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);

      // C1 (before opening): 17:59 is rejected and not stored
      const earlyText = '17:59 미리 온 손님 부탁';
      const earlyId = line.say(earlyText);
      const earlyReply = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === earlyId), 'refusal before opening');
      assert.equal(earlyReply.k, 'no', `Expected 17:59 request rejected; observed ${JSON.stringify(earlyReply)}`);
      assert.equal(store.list().length, 0, `Expected 0 stored requests before opening; observed ${store.list().length}`);

      // C1 (at opening) + U1 (18:00..21:05 every 10 minutes)
      const advanceTo = async (hour: number, minute: number): Promise<void> => {
        const target = atClock(hour, minute);
        while (clock < target) {
          clock = Math.min(target, clock + 45_000); // not-policy: keep within door QUIET_MS (60s)
          line.send({ k: 'ping', t: clock });
          await Bun.sleep(1); // wait-reason: let door process ping before next tick
        }
      };
      let inFlightRunId = '';
      for (let totalMinutes = 18 * 60; totalMinutes <= 21 * 60; totalMinutes += 10) {
        const h = Math.floor(totalMinutes / 60), m = totalMinutes % 60;
        await advanceTo(h, m);

        if (totalMinutes === 18 * 60) {
          await wait(() => works().at(-1)?.some((w) => w.i === 'evening-hours' && w.result?.text?.includes('Open until 21:00')), 'opening banner at 18:00');
          const openText = '18:00 손님 비밀 문장';
          const openId = line.say(openText);
          const openReply = await wait(() => news.find((n) => (n.k === 'ok' || n.k === 'no') && n.id === openId), '18:00 request accepted');
          assert.equal(openReply.k, 'ok', `Expected 18:00 request accepted; observed ${JSON.stringify(openReply)}`);
          const runId = (openReply as { i?: string }).i!;
          const done = await wait(() => works().at(-1)?.find((w) => w.i === runId && w.s === 'done'), '18:00 request done');
          assert.equal(done.name, '한마디', `Expected hidden name 한마디; observed ${JSON.stringify(done)}`);
          assert.ok(!JSON.stringify(works()).includes(openText), 'Expected guest sentence hidden from screen');
        } else if (totalMinutes === 20 * 60 + 50) {
          await wait(() => works().at(-1)?.some((w) => w.i === 'evening-hours' && w.name === '마지막 부탁 받습니다'), 'last call warning at 20:50');
          holdInFlight = true;
          const lateRunningId = line.say('20:50 아직 도는 일');
          const lateRunningReply = await wait(() => news.find((n) => (n.k === 'ok' || n.k === 'no') && n.id === lateRunningId), '20:50 running request accepted');
          assert.equal(lateRunningReply.k, 'ok', `Expected 20:50 request accepted; observed ${JSON.stringify(lateRunningReply)}`);
          inFlightRunId = (lateRunningReply as { i?: string }).i!;
          await wait(() => works().at(-1)?.find((w) => w.i === inFlightRunId && w.s === 'run'), '20:50 request running');
        } else if (totalMinutes === 21 * 60) {
          await wait(() => works().at(-1)?.some((w) => w.i === 'evening-hours' && w.name === 'Good-bye'), 'good-bye banner at 21:00');
        } else {
          const tickId = line.say(`손님 인사 ${h}:${String(m).padStart(2, '0')}`);
          const tickReply = await wait(() => news.find((n) => (n.k === 'ok' || n.k === 'no') && n.id === tickId), `request at ${h}:${m}`);
          assert.equal(tickReply.k, 'ok', `Expected request at ${h}:${m} accepted; observed ${JSON.stringify(tickReply)}`);
        }
      }

      // C2 + U1 (21:05): new sentence gets good-bye, in-flight work finishes, nothing deleted
      await advanceTo(21, 5);
      const countBeforeLate = store.list().length;
      const afterId = line.say('21:05 늦은 손님');
      const afterReply = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === afterId), 'good-bye refusal at 21:05');
      assert.equal(afterReply.k, 'no', `Expected 21:05 request rejected; observed ${JSON.stringify(afterReply)}`);
      assert.match((afterReply as { text?: string }).text ?? '', /good-bye/i, `Expected good-bye refusal; observed ${JSON.stringify(afterReply)}`);
      assert.equal(store.list().length, countBeforeLate, 'Expected rejected 21:05 request not stored and existing records preserved');

      releaseInFlight?.();
      const finishedInFlight = await wait(() => works().at(-1)?.find((w) => w.i === inFlightRunId && w.s === 'done'), 'in-flight request finishes after closing');
      assert.equal(finishedInFlight.name, '한마디', `Expected in-flight guest work still hidden on completion; observed ${JSON.stringify(finishedInFlight)}`);
      const statusAfter = await cli();
      assert.match(statusAfter, /21:00/, `Expected status after closing to report 21:00; observed ${statusAfter}`);

      // E1: computer off at 18:00 catches up when started at 18:20
      clock = atClock(17, 59);
      const cliE1 = cliFor(rootE1);
      await cliE1('on', '--from', '18:00', '--until', '21:00');
      assert.equal(guestsNow(rootE1), 'none', 'Expected guests off before 18:00');
      clock = atClock(18, 20);
      const runnerE1 = new ExecRequestRunner({ root: rootE1, store: new ExecRequestStore(rootE1), graphs: async () => [], plan: async () => [] });
      const doorE1 = createDeviceDoor({
        keys: await doorKeys(rootE1),
        devices: createDeviceList(rootE1),
        lookMs: 15, // not-policy: local polling interval
        now: () => clock,
        root: rootE1,
        sources: createElanousSources({ runner: runnerE1, ledger: new DecisionLedger({ stateDir: rootE1 }), root: rootE1, configDir: rootE1 }),
      });
      undo.push(() => doorE1.close());
      assert.equal(guestsNow(rootE1), 'here', 'Expected computer starting at 18:20 to catch up and open guest mode');

      // E2: moving --until during the evening counts at once
      const portE1 = doorE1.listen('127.0.0.1', 0); // not-policy: ephemeral local port
      assert.ok(doorE1.openGuestAdmission() !== undefined, 'Expected host to admit one screen during E1 guest hours');
      const newsE1: LineNews[] = [];
      const lineE1 = deviceLine({
        address: `127.0.0.1:${portE1}`,
        kind: 'lg',
        name: '별실',
        news: (m) => newsE1.push(m),
      });
      undo.push(lineE1.stop);
      const digitsE1 = await wait(() => newsE1.find((m) => m.k === 'digits'), 'E1 pairing digits');
      assert.ok(doorE1.accept((digitsE1 as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => newsE1.find((m) => m.k === 'welcome'), 'E1 welcome');

      const movedOut = await cliE1('on', '--until', '18:25');
      assert.match(movedOut, /until 18:25/, `Expected moved closing time 18:25; observed ${movedOut}`);
      const targetE2 = atClock(18, 25);
      while (clock < targetE2) {
        clock = Math.min(targetE2, clock + 45_000); // not-policy: keep within door QUIET_MS (60s)
        lineE1.send({ k: 'ping', t: clock });
        await Bun.sleep(1); // wait-reason: let doorE1 process ping before next tick
      }
      const movedId = lineE1.say('18:25 손님');
      const movedReply = await wait(() => newsE1.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === movedId), 'refusal after moved --until');
      assert.equal(movedReply.k, 'no', `Expected immediate refusal at moved --until 18:25; observed ${JSON.stringify(movedReply)}`);
      assert.match((movedReply as { text?: string }).text ?? '', /good-bye/i, `Expected good-bye after moved --until; observed ${JSON.stringify(movedReply)}`);

      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Expected guest-day-by-the-clock checks to pass; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    } finally {
      for (const f of undo.reverse()) f();
      if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource);
      else resetElanousConfigDir();
      _setPushSubsPathForTest(null);
    }
  },
}];
