import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-SAYS-WHEN-IT-HAS-NO-LINE',
  title: 'A wrist tells of a lost line and receives the questions on return',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'watch-no-line'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    const wait = async (f: () => boolean, expected: string) => {
      for (let i = 0; i < 600; i++) { // not-policy: bounded simulation polling
        if (f()) return;
        await Bun.sleep(10); // wait-reason: let the real local door process its messages
      }
      throw new Error(`expected ${expected}; observed timeout`);
    };
    try {
      // The real door, ledger and store stay alive; only the wrist's connection and clock are simulated.
      let now = Date.UTC(2026, 0, 1); // not-policy: arbitrary starting instant for the simulated minute
      const ledger = new DecisionLedger({ stateDir: root, now: () => new Date(now) });
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => '{}' });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), root, lookMs: 15, sources: createElanousSources({ runner, ledger, root, configDir: root }) }); // not-policy: quick local door polling
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`; // not-policy: local ephemeral port
      const news: LineNews[] = [];
      const first = deviceLine({ address, kind: 'watch', name: 'wrist', news: m => news.push(m) }); undo.push(first.stop);
      await wait(() => news.some(m => m.k === 'digits'), 'watch pairing digits');
      const digits = news.find((m): m is Extract<LineNews, {k: 'digits'}> => m.k === 'digits')!;
      const accepted = door.accept(digits.digits, { may: ['see', 'decide'], titles: true, answers: true });
      assert.ok(accepted.ok, `expected watch pairing accepted; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.some(m => m.k === 'welcome') && news.some(m => m.k === 'work') && news.some(m => m.k === 'keep'), 'welcome, kept key and initial work');
      const kept = (news.find(m => m.k === 'keep') as { kept: KeptKey }).kept;
      const before = (news.filter((m): m is Extract<LineNews, {k: 'work'}> => m.k === 'work').at(-1)!).list;
      first.stop();
      const raise = (title: string) => ledger.raise({ title, category: 'scope', scqa: { s: 'Coffee waits', c: 'The host must answer' }, options: [{ key: 'a', label: 'Yes', consequence: 'Continue' }, { key: 'b', label: 'No', consequence: 'Wait' }], recommendation: { option: 'a', why: 'Ready' }, raisedBy: { agent: 'OP' }, crossCheckSkipped: 'sim' });
      now += 10_000; // not-policy: first question within the simulated minute
      const one = raise('First coffee?');
      now += 20_000; // not-policy: second question later in the simulated minute
      const two = raise('Second coffee?');
      now += 30_000; // not-policy: complete the simulated minute
      const back: LineNews[] = [];
      const returned = deviceLine({ address, kind: 'watch', name: 'wrist', kept, news: m => back.push(m) }); undo.push(returned.stop);
      const ids = [`d:${one.id}`, `d:${two.id}`];
      await wait(() => back.some(m => m.k === 'welcome') && back.some(m => m.k === 'work' && ids.every(id => m.list.some(w => w.i === id))), `returning watch receives both ${ids.join(', ')}`);
      const after = (back.filter((m): m is Extract<LineNews, {k: 'work'}> => m.k === 'work').at(-1)!).list;
      const received = after.filter(w => ids.includes(w.i));
      assert.equal(received.length, 2, `expected two questions from real door; observed ${JSON.stringify(received)}`);
      // Execute the same portable transition core that the Swift package uses.
      const core = resolve('apps/stage-devices/apple/Sources/NoLineCore/NoLineCore.c');
      const header = resolve('apps/stage-devices/apple/Sources/NoLineCore/include');
      const rule = readFileSync(resolve('apps/stage-devices/apple/Sources/StageLight/NoLine.swift'), 'utf8');
      const view = readFileSync(resolve('apps/stage-devices/apple/Watch/StageWatchApp.swift'), 'utf8');
      for (const expected of ['noLineInit(connected)', 'noLineConnection(&core, connected, now)', 'noLineAdvance(&core, now)', 'noLineBefore(a, b', 'questions.subtracting(before).count']) {
        assert.ok(rule.includes(expected), `expected Swift package to use ${expected}; observed it missing`);
      }
      for (const expected of ['Image(systemName: "wifi.slash")', '연결 없음 · 아이패드에서 답해 주세요', 'wrist.line.disconnected', 'NoLine.oldestFirst(told.asks)', 'WKInterfaceDevice.current().play(.click)']) {
        assert.ok(view.includes(expected), `expected wrist view or haptic wiring ${expected}; observed it missing`);
      }
      const keys = (items: typeof before) => new Set(items.filter(w => w.s === 'ask').map(w => `${w.i}/${w.stamp ?? ''}`));
      const old = keys(before), added = [...keys(after)].filter(k => !old.has(k));
      assert.equal(added.length, 2, `expected two new open questions from the real door; observed ${JSON.stringify(added)}`);
      const wireOrder = [...received].reverse().map(w => w.i);
      assert.deepEqual(wireOrder, ids, `expected received questions oldest first after Told ordering ${JSON.stringify(ids)}; observed ${JSON.stringify(wireOrder)}`);
      writeFileSync(join(root, 'probe.c'), coreProbe);
      const build = Bun.spawn(['cc', '-std=c99', '-I', header, core, join(root, 'probe.c'), '-o', join(root, 'probe')], { stdout: 'pipe', stderr: 'pipe' });
      const buildError = await new Response(build.stderr).text();
      assert.equal(await build.exited, 0, `expected shared transition core to compile; observed ${buildError}`);
      const probe = Bun.spawn([join(root, 'probe')], { stdout: 'pipe', stderr: 'pipe' });
      const out = await new Response(probe.stdout).text(), err = await new Response(probe.stderr).text();
      assert.equal(await probe.exited, 0, `expected watch transitions and ordering to pass; observed ${out} ${err}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];

// The clock is simulated; the transition and ordering code is the package's real C core.
const coreProbe = `
#include "NoLineCore.h"
#include <stdio.h>
#define CHECK(x, expected) do { if (!(x)) { fprintf(stderr, "expected %s; observed false for %s\\n", expected, #x); return 1; } } while (0)
int main(void) {
    NoLineCore initial = noLineInit(false);
    CHECK(initial.disconnected, "initial offline indication");
    NoLineCore brief = noLineInit(true);
    CHECK(noLineConnection(&brief, false, 0) == 0, "no immediate lost tap");
    CHECK(noLineAdvance(&brief, 3) == 0 && !brief.disconnected, "no indication or tap after three seconds");
    CHECK(noLineConnection(&brief, true, 3) == 0, "no return tap after short break");
    NoLineCore line = noLineInit(true);
    CHECK(noLineConnection(&line, false, 0) == 0, "no immediate lost tap");
    CHECK(noLineAdvance(&line, 4.999) == 0 && !line.disconnected, "nothing before five seconds");
    CHECK(noLineAdvance(&line, 5) == 1 && line.disconnected, "one lost tap and notice at five seconds");
    CHECK(noLineAdvance(&line, 60) == 0, "no repeated lost tap");
    CHECK(noLineConnection(&line, true, 60) == 2 && !line.disconnected, "one return tap and no notice");
    CHECK(noLineConnection(&line, true, 61) == 0, "no repeated return tap");
    CHECK(noLineBefore(10, 20, 1, 0), "older date first");
    CHECK(!noLineBefore(20, 10, 0, 1), "later date after older date");
    CHECK(noLineBefore(10, 10, 0, 1), "stable order for equal dates");
    return 0;
}
`;
