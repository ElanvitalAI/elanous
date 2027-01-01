import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-ONE-SWITCH', title: 'One switch for an evening with guests',
  async run(ctx) {
    const base = isInsideOpsRoot(tmpdir()) && process.platform !== 'win32' ? '/tmp' : tmpdir();
    if (isInsideOpsRoot(base)) return simWorldFailure(`Expected isolated test directory; observed operational root ${base}`);
    const root = mkdtempSync(join(base, 'guest-day-')); mkdirSync(join(root, 'device-door'), { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const oldCan = '{"ko":["차"],"en":["tea"]}\n', oldOccasion = 'ordinary day\n';
      writeFileSync(canDoFile(root), oldCan); writeFileSync(join(root, 'occasion.txt'), oldOccasion);
      const cli = async (...args: string[]): Promise<string> => {
        const child = spawnElanousBun([`--test=${root}`, 'guests', ...args], { stateDir: root, cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test' }, stdout: 'pipe', stderr: 'pipe' });
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        assert.equal(code, 0, `Expected guests ${args.join(' ')} to succeed; observed exit ${code}, stdout ${out}, stderr ${err}`);
        return out;
      };
      // not-policy: bounded local polling for the real door to deliver its messages
      // wait-reason: the local websocket delivers work asynchronously
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed no matching message`); };
      let release!: () => void; const blocked = new Promise<void>((resolve) => { release = resolve; }); undo.push(() => release());
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => { await blocked; return []; } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: local polling interval
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop); // not-policy: ephemeral local port
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      assert.ok(accepted.ok, `Expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.find((m) => m.k === 'welcome'), 'welcome');
      for (const occasion of ['개소식 저녁', '다시 만남']) { const told = await cli('on', '--occasion', occasion); assert.match(told, /can start: .*guest-book.*guest-drawing/u, `Expected the names of what a guest may start; observed ${told}`); }
      assert.equal(readFileSync(join(root, 'occasion.txt'), 'utf8'), '다시 만남', 'Expected updated occasion; observed a different file');
      const text = '비밀스러운 평범한 일 부탁합니다', id = line.say(text);
      const ok = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'sentence accepted');
      assert.equal(ok.k, 'ok', `Expected sentence accepted; observed ${JSON.stringify(ok)}`);
      const run = (ok as { i?: string }).i;
      const works = () => news.flatMap((m) => m.k === 'work' ? m.list : []);
      const hidden = await wait(() => works().find((w) => w.i === run), 'work on screen');
      assert.equal(hidden.name, '한마디', `Expected 한마디; observed ${JSON.stringify(hidden)}`);
      assert.ok(!JSON.stringify(works()).includes(text), `Expected no unread sentence; observed ${JSON.stringify(works())}`);
      await cli('off');
      assert.equal(readFileSync(canDoFile(root), 'utf8'), oldCan, 'Expected original can-do bytes; observed different bytes');
      assert.equal(readFileSync(join(root, 'occasion.txt'), 'utf8'), oldOccasion, 'Expected original occasion bytes; observed different bytes');
      await wait(() => works().find((w) => w.i === run && JSON.stringify(w).includes(text)), 'ordinary work text after off');
      writeFileSync(canDoFile(root), '{broken');
      const status = await cli();
      assert.match(status, /unknown.*cannot be read/i, `Expected unreadable status; observed ${status}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(`Expected guest-day checks to pass; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  },
}];
