import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { whatItSees } from '../../../device-door/what-it-sees.js';
import { drawingsFolder, GUEST_DRAWING_GRAPH } from '../../../exec-requests/guest-drawing.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOME = join(process.cwd(), 'apps/stage-devices/tv/home');
const SECOND = 1000, MINUTE = 60 * SECOND; // not-policy: clock units in the made-up browser

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TV-IDLE-HANGS-THE-DRAWINGS', title: 'The idle television hangs this evening’s drawings',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'idle-wall'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(get: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 1000; n++) { const found = get(); if (found) return found; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed no matching event within ten seconds`); }; // wait-reason: local runner and encrypted door run asynchronously
      let model = '', block: (() => void) | undefined, blocking = false;
      const graphs = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => { if (blocking) await new Promise<void>((resolve) => { block = resolve; }); return model; } });
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources }); // not-policy: prompt observations in this simulated outside world
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const page = new JSDOM('<!doctype html><body><nav></nav><main></main></body>', { url: 'http://tv.local/', runScripts: 'outside-only' }); undo.push(() => page.window.close());
      const win = page.window as any; let now = Date.now(); win.Date.now = () => now;
      const intervals: { fn: () => void; ms: number; due: number }[] = [];
      win.setInterval = (fn: () => void, ms: number) => { intervals.push({ fn, ms, due: now + ms }); return intervals.length; };
      for (const file of ['gallery.js', 'home.js']) win.eval(readFileSync(join(HOME, file), 'utf8'));
      const H = win.HOME; H.may = ['see']; H.invite = ['그림 그리기']; H.draw();
      const doc = win.document as Document;
      const looking: any[] = [], author: any[] = [];
      const viewer = deviceLine({ address, kind: 'lg', name: 'wall', news: (m) => { looking.push(m); if (m.k === 'work' || (m as any).k === 'wall') H.take(m); } }); undo.push(viewer.stop);
      const speaker = deviceLine({ address, kind: 'ipad', name: 'speaker', news: (m) => author.push(m) }); undo.push(speaker.stop);
      for (const events of [looking, author]) { const digits: any = await wait(() => events.find((m) => m.k === 'digits'), 'pairing digits'); assert.ok(door.accept(digits.digits, { may: events === looking ? ['see'] : ['see', 'say'], titles: true, answers: true }).ok, 'Expected device acceptance; observed pairing rejection'); await wait(() => events.find((m) => m.k === 'welcome'), 'welcome'); }
      H.answer = (m: any) => { if (m.e === 'wall') viewer.send({ k: 'wall', after: m.after, token: m.token }); };
      const advance = async (ms: number) => { const end = now + ms; while (now < end) { now += SECOND; for (const timer of intervals) if (now >= timer.due) { timer.due = now + timer.ms; timer.fn(); } await Bun.sleep(2); } }; // wait-reason: let the real door deliver each requested frame between simulated seconds
      await wait(() => looking.find((m) => m.k === 'work'), 'initial work');
      await advance(MINUTE + 2 * SECOND);
      await wait(() => looking.find((m) => m.k === 'wall'), 'empty wall answer');
      assert.ok(doc.body.textContent?.includes('버튼을 누르고 말해 주세요'), `E1 expected today's invitation with no drawings; observed ${doc.body.textContent}`);
      const subjects = ['푸른 고래', '작은 꽃', '둥근 달', '노란 새'];
      for (const subject of subjects) {
        model = `yes\n${subject}\n<svg viewBox="0 0 160 90">\n${Array.from({ length: 8 }, (_, n) => `<circle cx="${10 + n * 15}" cy="40" r="6" fill="#789A83"/>`).join("\n")}\n</svg>`;
        const id = speaker.say(`${subject} 그려 줘`), ok: any = await wait(() => author.find((m) => m.k === 'ok' && m.id === id), `wish accepted for ${subject}`);
        await wait(() => looking.flatMap((m) => m.k === 'work' ? m.list : []).find((w: any) => w.i === ok.i && w.s === 'done' && w.result?.svg), `finished drawing ${subject}`);
      }
      await advance(MINUTE + 2 * SECOND);
      const seen: string[] = [];
      for (let n = 0; n < 4; n++) {
        await wait(() => doc.querySelector('.pic svg') && subjects.some((s) => doc.body.textContent?.includes(s)), `a displayed drawing at position ${n}`);
        const text = subjects.find((s) => doc.body.textContent?.includes(s))!; seen.push(text);
        if (n < 3) { const previous = looking.filter((m) => m.k === 'wall').length; await advance(12 * SECOND); await wait(() => looking.filter((m) => m.k === 'wall').length > previous, 'next wall message'); }
      }
      assert.equal(new Set(seen).size, 4, `C1/U1 expected four distinct drawings; observed ${JSON.stringify(seen)}`);
      assert.ok(doc.body.textContent?.includes('버튼을 누르고 그림을'), `C1 expected invitation below the picture; observed ${doc.body.textContent}`);
      for (let elapsed = 0; elapsed < 84; elapsed += 12) { await advance(12 * SECOND); const count = doc.querySelectorAll('main svg').length; assert.equal(count, 1, `U1 expected one drawing still displayed through three minutes; observed ${count}`); }
      assert.equal(new Set(seen).size, 4, `U1 expected every drawing once in the first cycle; observed ${JSON.stringify(seen)}`);
      const beforeWish = looking.length; blocking = true; const wish = speaker.say('초록 나무 그려 줘');
      await wait(() => author.find((m) => m.k === 'ok' && m.id === wish), 'new wish accepted');
      await wait(() => looking.slice(beforeWish).some((m) => m.k === 'work' && m.list.some((w: any) => w.s === 'run' || w.s === 'wait')), 'new work message at the screen');
      assert.ok(!doc.body.textContent?.includes('버튼을 누르고 그림을'), `C2 expected new work instead of gallery at its next door message; observed ${doc.body.textContent}`);
      await wait(() => block, 'the new wish to enter the model'); block!(); blocking = false;
      await wait(() => !runner.store.list().some((w) => w.status === 'running' || w.status === 'planning'), 'new work to end');
      const before = await sources.work(true), device = { may: ['see'] as const, titles: true, answers: true };
      const beforeList = whatItSees(before, [], device), hanging = beforeList.filter((w) => w.result?.kind === 'poster');
      assert.equal(hanging.length, 2, 'E1 expected the two newest drawings in the room list');
      const removed = hanging[0]!.i, taken = runner.store.list().find((w) => w.id === removed)!.seats.find((s) => s.graphId === GUEST_DRAWING_GRAPH)!.runId;
      unlinkSync(join(drawingsFolder(root), `${taken}.svg`));
      const all = await sources.work(true), remaining = all.filter((w) => w.status === 'done' && w.picture).length;
      assert.equal(remaining, 3, `C3 expected three drawings after removal; observed ${remaining}`);
      const afterList = whatItSees(all, [], device);
      assert.notEqual(afterList.find((w) => w.i === removed)?.result?.kind, 'poster', 'C1/U1 taken-down drawing must leave its frame at the next list');
      assert.deepEqual(afterList.find((w) => w.i === hanging[1]!.i)?.result, hanging[1]!.result, 'E1 the other displayed drawing remains unchanged');
      assert.deepEqual(all.filter((w) => w.picture).map((w) => [w.id, w.picture]), before.filter((w) => w.picture && w.id !== removed).map((w) => [w.id, w.picture]), 'E1 all remaining drawings remain unchanged');
      let cursor = '', marker = 10000; // not-policy: separate explicit wall requests from the page's tokens
      for (let n = 0; n < 5; n++) {
        const token = ++marker; viewer.send({ k: 'wall', after: cursor, token });
        const reply: any = await wait(() => looking.find((m) => m.k === 'wall' && m.token === token), 'wall response after a drawing is taken down');
        assert.notEqual(reply.item?.i, removed, `C3 expected removed drawing ${removed} not to be sent; observed ${reply.item?.i}`);
        cursor = reply.item?.i ?? '';
      }
      // Fifty real store records point to drawings that have already been shown on the wall.
      const kept = runner.store.list().find((w) => w.status === 'done' && w.seats.some((seat) => readdirSync(drawingsFolder(root)).includes(`${seat.runId}.svg`)))!;
      for (let n = 0; n < 47; n++) runner.store.save({ ...kept, id: randomUUID(), createdAt: new Date(Date.now() + n).toISOString() }); // not-policy: fifty total eligible records
      H.take({ k: 'work', list: [{ i: 'busy', s: 'run', name: 'busy' }] }); H.take({ k: 'work', list: [] });
      const distinct = new Set<string>(); await advance(MINUTE + 2 * SECOND);
      for (let n = 0; n < 50; n++) {
        const last: any = looking.filter((m) => m.k === 'wall' && m.token < 10000).at(-1);
        assert.ok(last?.item, `E2 expected drawing ${n + 1} of fifty; observed ${JSON.stringify(last)}`);
        distinct.add(last.item.i);
        const count = doc.querySelectorAll('main svg').length;
        assert.equal(count, 1, `E2 expected exactly one SVG at drawing ${n + 1}; observed ${count}`);
        if (n < 49) { const previous = looking.length; await advance(12 * SECOND); await wait(() => looking.slice(previous).find((m) => m.k === 'wall' && m.token < 10000), 'next one of fifty drawings'); }
      }
      assert.equal(distinct.size, 50, `E2 expected fifty distinct wall replies; observed ${distinct.size}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
