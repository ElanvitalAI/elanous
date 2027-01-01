import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { GUEST_BOOK_GRAPH, guestBookFile } from '../../../exec-requests/guest-book.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-TAKES-A-RESULT-DOWN', title: 'A host takes a guest result off every screen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host-down'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 800; n += 1) { const value = find(); if (value) return value; await Bun.sleep(10); } // wait-reason: real graph and socket run asynchronously; not-policy: eight seconds for a busy test machine
        throw new Error(`expected ${what}; observed no matching event within eight seconds`);
      };
      const shapes = Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`); // not-policy: a made-up drawing
      const drawing = ['yes', '우주를 나는 고래', '<svg viewBox="0 0 160 90">', ...shapes, '</svg>'].join('\n');
      const graphs = await installedGraphs(), store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs, callLLM: async (prompt, _thinking, soFar) => {
        if (prompt.includes('verdict =')) return JSON.stringify({ outcome: 'ok', verdict: 'yes', line: '축하합니다', guest: '' });
        const lines = drawing.split('\n');
        for (let n = 1; n <= lines.length; n += 1) { soFar?.(`${lines.slice(0, n).join('\n')}\n`); await Bun.sleep(30); } // wait-reason: the made-up model streams one shape at a time; not-policy: a visible painting interval
        return drawing;
      } });
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources }); // not-policy: fast test look
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const connect = async (may: ('see' | 'say' | 'decide')[]) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind: 'lg', name: 'screen', news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), 'device joining digits');
        const accepted = door.accept(digits.digits, { may, titles: true, answers: true }); assert.ok(accepted.ok, `expected device accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.find((m) => m.k === 'welcome'), 'device welcome');
        return { line, news, list: () => news.filter((m) => m.k === 'work').at(-1)?.list ?? [] };
      };
      const host = await connect(['see', 'decide']), screen = await connect(['see', 'say']), viewer = await connect(['see']);
      const reply = async (news: LineNews[], id: string): Promise<Extract<LineNews, { k: 'ok' | 'no' }> & { why?: string }> => wait(() => news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => (m.k === 'ok' || m.k === 'no') && m.id === id), `reply to ${id}`);
      const say = async (text: string) => { const r = await reply(screen.news, screen.line.say(text)); assert.equal(r.k, 'ok', `expected accepted request, observed ${JSON.stringify(r)}`); assert.ok(r.i, `expected request id, observed ${JSON.stringify(r)}`); return r.i; };
      const gone = async (id: string) => { for (const s of [host, screen]) await wait(() => s.news.some((m) => m.k === 'work') && !s.list().some((w) => w.i === id || w.parent === id), `screen list without ${id}; observed ${JSON.stringify(s.list())}`); };
      const id = await say('우주를 나는 고래 그려 줘');
      for (const s of [host, screen]) await wait(() => s.list().find((w) => w.i === id && w.s === 'done' && w.result?.svg), `finished drawing on screen; observed ${JSON.stringify(s.list())}`);
      const refused = await reply(screen.news, screen.line.down(id)); assert.equal(refused.k, 'no', `expected see/say refusal; observed ${JSON.stringify(refused)}`); assert.equal(refused.why, 'right', `expected right refusal; observed ${JSON.stringify(refused)}`);
      const viewerRefused = await reply(viewer.news, viewer.line.down(id)); assert.equal(viewerRefused.why, 'right', `expected see-only refusal; observed ${JSON.stringify(viewerRefused)}`);
      assert.ok(screen.list().some((w) => w.i === id), `expected drawing to remain after refusal; observed ${JSON.stringify(screen.list())}`);
      const accepted = await reply(host.news, host.line.down(id)); assert.equal(accepted.k, 'ok', `expected host acceptance; observed ${JSON.stringify(accepted)}`); await gone(id);
      assert.ok(!(await sources.work(true)).some((w) => w.id === id), 'the gallery must not receive a hidden drawing');
      const running = await say('우주를 나는 고래 그려 줘');
      await wait(() => screen.list().find((w) => w.i === running && w.s === 'run' && w.result?.svg), `painting in progress; observed ${JSON.stringify(screen.list())}`);
      const early = await reply(host.news, host.line.down(running)); assert.equal(early.k, 'ok', `expected running picture hidden; observed ${JSON.stringify(early)}`); await gone(running);
      await wait(() => store.get(running)?.status === 'done', `painting to finish; observed ${store.get(running)?.status}`); await Bun.sleep(100); // wait-reason: allow the door's next look after completion; not-policy: multiple fast test looks
      for (const s of [host, screen]) assert.ok(!s.list().some((w) => w.i === running || w.parent === running), `expected hidden finished picture; observed ${JSON.stringify(s.list())}`);
      const book = await say('방명록에 축하합니다 라고 남겨 줘');
      await wait(() => store.get(book)?.status === 'done', `guest book completion; observed ${store.get(book)?.status}`);
      const row = store.get(book)!, runId = row.seats.find((s) => s.graphId === GUEST_BOOK_GRAPH)?.runId;
      assert.ok(runId, `expected guest-book run; observed ${JSON.stringify(row.seats)}`);
      const before = readFileSync(guestBookFile(root), 'utf8'); assert.ok(before.includes('축하합니다'), `expected printed line; observed ${before}`);
      const hidden = await reply(host.news, host.line.down(book)); assert.equal(hidden.k, 'ok', `expected book taken down; observed ${JSON.stringify(hidden)}`);
      const after = readFileSync(guestBookFile(root), 'utf8'); assert.ok(after.includes(`taken-down:${book}`) && after.includes('display:none!important'), `expected printable line hidden by style, observed ${after}`);
      await gone(book);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
