import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { Command } from 'commander';
import { registerGuestsReportCommand } from '../../../cli/guests-report-cli.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { eraseGuestRequests } from '../../../device-door/erase-guests.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-REPORT',
  title: 'A guest evening leaves only counts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-report');
    const oldSource = getElanousConfigDirOverrideSource(), oldRoot = oldSource ? getElanousConfigDir() : undefined;
    const log = console.log;
    try {
      setElanousConfigDir(root);
      guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
      const store = new ExecRequestStore(root);
      // source: 내부 문서 `SIMKIT` — this synthetic input is a fixture, not a limit.
      for (let i = 0; i < 30; i++) {
        const wish = store.create('private guest wording', undefined, 'device');
        wish.status = i < 20 ? 'done' : i < 25 ? 'failed' : 'running';
        store.save(wish);
      }
      guestsOff(root);
      const output: string[] = [];
      console.log = (...values: unknown[]) => { output.push(values.join(' ')); };
      const program = new Command(); registerGuestsReportCommand(program);
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      const actual = output.join('\n');
      const expected = 'Guest wishes captured from closed days: 30; done: 20; failed: 5; not ended: 5. Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 0; unknown 30. A wish may have more than one kind. Failure reasons: internet unavailable 0; model no answer 0; unknown 5. Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.';
      assert.equal(actual, expected, `expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      assert.equal(actual.includes('private guest wording'), false, `expected no guest wording, observed ${JSON.stringify(actual)}`);
      for (const wish of store.list()) if (wish.status === 'running') { wish.status = 'done'; store.save(wish); }
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      const ended = 'Guest wishes captured from closed days: 30; done: 25; failed: 5; not ended: 0. Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 0; unknown 30. A wish may have more than one kind. Failure reasons: internet unavailable 0; model no answer 0; unknown 5. Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.';
      assert.equal(output.join('\n'), ended, `expected ${JSON.stringify(ended)}, observed ${JSON.stringify(output)}`);
      assert.equal(eraseGuestRequests(root), 30, 'expected 30 erased guest requests');
      output.length = 0;
      await program.parseAsync(['node', 'eln', 'guests', 'report']);
      assert.equal(output.join('\n'), ended, `expected retained ${JSON.stringify(ended)}, observed ${JSON.stringify(output)}`);
      assert.equal(output.join('\n').includes('private guest wording'), false, `expected no guest wording, observed ${JSON.stringify(output)}`);
      // Reread through the shipped entry point after erasure, including registration.
      const cli = spawnSync(process.execPath, ['src/index.ts', '--config-dir', root, 'guests', 'report'], { encoding: 'utf8' });
      assert.equal(cli.status, 0, `expected CLI exit 0, observed ${cli.status}: ${cli.stderr}`);
      assert.equal(cli.stdout.split('\n')[0], ended, `expected retained ${JSON.stringify(ended)}, observed ${JSON.stringify(cli.stdout)}`);
      assert.equal(cli.stdout.includes('private guest wording'), false, `expected no guest wording, observed ${JSON.stringify(cli.stdout)}`);
      await realEvening(join(ctx.universeRoot, 'real-guest-report'), program, output);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { console.log = log; if (oldRoot && oldSource) setElanousConfigDir(oldRoot, oldSource); else resetElanousConfigDir(); }
  },
}];

/** Only the planner's answer is faked: the device wire, door, sources, runner and store are real. */
async function realEvening(root: string, program: Command, output: string[]): Promise<void> {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root);
  const store = new ExecRequestStore(root);
  const noGraph = '';
  const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [{ seat: 'Host', title: 'Answer', graphId: noGraph, inputs: {}, said: 'A fixed answer' }] });
  const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
  const lines: ReturnType<typeof deviceLine>[] = [];
  // source: src/ux-sim/sim-world/supervisors/GUEST-TOAST-IS-WRITTEN-BY-MANY.ts — bounded wait for the real local device wire.
  const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
    for (let n = 0; n < 600; n++) {
      const result = find(); if (result) return result;
      await Bun.sleep(10); // wait-reason: the local websocket and runner deliver asynchronously
    }
    throw new Error(`expected ${what}; observed timeout`);
  };
  try {
    const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
    const allNews: LineNews[][] = [];
    // source: src/device-door/door.ts — ten requests per device per minute; three devices make 30 without disabling the real limit.
    for (let d = 0; d < 3; d++) {
      const news: LineNews[] = []; allNews.push(news);
      const line = deviceLine({ address, kind: 'lg', name: `Room ${d}`, news: m => news.push(m) }); lines.push(line);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.equal(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true, 'expected device pairing to succeed');
      await wait(() => news.some(m => m.k === 'welcome'), 'device welcome');
    }
    guestsOn(root, 'evening');
    for (let i = 0; i < 30; i++) {
      const n = Math.floor(i / 10), id = lines[n]!.say(`private visitor phrase ${i}`);
      const reply = await wait(() => allNews[n]!.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), `wish ${i} acknowledgement`);
      assert.equal(reply.k, 'ok', `expected wish ${i} accepted; observed ${JSON.stringify(reply)}`);
    }
    await wait(() => { const items = store.list(); return items.length === 30 && items.every(item => item.status === 'done'); }, '30 completed wishes');
    guestsOff(root);
    output.length = 0;
    await program.parseAsync(['node', 'eln', 'guests', 'report']);
    const expected = 'Guest wishes captured from closed days: 30; done: 30; failed: 0; not ended: 0. Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 30; unknown 0. A wish may have more than one kind. Failure reasons: internet unavailable 0; model no answer 0; unknown 0. Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.';
    assert.equal(output.join('\n'), expected, `expected ${JSON.stringify(expected)}, observed ${JSON.stringify(output)}`);
    assert.equal(output.join('\n').includes('private visitor phrase'), false, `expected no visitor wording, observed ${JSON.stringify(output)}`);
    const erased = eraseGuestRequests(root);
    assert.equal(erased, 30, `expected 30 erased wishes, observed ${erased}`);
    output.length = 0;
    await program.parseAsync(['node', 'eln', 'guests', 'report']);
    assert.equal(output.join('\n'), expected, `expected retained ${JSON.stringify(expected)}, observed ${JSON.stringify(output)}`);
    assert.equal(output.join('\n').includes('private visitor phrase'), false, `expected no visitor wording after erase, observed ${JSON.stringify(output)}`);
  } finally { for (const line of lines) line.stop(); door.close(); }
}
