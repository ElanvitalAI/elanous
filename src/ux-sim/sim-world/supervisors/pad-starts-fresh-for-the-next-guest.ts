import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** A portable mirror of the package rule, driven by the real door, runner and store. */
class Tablet {
  language = 'ja-JP'; page = 2; line = 'old answer';
  private lastTouch = 0; private resultAt: number | undefined; private running = new Set<string>();
  constructor(private readonly now: () => number) {}
  touch() { this.lastTouch = this.now(); }
  begin(id: string) { if (id) this.running.add(id); }
  finish(id: string) { if (this.running.delete(id)) this.resultAt = this.now(); }
  resetIfIdle() {
    if (this.running.size || this.now() - this.lastTouch < 30_000 || (this.resultAt !== undefined && this.now() - this.resultAt < 30_000)) return false;
    this.language = 'ko-KR'; this.page = 0; this.line = ''; return true;
  }
}

export async function guestDayWelcome(root: string): Promise<void> {
  mkdirSync(root, { recursive: true });
  const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [] });
  const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
  const stop: (() => void)[] = [];
  const wait = async <T>(find: () => T | undefined, expected: string): Promise<T> => {
    for (let n = 0; n < 600; n++) { const value = find(); if (value !== undefined) return value; await Bun.sleep(10); }
    throw new Error(`Expected ${expected}; observed no matching message`);
  };
  try {
    const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
    const welcome = async (kept?: KeptKey) => {
      const news: LineNews[] = [], line = deviceLine({ address, kind: 'ipad', name: 'guest tablet', kept, news: m => news.push(m) });
      stop.push(line.stop);
      if (!kept) { const digits = await wait(() => news.find(m => m.k === 'digits'), 'tablet pairing digits'); assert.equal(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true); }
      const message = await wait(() => news.find(m => m.k === 'welcome'), 'tablet welcome');
      return { message, kept: kept ?? await wait(() => news.find(m => m.k === 'keep')?.kept, 'tablet key'), line, news };
    };
    guestsOn(root, 'A guest evening');
    const during = await welcome();
    assert.deepEqual(during.message.invite, ['짧은 글', '그림', '방명록'], 'guest day invitation is sent by the real door');
    const clock = { time: 0 }, tablet = new Tablet(() => clock.time);
    tablet.touch(); clock.time = 29_999; assert.equal(tablet.resetIfIdle(), false, 'before thirty seconds the tablet stays as it is');
    const request = during.line.say('guest request'), accepted = await wait(() => during.news.find(m => m.k === 'ok' && m.id === request), 'request acceptance');
    assert.equal(accepted.k, 'ok'); const run = accepted.i!; tablet.begin(run); clock.time = 60_000; assert.equal(tablet.resetIfIdle(), false, 'while this tablet request runs nothing resets');
    tablet.finish(run); clock.time = 89_999; assert.equal(tablet.resetIfIdle(), false, 'a result younger than thirty seconds is protected');
    clock.time = 90_000; assert.equal(tablet.resetIfIdle(), true, 'exact expiry resets the tablet');
    assert.equal(tablet.language, 'ko-KR'); assert.equal(tablet.page, 0); assert.equal(tablet.line, '', 'thirty seconds after touch language, page, and line are host defaults');
    tablet.touch(); clock.time += 29_999; assert.equal(tablet.resetIfIdle(), false, 'a touch during the last second starts time anew');
    guestsOff(root); const after = await welcome(during.kept); assert.equal(after.message.invite, undefined, 'ordinary day has no guest invitation');
  } finally { for (const f of stop.reverse()) f(); door.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-STARTS-FRESH-FOR-THE-NEXT-GUEST', title: 'The tablet starts fresh for the next guest',
  async run(ctx) { try { await guestDayWelcome(join(ctx.universeRoot, 'pad-guest-day')); return { ok: true }; } catch (error) { return simWorldFailure(`Expected tablet reset through the real door; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`); } },
}];
