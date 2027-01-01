// PAD-SPEAKS-THE-CHOSEN-LANGUAGE-REST-OPEN-3 — Received Elanous sentences remain unchanged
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

const SPOKEN_SENTENCE = 'Please summarize the garden notes in English';
const RECEIVED_RESULT = 'Here is your garden summary: 3 roses bloomed today.';
const RECEIVED_MULTILINGUAL = '今日の予定を3つにまとめました。';
const FAILED_REASON = 'Error: garden sensor offline';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PAD-REST-RECEIVED-SENTENCE',
    title: 'Received Elanous sentences remain unchanged',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'pad-received-sentence');
      mkdirSync(root, { recursive: true });
      const undo: (() => void)[] = [];
      // wait-reason: the real local socket and store polling deliver asynchronously; not-policy: local test deadline.
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 600; n += 1) {
          const value = find();
          if (value) return value;
          await Bun.sleep(10);
        }
        throw new Error(`Expected ${expected}; observed timeout`);
      };

      try {
        // 1. Verify the shipped tablet entry (StagePadApp -> PadRoot -> HomePad -> Home + Tongue)
        // displays received Elanous sentences directly without translating them through Tongue.
        const stagePadApp = ctx.readProduct('apps/stage-devices/apple/Pad/StagePadApp.swift');
        const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
        const home = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Home.swift');
        const tongue = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Tongue.swift');

        assert.match(stagePadApp, /@main\s+struct StagePadApp/, 'Expected @main StagePadApp entry; observed missing');
        assert.match(stagePadApp, /PadRoot\(stage:\s*stage,\s*door:\s*door\)/, 'Expected StagePadApp to mount PadRoot; observed missing');
        assert.match(stagePadApp, /HomePad\(door:\s*door\)/, 'Expected PadRoot to route tablet to HomePad; observed missing');
        assert.match(ear, /Home\(told:\s*door\.told,\s*u:\s*u,.*language:\s*tongue\)/, 'Expected HomePad to pass door.told and chosen language to Home; observed missing');

        // Direct rendering of received Elanous sentences across say, done, and ask pages in Home.swift
        assert.match(home, /Told\.whole\(w\.say \?\? w\.name\)/, 'Expected say page to display heard/received sentence unchanged');
        assert.match(home, /small\(t\.name,\s*30\);\s*Text\(t\.text\)/, 'Expected say page to display result parts unchanged');
        assert.match(home, /else if let t = r\.text \{ big\(t,/, 'Expected say page to display r.text unchanged');
        assert.match(home, /ForEach\(r\.items \?\? \[\], id: \\\.self\) \{ Text\(\$0\)/, 'Expected say page to display r.items unchanged');
        assert.match(home, /Text\(w\.result\?\.text \?\? w\.name\)/, 'Expected done page to display w.result?.text or w.name unchanged');
        assert.match(home, /small\(a\.about \?\? w\.name\)/, 'Expected ask page to display a.about or w.name unchanged');
        assert.match(home, /small\(a\.ask \?\? a\.name,\s*48\)\s*\}\s*else\s*\{\s*big\(a\.ask \?\? a\.name\)/, 'Expected ask page to display a.ask or a.name unchanged');

        // Ensure received Elanous sentence fields are never passed through Tongue translation helpers
        assert.ok(!/\bt\(\s*(w|r|a)\./.test(home), 'Expected Home.swift never to pass w./r./a. fields into t(...)');
        assert.ok(!/Tongue\.(text|ownMessage)\(\s*(w|r|a)\./.test(home), 'Expected Home.swift never to pass w./r./a. fields into Tongue');
        assert.match(tongue, /guard let entry = table\.first\(where: \{ \$0\.value\.ko == korean \}\) else \{ return korean \}/, 'Expected Tongue.ownMessage to return unknown sentences unchanged');

        // 2. Drive the real local DeviceDoor + ElanousSources + ExecRequestStore + deviceLine round-trip.
        const store = new ExecRequestStore(root);
        const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [] });
        const ledger = new DecisionLedger({ stateDir: root });
        const door = createDeviceDoor({
          keys: await doorKeys(root),
          devices: createDeviceList(root),
          sources: createElanousSources({ runner, ledger, root, configDir: root }),
          lookMs: 20, // not-policy: local polling interval
        });
        undo.push(() => door.close());

        const news: LineNews[] = [];
        const pad = deviceLine({
          address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`,
          kind: 'ipad',
          name: 'Tablet',
          news: (m) => news.push(m),
        });
        undo.push(pad.stop);

        const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
        assert.ok(door.accept(digits.digits, { may: ['see', 'say', 'decide'], titles: true, answers: true }).ok, 'Expected tablet pairing accepted');
        await wait(() => news.find((m) => m.k === 'welcome'), 'tablet welcome');

        // Empty sentence must be refused, not treated as a valid job.
        const emptyId = pad.say('   ');
        const emptyAnswer = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === emptyId), 'empty sentence refusal');
        assert.equal(emptyAnswer.k, 'no', `Expected empty sentence refused; observed ${JSON.stringify(emptyAnswer)}`);

        // Valid sentence sent from tablet
        const sayId = pad.say(SPOKEN_SENTENCE);
        const okAnswer = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === sayId), 'sentence accepted');
        assert.equal(okAnswer.k, 'ok', `Expected sentence accepted; observed ${JSON.stringify(okAnswer)}`);
        if (okAnswer.k !== 'ok' || !okAnswer.i) throw new Error(`Expected ok with job id; observed ${JSON.stringify(okAnswer)}`);

        const created = await wait(() => store.list().find((w) => w.id === okAnswer.i), 'stored request');
        assert.equal(created.text, SPOKEN_SENTENCE, 'Expected spoken sentence stored unchanged');

        // Elanous finishes the job with a received sentence; check it arrives at deviceLine unchanged.
        store.save({ ...created, status: 'done', summary: RECEIVED_RESULT });
        // Observe the completed item by identity, not by the expected text: a changed
        // sentence should report the actual value rather than just timing out.
        const completedWork = await wait(() => {
          const msgs = news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work');
          return msgs.flatMap((m) => m.list).find((w) => w.i === created.id && w.s === 'done');
        }, 'completed result work item');
        assert.equal(completedWork.result?.text, RECEIVED_RESULT, `Expected received sentence ${JSON.stringify(RECEIVED_RESULT)}; observed ${JSON.stringify(completedWork.result?.text)}`);
        const receivedWork = await wait(() => {
          const msgs = news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work');
          for (let idx = msgs.length - 1; idx >= 0; idx -= 1) {
            const item = msgs[idx]!.list.find((w) => w.i === created.id && w.s === 'done' && w.result?.text === RECEIVED_RESULT);
            if (item) return item;
          }
          return undefined;
        }, 'received result work item');

        assert.equal(receivedWork.name, SPOKEN_SENTENCE, 'Expected work name unchanged');
        assert.equal(receivedWork.result?.text, RECEIVED_RESULT, 'Expected received Elanous sentence unchanged');

        // Second multilingual sentence created by Elanous and delivered to tablet
        const second = store.create('日本語の予定整理');
        store.save({ ...second, status: 'done', summary: RECEIVED_MULTILINGUAL });
        const completedMulti = await wait(() => {
          const msgs = news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work');
          return msgs.flatMap((m) => m.list).find((w) => w.i === second.id && w.s === 'done');
        }, 'completed multilingual work item');
        assert.equal(completedMulti.result?.text, RECEIVED_MULTILINGUAL, `Expected multilingual sentence ${JSON.stringify(RECEIVED_MULTILINGUAL)}; observed ${JSON.stringify(completedMulti.result?.text)}`);
        const receivedMulti = await wait(() => {
          const msgs = news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work');
          for (let idx = msgs.length - 1; idx >= 0; idx -= 1) {
            const item = msgs[idx]!.list.find((w) => w.i === second.id && w.s === 'done' && w.result?.text === RECEIVED_MULTILINGUAL);
            if (item) return item;
          }
          return undefined;
        }, 'multilingual received work item');
        assert.equal(receivedMulti.result?.text, RECEIVED_MULTILINGUAL, 'Expected multilingual Elanous sentence unchanged');

        // Failed job must stay failed (never coerced to done)
        const failed = store.create('Check garden sensor');
        store.save({ ...failed, status: 'failed', summary: FAILED_REASON });
        const receivedFailed = await wait(() => {
          const msgs = news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work');
          for (let idx = msgs.length - 1; idx >= 0; idx -= 1) {
            const item = msgs[idx]!.list.find((w) => w.i === failed.id && w.s === 'failed');
            if (item) return item;
          }
          return undefined;
        }, 'failed work item');
        assert.equal(receivedFailed.s, 'failed', 'Expected failed status preserved');

        ctx.recorder.event('received-sentence-unchanged', {
          spoken: receivedWork.name,
          receivedResult: receivedWork.result?.text,
          receivedMultilingual: receivedMulti.result?.text,
          failedStatus: receivedFailed.s,
          emptyRefused: emptyAnswer.k,
        });

        return { ok: true };
      } catch (error) {
        return simWorldFailure(`Expected received Elanous sentences unchanged; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      } finally {
        for (const stop of undo.reverse()) stop();
      }
    },
  },
];
