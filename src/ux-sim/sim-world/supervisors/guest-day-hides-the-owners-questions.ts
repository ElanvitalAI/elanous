import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createTrial } from '../../../../scripts/device-door/trial.js';
import { canDoFile, guestsNow } from '../../../device-door/can-do.js';
import { guestDayAdmission, guestsOff, guestsOn, guestsStatus } from '../../../device-door/guest-day.js';
import { checkGuestSettings } from '../../../device-door/ready-check.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-HIDES-THE-OWNERS-QUESTIONS',
  title: 'Guest day keeps owner questions off shared screens',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-questions');
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(f: () => T | undefined | false, label: string): Promise<T> => {
        for (let n = 0; n < 1000; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } // wait-reason: allow the real door and runner to exchange messages
        throw new Error(`Expected ${label}, observed timeout`);
      };
      const t = await createTrial(root, 20); undo.push(() => t.door.close()); // not-policy: short polling for the simulated door
      const address = `127.0.0.1:${t.door.listen('127.0.0.1', 0)}`;
      const connect = async (kind: 'lg' | 'samsung' | 'ipad' | 'glasses', shared: boolean, titles = true) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: m => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), `${kind} digits`);
        assert.ok(digits.k === 'digits' && t.door.accept(digits.digits, { shared, may: ['see', 'say', 'decide'], titles, answers: true }).ok);
        await wait(() => news.some(m => m.k === 'welcome'), `${kind} welcome`);
        return { line, news, list: () => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [] };
      };
      const screen = await connect('lg', true), untitled = await connect('samsung', true, false), tablet = await connect('ipad', false), phone = await connect('glasses', false);
      const owner = t.runner.submit('Owner confidential work').id;
      await wait(() => screen.list().some(w => w.parent === owner && w.ask === '이 초안으로 이어 갈까요?'), 'ordinary-day owner question');
      await wait(() => untitled.list().some(w => w.s === 'ask' && w.parent === owner && w.ask === '결정 하나가 기다립니다'), 'ordinary-day owner question on screen without titles');
      mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: t.graphs.map(graph => graph.id) }), { mode: 0o600 });
      await wait(() => !screen.list().some(w => w.s === 'ask' && w.parent === owner) && phone.list().some(w => w.parent === owner), 'owner question removed on guest day and retained on phone');
      await wait(() => !untitled.list().some(w => w.s === 'ask' && w.parent === owner), 'owner question removed from screen without titles');
      const hiddenUntitled = JSON.stringify(untitled.list());
      assert.ok(!hiddenUntitled.includes('이 초안으로 이어 갈까요?') && !hiddenUntitled.includes('함께해 주셔서 고맙습니다') && !untitled.list().some(w => w.s === 'ask' && w.parent === owner), `Expected neither owner question nor its title or draft on screen without titles, observed ${hiddenUntitled}`);
      const hidden = JSON.stringify(screen.list());
      assert.ok(!hidden.includes('이 초안으로 이어 갈까요?') && !hidden.includes('함께해 주셔서 고맙습니다'), `Expected neither owner question title nor draft, observed ${hidden}`);
      const id = tablet.line.say('Guest invitation');
      const taken = await wait(() => tablet.news.find(m => m.k === 'ok' && m.id === id), 'guest request accepted');
      assert.ok(taken.k === 'ok' && taken.i); const guest = taken.i;
      const q = await wait(() => tablet.list().find(w => w.parent === guest && w.ask === '이 초안으로 이어 갈까요?' && w.why === '함께해 주셔서 고맙습니다'), 'guest question with full draft');
      assert.deepEqual(q.can, ['yes', 'no'], `Expected guest question answerable, observed ${JSON.stringify(q)}`);
      await wait(() => screen.list().some(w => w.s === 'ask' && w.parent === guest), 'guest question on screen');
      await wait(() => untitled.list().some(w => w.s === 'ask' && w.parent === guest), 'guest question on screen without titles');
      assert.ok(!untitled.list().some(w => w.s === 'ask' && w.parent === owner), `Expected no owner question on screen without titles after guest request, observed ${JSON.stringify(untitled.list())}`);
      t.ledger.raise({ title: 'Private contract decision', category: 'scope', scqa: { s: 'One contract', c: 'Choose one' }, options: [{ key: 'a', label: 'Accept', consequence: 'Accept' }, { key: 'b', label: 'Reject', consequence: 'Reject' }], recommendation: { option: 'a', why: 'Useful' }, raisedBy: { agent: 'CMO' }, crossCheckSkipped: 'Simulation' });
      await wait(() => phone.list().some(w => w.ask === 'Private contract decision'), 'phone decision card');
      await Bun.sleep(100); // wait-reason: allow the next screen look after the card is written
      const screenText = JSON.stringify(screen.list());
      assert.ok(!screenText.includes('Private contract decision'), `Expected no private decision card, observed ${screenText}`);
      assert.ok(!screen.list().some(w => w.s === 'ask' && w.parent === owner), `Expected no owner question on screen, observed ${screenText}`);
      assert.ok(phone.list().some(w => w.parent === owner && w.ask === '이 초안으로 이어 갈까요?' && w.why === '함께해 주셔서 고맙습니다'), `Expected phone owner title and draft, observed ${JSON.stringify(phone.list())}`);
      // The file breaks: the wall stays as with guests, the door takes nobody unasked, and one line says how to mend it.
      const file = canDoFile(root), asksOwner = () => screen.list().some(w => w.s === 'ask' && w.parent === owner);
      rmSync(file); await wait(asksOwner, 'ordinary day again without the file');
      assert.equal(guestDayAdmission(root, Date.now).guest(), false, 'Expected an ordinary day at the door without the file');
      for (const broken of ['{broken', '[]', '{"guests":"no"}']) {
        writeFileSync(file, broken); await wait(() => !asksOwner(), `owner question hidden with ${broken}`);
        assert.ok(!JSON.stringify(screen.list()).includes('Owner confidential work'), `Expected no owner words on the wall with ${broken}, observed ${JSON.stringify(screen.list())}`);
        assert.equal(guestDayAdmission(root, Date.now).guest(), true, `Expected guest limits at the door with ${broken}`);
        assert.match(guestsStatus(root), /unknown.*eln guests off/, 'Expected the way to mend it');
        assert.match((await checkGuestSettings(root, async () => []))[0]!.text, /읽지 못함.*eln guests on/u, 'Expected the check before a guest day to say it too');
        guestsOff(root); assert.equal(guestsNow(root), 'none', `Expected an ordinary day after mending ${broken}`);
        await wait(asksOwner, `owner question back after mending ${broken}`);
      }
      assert.ok(readdirSync(dirname(file)).some(name => name.includes('.unreadable-')), 'Expected the unreadable file to be kept aside');
      writeFileSync(file, '{broken'); guestsOn(root, 'Opening'); assert.equal(guestsNow(root), 'here');
      writeFileSync(file, '{broken'); assert.equal(guestsNow(root), 'unknown'); guestsOff(root); assert.equal(guestsNow(root), 'none', 'Expected the guest day to end although its file broke');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const close of undo.reverse()) close(); }
  },
}];
