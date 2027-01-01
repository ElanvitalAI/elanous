import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, chmodSync, unlinkSync } from 'node:fs';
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
  id: 'GUEST-DAY-KEEPS-THE-LAST-GOOD-LIST', title: 'One switch for an evening with guests',
  async run(ctx) {
    const base = isInsideOpsRoot(tmpdir()) && process.platform !== 'win32' ? '/tmp' : tmpdir();
    if (isInsideOpsRoot(base)) return simWorldFailure(`Expected isolated test directory; observed operational root ${base}`);
    const root = mkdtempSync(join(base, 'guest-day-')); mkdirSync(join(root, 'device-door'), { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const original = { ko: ['짧은 글', '그림', '커피', '가게 줄'], en: ['a short text', 'a drawing', 'coffee', 'a line for your shop'] };
      const good = join(root, 'device-door', 'can-do.good.json');
      writeFileSync(canDoFile(root), JSON.stringify(original), { mode: 0o600 });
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
      await cli('on', '--occasion', '개소식');
      assert.equal(statSync(good).mode & 0o777, 0o600, 'Expected good copy mode 600');
      const copy = readFileSync(good, 'utf8');
      writeFileSync(canDoFile(root), JSON.stringify({ ko: [], en: [] }));
      await cli('on', '--occasion', '개소식');
      assert.equal(readFileSync(good, 'utf8'), copy, 'Expected incomplete list not to replace good copy');
      writeFileSync(canDoFile(root), '{broken');
      const text = '비밀스러운 평범한 일 부탁합니다', id = line.say(text);
      const ok = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'sentence accepted');
      assert.equal(ok.k, 'ok', `Expected sentence accepted; observed ${JSON.stringify(ok)}`);
      const run = (ok as { i?: string }).i;
      const works = () => news.flatMap((m) => m.k === 'work' ? m.list : []);
      const hidden = await wait(() => works().find((w) => w.i === run), 'work on screen');
      assert.equal(hidden.name, '한마디', `Expected hidden sentence; observed ${JSON.stringify(hidden)}`);
      const output = await cli('on', '--occasion', '개소식');
      assert.match(output, /last good list was put back/i, `Expected recovery notice; observed ${output}`);
      const restored = JSON.parse(readFileSync(canDoFile(root), 'utf8'));
      assert.deepEqual(restored.ko, original.ko); assert.deepEqual(restored.en, original.en); assert.equal(restored.guests, true);
      const text2 = '또 다른 비밀스러운 부탁입니다', id2 = line.say(text2);
      const ok2 = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id2), 'second sentence accepted');
      assert.equal(ok2.k, 'ok', `Expected second sentence accepted; observed ${JSON.stringify(ok2)}`);
      await wait(() => works().find((w) => w.i === (ok2 as { i?: string }).i), 'second work on screen');
      assert.ok(!JSON.stringify(works()).includes(text) && !JSON.stringify(works()).includes(text2), `Expected unread sentences hidden; observed ${JSON.stringify(works())}`);
      unlinkSync(good); writeFileSync(canDoFile(root), '{broken');
      const missing = await cli('on', '--occasion', '개소식');
      assert.ok(missing.includes(canDoFile(root)) && /no good copy/i.test(missing), `Expected full path and no-copy notice; observed ${missing}`);
      assert.equal(JSON.parse(readFileSync(canDoFile(root), 'utf8')).guests, true);
      writeFileSync(good, '{broken', { mode: 0o600 }); writeFileSync(canDoFile(root), '{broken');
      const broken = await cli('on', '--occasion', '개소식');
      assert.match(broken, /no good copy/i, `Expected no-copy notice; observed ${broken}`);
      writeFileSync(good, JSON.stringify(original)); chmodSync(good, 0o666); writeFileSync(canDoFile(root), '{broken');
      const unsafe = await cli('on', '--occasion', '개소식');
      assert.match(unsafe, /no good copy/i, `Expected unsafe copy rejected; observed ${unsafe}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(`Expected guest-day checks to pass; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  },
}];
