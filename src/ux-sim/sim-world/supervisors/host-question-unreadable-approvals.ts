import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createTrial } from '../../../../scripts/device-door/trial.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { doorKeys } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-QUESTION-UNREADABLE-APPROVALS',
  title: 'An unreadable approval list does not erase a guest question',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host-question');
    const undo: (() => void)[] = [];
    try {
      const t = await createTrial(root, 25); let broken = false;
      const sources = createElanousSources({ runner: t.runner, ledger: t.ledger, root, configDir: root, approvals: (req, deps) => broken ? Promise.resolve(new Response('unavailable', { status: 503 })) : handleGraphApprovals(req, deps) });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: t.devices, sources, lookMs: 25 }); undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: 'helper', news: m => news.push(m) }); undo.push(line.stop);
      const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let i = 0; i < 600; i++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}, observed timeout`); }; // wait-reason: the real graph and socket run asynchronously
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'device digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say', 'decide'], titles: true, answers: true }).ok, 'expected device to join');
      await wait(() => news.some(m => m.k === 'welcome'), 'device welcome');
      const id = line.say('Please write an invitation');
      const accepted = await wait(() => news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === id), 'request accepted');
      const workId = accepted.i; assert.ok(workId, 'expected a real runner request id');
      await wait(() => news.some(m => m.k === 'work' && m.list.some(w => w.s === 'ask' && w.parent === workId)), 'guest question');
      broken = true;
      await assert.rejects(sources.asks(), /graph approvals unavailable: 503/, 'expected a failed read, not an empty list');
      const before = news.length; await door.look();
      assert.ok(!news.slice(before).some(m => m.k === 'work' && !m.list.some(w => w.s === 'ask' && w.parent === workId)), 'expected the last question to remain visible while reading fails');
      broken = false;
      const questions = await sources.asks();
      assert.ok(questions.some(q => q.work === workId), 'expected the question after recovery');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const close of undo.reverse()) close(); }
  },
}];
