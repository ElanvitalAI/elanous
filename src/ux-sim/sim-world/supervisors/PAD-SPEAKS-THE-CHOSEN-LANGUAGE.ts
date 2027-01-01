import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-SPEAKS-THE-CHOSEN-LANGUAGE', title: 'Tablet language and the real local door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tablet-language'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    // wait-reason: the real local socket and runner deliver asynchronously; not-policy: local test deadline.
    const wait = async <T>(f: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed timeout`); };
    try {
      const table = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Tongue.swift');
      const home = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Home.swift');
      const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
      const rows = [...table.matchAll(/^\s*"([^"\n]+)": Words\((.*)\),?$/gm)];
      assert.ok(rows.length > 0, `Expected translation rows; observed ${rows.length}`);
      for (const [, key, args] of rows) {
        const values = [...args!.matchAll(/"([^"\n]*)"/g)].map(m => m[1]!);
        assert.equal(values.length, 4, `Expected four translations for ${key}; observed ${JSON.stringify(values)}`); // not-policy: four supported languages
        assert.ok(values.every(v => v.trim()), `Expected nonempty translations for ${key}; observed ${JSON.stringify(values)}`);
        assert.ok(!/[\uac00-\ud7a3]/.test(values[1]!), `Expected English without Hangul for ${key}; observed ${values[1]}`);
      }
      assert.match(home, /Home|public struct Home/, 'Expected the three-page home; observed no home');
      assert.match(home, /w\.result\?\.text \?\? w\.name/, 'Expected server result displayed unchanged; observed no direct result');
      assert.match(home, /ScrollView\(\[\.horizontal, \.vertical\]\)/, 'Expected accessible scrolling at large text size; observed no two-axis scroll');
      assert.match(ear, /PadTongue\.writeByHand\(tongue\)/, 'Expected localized handwriting label; observed no localized call');
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [] });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }), lookMs: 20 }); // not-policy: local polling interval
      undo.push(() => door.close());
      const news: LineNews[] = [];
      const pad = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: 'Tablet', news: m => news.push(m) }); undo.push(pad.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'] }).ok, 'Expected guest pairing accepted; observed refusal');
      await wait(() => news.find(m => m.k === 'welcome'), 'tablet welcome');
      const sentence = 'こんにちは、庭の絵を描いてください';
      const id = pad.say(sentence);
      const answer = await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), 'sentence accepted');
      assert.equal(answer.k, 'ok', `Expected sentence accepted; observed ${JSON.stringify(answer)}`);
      if (answer.k !== 'ok') throw new Error(`Expected ok; observed ${JSON.stringify(answer)}`);
      const job = await wait(() => store.list().find(w => w.id === answer.i), 'runner job');
      assert.equal(job.text, sentence, `Expected Japanese sentence unchanged; observed ${JSON.stringify(job.text)}`);
      ctx.recorder.event('tablet-received', { welcome: true, acknowledgement: answer.k, runnerSentence: job.text });
      return { ok: true };
    } catch (error) { return simWorldFailure(`Expected tablet language and local delivery; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
    finally { for (const stop of undo.reverse()) stop(); }
  },
}];
