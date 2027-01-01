import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsCommands } from '../../../cli/guests-cli.js';
import { eraseGuestRequests, guestRequestReport } from '../../../device-door/erase-guests.js';
import { guestsOff, guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createWishWait } from '../../../device-door/wish-wait.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-REPORT-REST-OPEN',
  title: 'Closed guest request counts survive erasure without guest words',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-report');
    mkdirSync(root, { recursive: true });
    const source = getElanousConfigDirOverrideSource();
    const previous = source ? getElanousConfigDir() : undefined;
    const oldLog = console.log;
    try {
      setElanousConfigDir(root);
      guestsOn(root, 'Evening', new Date('2000-01-01T00:00:00Z'));
      const store = new ExecRequestStore(root);
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) {
        const wish = store.create(`guest-private-${i}`, undefined, 'device');
        ids.push(wish.id);
        wish.status = i < 24 ? 'done' : 'failed';
        wish.summary = `guest-result-${i}`;
        wish.attachments = [{ name: `guest-attachment-${i}`, path: `guest-path-${i}` }];
        wish.session = `guest-session-${i}`;
        wish.seats = [{ seat: `guest-seat-${i}`, title: `guest-title-${i}`, status: 'done', graphId: wish.id, runId: `run-${i}`, reason: `guest-reason-${i}`, inputs: { private: `guest-input-${i}` } }];
        wish.results = [{ seat: `guest-result-seat-${i}`, kind: 'text', title: `guest-result-title-${i}`, url: `guest-url-${i}`, sources: [{ title: `guest-source-${i}`, url: `guest-source-url-${i}` }] }];
        wish.approvals = [{ graphId: wish.id, runId: `run-${i}`, message: `guest-approval-${i}` }];
        store.save(wish);
      }
      // Two overlapping one-minute waits produce two minutes of waiting and 90 seconds of observed outage.
      const waits = createWishWait(root), base = Date.now();
      const work = ids.slice(0, 2).map(id => ({ id, text: 'private wait', status: 'failed' as const, why: INTERNET_AWAY, start: base, summary: '', seats: [] }));
      for (const [i, w] of work.entries()) waits.record({ id: w.id, device: 'screen', sayId: `say-${i}`, text: w.text, createdAt: base });
      const sync = (index: number, now: number, away: boolean) => waits.sync({ work: [work[index]!], now, isAway: async () => away, start: async () => 'retry' });
      await sync(0, base, true);
      await sync(1, base + 30_000, true);
      await sync(0, base + 60_000, false);
      await sync(0, base + 60_000, false);
      await sync(1, base + 90_000, false);
      const owner = store.create('owner request', undefined, 'phone');
      owner.status = 'done'; store.save(owner);
      guestsOff(root);
      const report = async () => {
        const lines: string[] = [];
        console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
        try {
          const program = new Command();
          registerGuestsCommands(program);
          await program.parseAsync(['node', 'eln', 'guests', 'report']);
        } finally { console.log = oldLog; }
        return lines.join('\n');
      };
      const expected = 'Completed (all closed guest days): 24\nFailed (all closed guest days): 6\nRefused at device door (latest guest day): 0\nInternet-wait time, summed across wishes (latest guest day): 120000 ms\nObserved internet outage affecting wishes, overlapping waits counted once (latest guest day): 90000 ms';
      assert.deepEqual(guestRequestReport(root), { completed: 24, failed: 6, refused: 0, waitingMs: 120000, observedOutageMs: 90000 });
      assert.equal(await report(), expected);
      assert.equal(eraseGuestRequests(root), 30);
      assert.deepEqual(guestRequestReport(root), { completed: 24, failed: 6, refused: 0, waitingMs: 120000, observedOutageMs: 90000 });
      assert.equal(await report(), expected);
      assert.equal(eraseGuestRequests(root), 0);
      assert.equal(store.get(owner.id)?.text, 'owner request');
      const kept = readFileSync(join(root, 'device-door', 'guest-request-counts.json'), 'utf8');
      assert.equal(kept.includes('guest-private-'), false);
      assert.equal(kept.includes('guest-result-'), false);
      // The CLI's error path must not echo even malformed guest-controlled data.
      writeFileSync(join(root, 'device-door', 'guest-request-counts.json'), 'guest-secret-invalid-json');
      const oldError = console.error, oldExitCode = process.exitCode;
      const errors: string[] = [];
      try {
        console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
        const program = new Command();
        registerGuestsCommands(program);
        await program.parseAsync(['node', 'eln', 'guests', 'report']);
        assert.deepEqual(errors, ['Guest request counts are unavailable. Check that guest time has ended and all requests have finished.']);
        assert.equal(process.exitCode, 1);
      } finally { console.error = oldError; process.exitCode = oldExitCode; }
      const other = join(ctx.universeRoot, 'refusal-door');
      mkdirSync(other, { recursive: true });
      const actual = new ExecRequestStore(other);
      let clock = Date.now();
      const door = createDeviceDoor({ keys: await doorKeys(other), devices: createDeviceList(other), root: other, now: () => clock, sources: { work: async () => [], asks: async () => [], start: async (text) => { const wish = actual.create(text, undefined, 'device'); wish.status = 'done'; actual.save(wish); return wish.id; }, answer: async () => 'gone' } });
      const news: LineNews[] = [];
      const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: 'screen', news: event => news.push(event) });
      try {
        // source: src/ux-sim/sim-world/supervisors/GUEST-REFUSED-KINDLY-IN-FOUR-LANGUAGES.ts
        const wait = async <T>(find: () => T | undefined): Promise<T> => { for (let i = 0; i < 600; i++) { const value = find(); if (value) return value; await Bun.sleep(10); } throw new Error('Device did not answer'); }; // Wait for the asynchronous local socket.
        const digits = await wait(() => news.find(event => event.k === 'digits'));
        assert.equal(door.accept(digits.digits, { may: ['see', 'say'] }).ok, true);
        await wait(() => news.find(event => event.k === 'welcome'));
        guestsOn(other, 'First', new Date('2001-01-01T00:00:00Z'));
        for (let i = 0; i < 24; i++) {
          // source: src/device-door/door.ts — move beyond the per-minute rate limit between simulated wishes.
          clock += 60_001;
          const id = `accepted-${i}`;
          line.say(`private wish ${i}`, id);
          assert.equal((await wait(() => news.find(event => event.k === 'ok' && event.id === id))).k, 'ok');
        }
        for (let i = 0; i < 6; i++) {
          const id = `refused-${i}`;
          assert.equal(line.send({ k: 'say', text: `private refused ${i}`, id, to: 'unavailable' }), true);
          const answer = await wait(() => news.find(event => event.k === 'no' && event.id === id));
          assert.equal(answer.k, 'no');
        }
        const prior = news.length;
        line.send({ k: 'say', text: 'private wish retry', id: 'refused-0', to: 'unavailable' });
        await wait(() => news.slice(prior).find(event => event.k === 'no' && event.id === 'refused-0'));
        guestsOff(other);
        assert.deepEqual(guestRequestReport(other), { completed: 24, failed: 0, refused: 6, waitingMs: 0, observedOutageMs: 0 });
        assert.equal(eraseGuestRequests(other), 24);
        assert.deepEqual(guestRequestReport(other), { completed: 24, failed: 0, refused: 6, waitingMs: 0, observedOutageMs: 0 });
        guestsOn(other, 'Second', new Date('2002-01-01T00:00:00Z'));
        const again = news.length;
        line.send({ k: 'say', text: 'private wish another evening', id: 'refused-0', to: 'unavailable' });
        await wait(() => news.slice(again).find(event => event.k === 'no' && event.id === 'refused-0'));
        guestsOff(other);
        assert.equal(guestRequestReport(other).refused, 1);
        assert.equal(eraseGuestRequests(other), 0);
        assert.equal(guestRequestReport(other).refused, 1);
        assert.equal(readFileSync(join(other, 'device-door', 'guest-refusals.json'), 'utf8').includes('private wish'), false);
      } finally { line.stop(); door.close(); }
      ctx.recorder.event('request-counts', { completed: 24, failed: 6, erased: 30, firstEveningRefused: 6, secondEveningRefused: 1 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      console.log = oldLog;
      if (previous && source) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
